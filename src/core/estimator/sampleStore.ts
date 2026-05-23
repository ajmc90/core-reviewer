import * as vscode from 'vscode';
import { PassName } from '../events';
import { ReasoningDepth } from '../../types';
import { COEFFICIENTS_SCHEMA_VERSION } from './coefficients';

/**
 * One real review's measurements, captured at end-of-run from the telemetry
 * stream. Used to calibrate the estimator beyond hardcoded coefficients —
 * after 5+ samples accumulate the estimator switches to regression.
 *
 * Per-pass tokens are stored so future improvements can fit per-pass curves
 * (e.g. critique scales differently from explore). Today the regression only
 * uses the totals; the per-pass detail is preserved for forward compatibility.
 *
 * Schema v2: we dropped USD fields entirely. Subscription users don't pay
 * per token, and surfacing dollar figures was misleading. The CLI still
 * emits costUsd in our forensic NDJSON log, but it never reaches storage.
 */
export interface ReviewSample {
  at: number;                          // ms since epoch
  schemaVersion: number;               // matches COEFFICIENTS_SCHEMA_VERSION at capture time
  rawDiffBytes: number;
  enrichedDiffBytes: number;
  linesAdded: number;
  linesRemoved: number;
  filesChanged: number;
  passes: PassName[];
  depth: ReasoningDepth;
  useSessionReuse: boolean;
  estimatedFindingsCount: number;      // what the heuristic predicted
  actualFindingsCount: number;         // what the review actually produced (visible)
  /** Sum across passes of (effective input + output) — matches centralTokens. */
  totalTokens: number;
  /** Bucket totals — for transparent breakdown in the summary view. */
  totalFreshInputTokens: number;
  totalCacheCreationTokens: number;
  totalCacheReadTokens: number;
  totalOutputTokens: number;
  /** Per-pass effective token totals. Used by future per-pass regression work. */
  perPassTokens: Partial<Record<PassName, number>>;
  /** Wall-clock duration of the entire review (ms). Used by the regression
   *  to predict future durations. May be 0 in old samples written before
   *  this field existed — regression filters those out. */
  totalDurationMs: number;
}

const STORAGE_KEY = 'claudeReviewer.estimator.samples';
const MAX_SAMPLES_PER_SCOPE = 20;

interface StoredProfile {
  samples: ReviewSample[];
}

/**
 * Sample store with two scopes:
 *   - workspaceState: narrow, fits this repo's specific patterns
 *   - globalState:    broad fallback across repos
 *
 * Estimator prefers workspace samples when at least 5 exist; otherwise falls
 * back to global, then to hardcoded coefficients.
 */
export class SampleStore {
  constructor(private ctx: vscode.ExtensionContext) {}

  recordSample(sample: ReviewSample): Promise<void> {
    return Promise.all([
      this.appendTo(this.ctx.workspaceState, sample),
      this.appendTo(this.ctx.globalState, sample),
    ]).then(() => undefined);
  }

  /**
   * Get the samples we'd use for calibration: workspace first if it has
   * enough, otherwise global. Returns empty array if neither has enough.
   */
  getCalibratedSamples(minWorkspace = 5): { samples: ReviewSample[]; scope: 'workspace' | 'global' | 'none' } {
    const ws = this.read(this.ctx.workspaceState);
    if (ws.samples.length >= minWorkspace) return { samples: ws.samples, scope: 'workspace' };
    const gl = this.read(this.ctx.globalState);
    if (gl.samples.length > 0) return { samples: gl.samples, scope: 'global' };
    return { samples: [], scope: 'none' };
  }

  /**
   * Surface counts for the UI (and the debug command). Doesn't return the
   * samples themselves to avoid leaking large payloads when the caller only
   * needs to know "do we have enough yet."
   */
  getSampleCounts(): { workspace: number; global: number } {
    return {
      workspace: this.read(this.ctx.workspaceState).samples.length,
      global: this.read(this.ctx.globalState).samples.length,
    };
  }

  /**
   * Wipe samples. Scope decides which memento(s) to clear:
   *   - 'workspace': remove all samples for this repo. Because every sample is
   *                  also mirrored to globalState (so other repos can use it
   *                  as a fallback), we must additionally purge from global
   *                  the samples whose `at` timestamp matches one in the
   *                  workspace pool — otherwise calibration silently revives
   *                  from the global clone of this repo's own samples.
   *   - 'global':    drop the global fallback pool entirely. Workspace
   *                  samples for this repo stay intact.
   *   - 'both':      everything.
   *
   * Returns the counts that were wiped from each scope so callers can
   * confirm to the user exactly what was removed.
   */
  async reset(scope: 'workspace' | 'global' | 'both' = 'both'): Promise<{ workspace: number; global: number }> {
    const wiped = { workspace: 0, global: 0 };
    if (scope === 'workspace' || scope === 'both') {
      const wsBefore = this.read(this.ctx.workspaceState);
      wiped.workspace = wsBefore.samples.length;
      // Build the set of timestamps that belong to this workspace so we can
      // strip them from the cross-repo global pool too. Using `at` as the
      // identity key is safe enough — it's a high-resolution ms timestamp
      // captured at write time, and we never write two samples in the same
      // millisecond from a single workspace (reviews are minutes apart).
      const myStamps = new Set(wsBefore.samples.map((s) => s.at));
      await this.ctx.workspaceState.update(STORAGE_KEY, undefined);
      if (myStamps.size > 0) {
        const glBefore = this.read(this.ctx.globalState);
        const survivors = glBefore.samples.filter((s) => !myStamps.has(s.at));
        const purged = glBefore.samples.length - survivors.length;
        if (purged > 0) {
          // Write back the survivors (other repos' samples) — keep the
          // global fallback alive for the next workspace that needs it.
          await this.ctx.globalState.update(STORAGE_KEY, { samples: survivors });
          // The user asked to wipe THIS workspace; the purged-from-global
          // entries are clones of those workspace samples, so we surface
          // them under the workspace count rather than the global one
          // (otherwise the toast would lie about cross-repo data being
          // touched). They're not counted twice.
        }
      }
    }
    if (scope === 'global' || scope === 'both') {
      const glBefore = this.read(this.ctx.globalState);
      wiped.global = glBefore.samples.length;
      await this.ctx.globalState.update(STORAGE_KEY, undefined);
    }
    return wiped;
  }

  private read(memento: vscode.Memento): StoredProfile {
    const raw = memento.get<StoredProfile>(STORAGE_KEY);
    if (!raw || typeof raw !== 'object' || !Array.isArray(raw.samples)) return { samples: [] };
    // Drop samples from older coefficient schemas — they encode different
    // assumptions and would skew the regression.
    const fresh = raw.samples.filter((s) => s.schemaVersion === COEFFICIENTS_SCHEMA_VERSION);
    return { samples: fresh };
  }

  private async appendTo(memento: vscode.Memento, sample: ReviewSample): Promise<void> {
    const profile = this.read(memento);
    const next = [...profile.samples, sample];
    while (next.length > MAX_SAMPLES_PER_SCOPE) next.shift();
    await memento.update(STORAGE_KEY, { samples: next });
  }
}
