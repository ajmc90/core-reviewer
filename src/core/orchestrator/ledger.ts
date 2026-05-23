import { Finding, FindingLedgerEntry } from '../../types';

// Tiny local helper — kept inline to avoid the circular import that would
// otherwise result from depending on src/claude/prompts/shared (which
// itself imports this module for the antiDuplicationBlock renderer).
function truncate(s: string, n: number): string {
  return s.length <= n ? s : s.slice(0, n - 1) + '…';
}

/**
 * The Finding Ledger is the canonical mapping between real finding ids
 * (long, opaque, unstable across model turns) and prompt-friendly short
 * ids ("f1", "f2", …) the LLM can echo back in fields like
 * extendsFinding or critique's mergeIntoId.
 *
 * Why this exists:
 *  - The pre-anti-dup mechanism slice(0, 80)'d findings into a flat
 *    text list, so late-running passes had partial visibility.
 *  - The "Related: " title prefix is text-only, ambiguous, and breaks
 *    when prose is translated.
 *  - Critique already used short ids internally; the ledger generalizes
 *    that idea so EVERY pass speaks the same id vocabulary.
 *
 * Lifecycle:
 *  - Constructed once in bootstrapState.
 *  - register() called when a finding is appended to state.findings.
 *  - rebuild() called when critique replaces the whole set (so the
 *    short-id sequence stays compact post-revision).
 *  - renderGroupedByFile() / renderCompact() inject the ledger into
 *    specialist prompts.
 */
export class FindingLedger {
  private entries = new Map<string, FindingLedgerEntry>();
  private byRealId = new Map<string, string>();
  private nextSeq = 1;

  /**
   * Register a finding. Idempotent on realId — re-registering returns the
   * existing shortId so the model sees stable references across passes.
   */
  register(finding: Finding): string {
    const existing = this.byRealId.get(finding.id);
    if (existing) return existing;
    const shortId = `f${this.nextSeq++}`;
    const entry: FindingLedgerEntry = {
      shortId,
      realId: finding.id,
      file: finding.file,
      startLine: finding.range.startLine,
      endLine: finding.range.endLine,
      severity: finding.severity,
      category: finding.category,
      title: truncate(finding.title, 90),
      pass: finding.pass,
      confidence: finding.confidence,
    };
    this.entries.set(shortId, entry);
    this.byRealId.set(finding.id, shortId);
    return shortId;
  }

  /**
   * Replace the entire ledger with a new finding set. Used by critique
   * since revise/drop/merge can shuffle the whole set; rebuilding keeps
   * the f1, f2, … sequence dense rather than full of holes.
   */
  rebuild(findings: Finding[]): void {
    this.entries.clear();
    this.byRealId.clear();
    this.nextSeq = 1;
    for (const f of findings) this.register(f);
  }

  resolveShortId(realId: string): string | undefined {
    return this.byRealId.get(realId);
  }

  resolveRealId(shortId: string): string | undefined {
    return this.entries.get(shortId)?.realId;
  }

  /**
   * Render the ledger grouped by file path so a specialist scanning a
   * single file sees IMMEDIATELY what has been said about it. This is the
   * default format for specialist prompts in    */
  renderGroupedByFile(): string {
    if (this.entries.size === 0) return '';
    const byFile = new Map<string, FindingLedgerEntry[]>();
    for (const e of this.entries.values()) {
      const arr = byFile.get(e.file) ?? [];
      arr.push(e);
      byFile.set(e.file, arr);
    }
    const lines: string[] = ['--- PRIOR FINDINGS LEDGER (grouped by file) ---'];
    const fileNames = [...byFile.keys()].sort();
    for (const file of fileNames) {
      const items = byFile.get(file)!;
      items.sort((a, b) => a.startLine - b.startLine || a.shortId.localeCompare(b.shortId));
      lines.push('');
      lines.push(file);
      for (const it of items) {
        const range = it.endLine !== it.startLine ? `${it.startLine}-${it.endLine}` : `${it.startLine}`;
        lines.push(`  [${it.shortId}] L${range} ${it.pass}/${it.severity}/${it.category} (${it.confidence}): ${it.title}`);
      }
    }
    return lines.join('\n');
  }

  /**
   * Robustness for large-diff multi-layer reviews: render only the entries
   * whose file is in the current specialist's scope. The model gets the
   * full ledger view of "what's already been said about the files I'm
   * actually looking at" instead of being swamped by a wall of findings
   * on files it can't reference. Files outside the scope are silently
   * omitted; the model still sees its own diff and ledger entries can
   * always be reconstructed cross-pass via critique.
   *
   * Used when strippedDiffByScope is on AND ledger.size() > 30 — the
   * threshold avoids unnecessary filtering on small reviews where the
   * grouped layout fits comfortably.
   */
  renderGroupedByFileFiltered(allowedFiles: Set<string>): string {
    if (this.entries.size === 0 || allowedFiles.size === 0) return '';
    const byFile = new Map<string, FindingLedgerEntry[]>();
    let omittedCount = 0;
    for (const e of this.entries.values()) {
      if (!allowedFiles.has(e.file)) {
        omittedCount++;
        continue;
      }
      const arr = byFile.get(e.file) ?? [];
      arr.push(e);
      byFile.set(e.file, arr);
    }
    if (byFile.size === 0) return '';
    const lines: string[] = ['--- PRIOR FINDINGS LEDGER (scoped to this specialist\'s files) ---'];
    const fileNames = [...byFile.keys()].sort();
    for (const file of fileNames) {
      const items = byFile.get(file)!;
      items.sort((a, b) => a.startLine - b.startLine || a.shortId.localeCompare(b.shortId));
      lines.push('');
      lines.push(file);
      for (const it of items) {
        const range = it.endLine !== it.startLine ? `${it.startLine}-${it.endLine}` : `${it.startLine}`;
        lines.push(`  [${it.shortId}] L${range} ${it.pass}/${it.severity}/${it.category} (${it.confidence}): ${it.title}`);
      }
    }
    if (omittedCount > 0) {
      lines.push('');
      lines.push(`(${omittedCount} additional finding(s) on out-of-scope files omitted — critique will reconcile cross-file relationships at the end.)`);
    }
    return lines.join('\n');
  }

  /**
   * Render as one-line-per-finding CSV-ish records. Used when prompt
   * budget is extra tight (very large reviews) and we'd rather pack 200+
   * findings into a few KB than render them spaced and grouped.
   */
  renderCompact(): string {
    if (this.entries.size === 0) return '';
    const lines: string[] = ['--- PRIOR FINDINGS (id·file:line·pass/sev/cat·title) ---'];
    for (const e of this.entries.values()) {
      const range = e.endLine !== e.startLine ? `${e.startLine}-${e.endLine}` : `${e.startLine}`;
      lines.push(`${e.shortId}·${e.file}:${range}·${e.pass}/${e.severity}/${e.category}·${e.title}`);
    }
    return lines.join('\n');
  }

  /** Number of entries currently registered. */
  size(): number {
    return this.entries.size;
  }

  /** Snapshot for parallel runs — all specialists see the SAME baseline. */
  snapshot(): FindingLedgerEntry[] {
    return [...this.entries.values()];
  }

  /** Inflate a ledger from a snapshot (resume from persisted state). */
  static fromSnapshot(snapshot: FindingLedgerEntry[]): FindingLedger {
    const l = new FindingLedger();
    let maxSeq = 0;
    for (const e of snapshot) {
      l.entries.set(e.shortId, e);
      l.byRealId.set(e.realId, e.shortId);
      const n = parseInt(e.shortId.slice(1), 10);
      if (Number.isFinite(n) && n > maxSeq) maxSeq = n;
    }
    l.nextSeq = maxSeq + 1;
    return l;
  }
}
