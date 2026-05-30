import { spawn } from 'child_process';
import { DiffFile, DiffHunk } from '../types';

export interface BranchInfo {
  name: string;
  fullRef: string;
  isCurrent: boolean;
  isRemote: boolean;
  remote?: string;
  upstream?: string;
  lastCommitISO?: string;
  lastAuthor?: string;
  lastSubject?: string;
}

export class GitService {
  constructor(private cwd: string) {}

  private exec(args: string[], opts: { maxBuffer?: number } = {}): Promise<string> {
    return new Promise((resolve, reject) => {
      const proc = spawn('git', args, { cwd: this.cwd });
      const chunks: Buffer[] = [];
      const errChunks: Buffer[] = [];
      let total = 0;
      const max = opts.maxBuffer ?? 50 * 1024 * 1024;
      proc.stdout.on('data', (d: Buffer) => {
        total += d.length;
        if (total > max) {
          proc.kill();
          reject(new Error(`git ${args[0]} exceeded ${max} bytes`));
          return;
        }
        chunks.push(d);
      });
      proc.stderr.on('data', (d: Buffer) => errChunks.push(d));
      proc.on('error', reject);
      proc.on('close', (code) => {
        if (code === 0) {
          resolve(Buffer.concat(chunks).toString('utf8'));
        } else {
          reject(new Error(`git ${args.join(' ')} exited ${code}: ${Buffer.concat(errChunks).toString('utf8')}`));
        }
      });
    });
  }

  async isRepo(): Promise<boolean> {
    try {
      await this.exec(['rev-parse', '--is-inside-work-tree']);
      return true;
    } catch {
      return false;
    }
  }

  async currentBranch(): Promise<string> {
    return (await this.exec(['rev-parse', '--abbrev-ref', 'HEAD'])).trim();
  }

  /**
   * Switch the working tree to `branch`. Bare `git checkout` — no force, no
   * stash. If the working tree has unstaged conflicts the git process exits
   * non-zero and our exec wrapper rejects, so the caller can surface the
   * error verbatim to the user instead of silently destroying their edits.
   */
  async checkout(branch: string): Promise<void> {
    await this.exec(['checkout', branch]);
  }

  async listBranches(): Promise<string[]> {
    const out = await this.exec(['for-each-ref', '--format=%(refname:short)', 'refs/heads', 'refs/remotes']);
    return out.split('\n').map((s) => s.trim()).filter(Boolean);
  }

  async listBranchesRich(): Promise<BranchInfo[]> {
    // %09 = tab separator
    const fmt =
      '%(refname:short)%09' +
      '%(refname)%09' +
      '%(HEAD)%09' +
      '%(upstream:short)%09' +
      '%(committerdate:iso8601-strict)%09' +
      '%(authorname)%09' +
      '%(contents:subject)';
    const out = await this.exec(['for-each-ref', `--format=${fmt}`, 'refs/heads', 'refs/remotes']);
    const lines = out.split('\n').filter(Boolean);
    const items: BranchInfo[] = [];
    for (const line of lines) {
      const [shortName, refname, head, upstream, isoDate, author, subject] = line.split('\t');
      if (!shortName) continue;
      if (refname?.startsWith('refs/remotes/') && shortName.endsWith('/HEAD')) continue;
      const isRemote = refname?.startsWith('refs/remotes/') ?? false;
      const remote = isRemote ? shortName.split('/')[0] : undefined;
      items.push({
        name: shortName,
        fullRef: refname,
        isCurrent: head === '*',
        isRemote,
        remote,
        upstream: upstream || undefined,
        lastCommitISO: isoDate || undefined,
        lastAuthor: author || undefined,
        lastSubject: subject || undefined,
      });
    }
    return items;
  }

  async fetchAll(opts: { prune?: boolean } = {}): Promise<string> {
    const args = ['fetch', '--all', '--tags'];
    if (opts.prune) args.push('--prune');
    return this.exec(args, { maxBuffer: 4 * 1024 * 1024 });
  }

  /**
   * Fast-forward pull a local branch from its upstream. Refuses to create
   * merge commits (--ff-only): if the local branch diverged from upstream,
   * git exits non-zero and we surface the message so the user can decide.
   *
   * Two strategies depending on whether `branch` is the currently checked-out
   * HEAD:
   *  - HEAD branch: `fetch <remote> <rb>` then `merge --ff-only <remote>/<rb>`.
   *    `fetch <remote> <rb>:<lb>` is REFUSED by git when <lb> is checked out
   *    ("refusing to fetch into branch ... checked out at ..."), which silently
   *    broke this for the most common case (user pulling their current base).
   *  - Other branches: `fetch <remote> <rb>:<lb>` updates the ref directly
   *    without touching the working tree — safe and fast.
   *
   * Both paths preserve the ff-only contract: divergence is rejected with a
   * clear error.
   */
  async pullFfOnly(branch: string): Promise<string> {
    // Resolve upstream. Prefer the configured upstream; fall back to
    // origin/<branch> if it exists — covers locally-created branches that
    // never had `--set-upstream` run but DO have a same-named remote ref.
    let upstream: string | null = null;
    try {
      upstream = (await this.exec(['rev-parse', '--abbrev-ref', `${branch}@{upstream}`])).trim();
    } catch {
      try {
        await this.exec(['rev-parse', '--verify', `refs/remotes/origin/${branch}`]);
        upstream = `origin/${branch}`;
      } catch {
        throw new Error(`${branch} has no upstream`);
      }
    }
    const slash = upstream.indexOf('/');
    if (slash <= 0) throw new Error(`${branch} upstream "${upstream}" is malformed`);
    const remote = upstream.slice(0, slash);
    const remoteBranch = upstream.slice(slash + 1);

    let currentHead: string | null = null;
    try {
      currentHead = (await this.exec(['symbolic-ref', '--short', 'HEAD'])).trim();
    } catch {
      // Detached HEAD — neither branch is "checked out" by name, so the
      // refspec strategy is safe for all branches.
      currentHead = null;
    }

    try {
      if (currentHead === branch) {
        // Fetch then ff-merge into the working tree. `merge --ff-only` rejects
        // divergence with exit code 128, caught below.
        const fetchOut = await this.exec(['fetch', remote, remoteBranch], { maxBuffer: 4 * 1024 * 1024 });
        const mergeOut = await this.exec(['merge', '--ff-only', `${remote}/${remoteBranch}`]);
        return [fetchOut, mergeOut].filter(s => s.trim()).join('\n');
      }
      return await this.exec(['fetch', remote, `${remoteBranch}:${branch}`], { maxBuffer: 4 * 1024 * 1024 });
    } catch (e: any) {
      const msg = String(e?.message ?? '');
      if (/non-fast-forward|rejected|not possible to fast-forward|diverging/i.test(msg)) {
        throw new Error(`${branch} has diverged from ${upstream} — manual merge/rebase needed`);
      }
      throw e;
    }
  }

  /**
   * Integrate `base` into the currently checked-out branch via merge or
   * rebase. Designed for the "head is behind base" case in the staleness
   * banner: lets the user resolve drift without leaving the panel.
   *
   * Conservative by design — all destructive paths are guarded:
   *  - HEAD must equal `headBranch` (the user's selected head). Avoids
   *    accidentally integrating into the wrong branch.
   *  - Working tree must be clean. We refuse rather than auto-stash; an
   *    interrupted stash pop is worse than the upfront "stash first" nudge.
   *  - On conflict, abort the merge/rebase so the tree returns to the
   *    pre-call state. The user gets a clear message and can do it manually.
   *
   * Returns a structured result so the caller can render distinct UI for
   * success / conflict / pre-check failure.
   */
  async syncIntoCurrent(
    headBranch: string,
    baseBranch: string,
    strategy: 'merge' | 'rebase',
  ): Promise<{ ok: true; message: string } | { ok: false; kind: 'precheck' | 'conflict' | 'error'; message: string }> {
    // Pre-check 1: HEAD must be the head branch the user selected.
    let currentHead: string;
    try {
      currentHead = (await this.exec(['symbolic-ref', '--short', 'HEAD'])).trim();
    } catch {
      return { ok: false, kind: 'precheck', message: 'HEAD is detached — check out the branch first' };
    }
    if (currentHead !== headBranch) {
      return { ok: false, kind: 'precheck', message: `HEAD is on "${currentHead}" but the selected head is "${headBranch}" — check out "${headBranch}" first` };
    }

    // Pre-check 2: working tree must be clean. --porcelain returns an empty
    // string for a clean tree; any line means modified/untracked/staged.
    const dirty = (await this.exec(['status', '--porcelain'])).trim();
    if (dirty) {
      return { ok: false, kind: 'precheck', message: 'Working tree has uncommitted changes — stash or commit before syncing' };
    }

    // Pre-check 3: base must resolve to a real commit (covers typos and
    // remote refs that vanished).
    try {
      await this.exec(['rev-parse', '--verify', `${baseBranch}^{commit}`]);
    } catch {
      return { ok: false, kind: 'precheck', message: `Base branch "${baseBranch}" does not resolve to a commit` };
    }

    try {
      const out = strategy === 'merge'
        ? await this.exec(['merge', '--no-edit', baseBranch])
        : await this.exec(['rebase', baseBranch]);
      return { ok: true, message: (out.trim() || `${strategy} complete`).slice(0, 400) };
    } catch (e: any) {
      const msg = String(e?.message ?? '');
      // Detect conflict by filesystem state, not message text. git writes
      // CONFLICT lines to stdout (which our exec wrapper discards on
      // non-zero exit), and even when stderr has content, locale/version
      // variance makes regex matching brittle. The presence of MERGE_HEAD
      // (for merge) or rebase-merge/rebase-apply dirs (for rebase) is the
      // ground truth — git creates them iff the operation is in progress.
      const inProgress = await this.isOperationInProgress(strategy);
      if (inProgress) {
        try {
          await this.exec([strategy, '--abort']);
        } catch (abortErr: any) {
          return {
            ok: false,
            kind: 'error',
            message: `${strategy} produced conflicts AND --abort failed: ${String(abortErr?.message ?? abortErr).slice(0, 200)}. Tree may be in an intermediate state.`,
          };
        }
        return {
          ok: false,
          kind: 'conflict',
          message: `${strategy} produced conflicts — aborted. Resolve manually with: git ${strategy} ${baseBranch}`,
        };
      }
      return { ok: false, kind: 'error', message: msg.slice(0, 400) };
    }
  }

  /**
   * True if a merge or rebase is currently in progress (the working tree
   * has the corresponding marker dir/file inside .git). Used by
   * syncIntoCurrent to detect conflicts without relying on stderr text.
   */
  private async isOperationInProgress(strategy: 'merge' | 'rebase'): Promise<boolean> {
    let gitDir: string;
    try {
      gitDir = (await this.exec(['rev-parse', '--git-dir'])).trim();
    } catch {
      return false;
    }
    const path = require('path') as typeof import('path');
    const fs = require('fs') as typeof import('fs');
    const resolve = (rel: string) =>
      path.isAbsolute(gitDir) ? path.join(gitDir, rel) : path.join(this.cwd, gitDir, rel);
    if (strategy === 'merge') {
      return fs.existsSync(resolve('MERGE_HEAD'));
    }
    // Rebase uses one of two dirs depending on backend (rebase-merge for the
    // default `--merge` backend, rebase-apply for `--apply`).
    return fs.existsSync(resolve('rebase-merge')) || fs.existsSync(resolve('rebase-apply'));
  }

  /**
   * Wall-clock time of the most recent successful `git fetch` in this
   * repository, derived from the mtime of .git/FETCH_HEAD. Returns null if
   * the file doesn't exist (fresh clone with no fetch yet) or stat fails.
   *
   * Used by the staleness check to nudge the user when fetched data is more
   * than a few hours old.
   */
  async lastFetchTime(): Promise<Date | null> {
    try {
      const gitDir = (await this.exec(['rev-parse', '--git-dir'])).trim();
      // gitDir is relative to cwd; resolve against it. require() of fs/path
      // is lazy so we don't widen the top-of-file import surface.
      const path = require('path') as typeof import('path');
      const fs = require('fs') as typeof import('fs');
      const fetchHead = path.isAbsolute(gitDir) ? path.join(gitDir, 'FETCH_HEAD') : path.join(this.cwd, gitDir, 'FETCH_HEAD');
      const st = fs.statSync(fetchHead);
      return st.mtime;
    } catch {
      return null;
    }
  }

  async remotes(): Promise<string[]> {
    const out = await this.exec(['remote']);
    return out.split('\n').map((s) => s.trim()).filter(Boolean);
  }

  async aheadBehind(base: string, head: string): Promise<{ ahead: number; behind: number } | null> {
    try {
      const out = (await this.exec(['rev-list', '--left-right', '--count', `${base}...${head}`])).trim();
      const [behind, ahead] = out.split(/\s+/).map((n) => parseInt(n, 10));
      if (Number.isFinite(ahead) && Number.isFinite(behind)) return { ahead, behind };
    } catch {
      // ignore
    }
    return null;
  }

  async detectDefaultBaseBranch(): Promise<string> {
    const candidates = ['main', 'master', 'develop', 'dev', 'trunk'];
    const branches = new Set(await this.listBranches());
    for (const c of candidates) {
      if (branches.has(c) || branches.has(`origin/${c}`)) {
        return c;
      }
    }
    try {
      const head = (await this.exec(['symbolic-ref', 'refs/remotes/origin/HEAD'])).trim();
      const m = head.match(/refs\/remotes\/origin\/(.+)/);
      if (m) return m[1];
    } catch {
      // ignore
    }
    return 'main';
  }

  async mergeBase(base: string, head: string): Promise<string> {
    return (await this.exec(['merge-base', base, head])).trim();
  }

  async diffStat(base: string, head: string): Promise<{ filesChanged: number; insertions: number; deletions: number }> {
    const out = await this.exec(['diff', '--shortstat', `${base}...${head}`]);
    const m = out.match(/(\d+) files? changed(?:, (\d+) insertions?\(\+\))?(?:, (\d+) deletions?\(-\))?/);
    if (!m) return { filesChanged: 0, insertions: 0, deletions: 0 };
    return {
      filesChanged: parseInt(m[1] || '0', 10),
      insertions: parseInt(m[2] || '0', 10),
      deletions: parseInt(m[3] || '0', 10),
    };
  }

  async rawDiff(base: string, head: string): Promise<string> {
    return this.exec(['diff', '--no-color', '--unified=5', '--find-renames', `${base}...${head}`]);
  }

  async fileAtRef(ref: string, file: string): Promise<string> {
    try {
      return await this.exec(['show', `${ref}:${file}`]);
    } catch {
      return '';
    }
  }

  async listChangedFiles(base: string, head: string): Promise<DiffFile[]> {
    const out = await this.exec(['diff', '--name-status', '--find-renames', `${base}...${head}`]);
    const lines = out.split('\n').filter(Boolean);
    const files: DiffFile[] = [];
    for (const line of lines) {
      const parts = line.split('\t');
      const status = parts[0];
      let path1 = parts[1];
      let path2 = parts[2];
      let kind: DiffFile['status'] = 'modified';
      let oldPath: string | undefined;
      if (status.startsWith('A')) kind = 'added';
      else if (status.startsWith('D')) kind = 'deleted';
      else if (status.startsWith('R')) {
        kind = 'renamed';
        oldPath = path1;
        path1 = path2;
      } else if (status.startsWith('M')) kind = 'modified';
      files.push({
        path: path1,
        oldPath,
        status: kind,
        additions: 0,
        deletions: 0,
        hunks: [],
        binary: false,
      });
    }
    return files;
  }

  async listUntrackedFiles(): Promise<string[]> {
    const out = await this.exec(['ls-files', '--others', '--exclude-standard']);
    return out.split('\n').map((s) => s.trim()).filter(Boolean);
  }

  async parseDiffPerFile(base: string, head: string): Promise<DiffFile[]> {
    const raw = await this.rawDiff(base, head);
    return parseUnifiedDiff(raw);
  }
}

export function parseUnifiedDiff(raw: string): DiffFile[] {
  const files: DiffFile[] = [];
  const lines = raw.split('\n');
  let current: DiffFile | null = null;
  let currentHunk: DiffHunk | null = null;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (line.startsWith('diff --git ')) {
      if (current) files.push(current);
      const m = line.match(/^diff --git a\/(.+?) b\/(.+)$/);
      current = {
        path: m ? m[2] : '',
        status: 'modified',
        additions: 0,
        deletions: 0,
        hunks: [],
        binary: false,
      };
      currentHunk = null;
    } else if (!current) {
      continue;
    } else if (line.startsWith('new file mode')) {
      current.status = 'added';
    } else if (line.startsWith('deleted file mode')) {
      current.status = 'deleted';
    } else if (line.startsWith('rename from ')) {
      current.status = 'renamed';
      current.oldPath = line.slice('rename from '.length);
    } else if (line.startsWith('Binary files ')) {
      current.binary = true;
    } else if (line.startsWith('@@')) {
      const m = line.match(/^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@(.*)$/);
      if (m) {
        currentHunk = {
          oldStart: parseInt(m[1], 10),
          oldLines: parseInt(m[2] || '1', 10),
          newStart: parseInt(m[3], 10),
          newLines: parseInt(m[4] || '1', 10),
          header: (m[5] || '').trim(),
          lines: [],
        };
        current.hunks.push(currentHunk);
      }
    } else if (currentHunk) {
      currentHunk.lines.push(line);
      if (line.startsWith('+') && !line.startsWith('+++')) current.additions++;
      else if (line.startsWith('-') && !line.startsWith('---')) current.deletions++;
    }
  }
  if (current) files.push(current);
  return files;
}

export function shouldIgnore(file: string, globs: string[]): boolean {
  return globs.some((g) => globMatch(g, file));
}

/**
 * Strip per-file sections out of a raw unified diff. Used to drop the diff
 * content of files matched by `contextExcludeGlobs` (e.g. lockfiles, snapshots)
 * without affecting the changed-files list — the user still sees that the file
 * changed, the model just doesn't pay cache_creation for hunks that wouldn't
 * inform the review.
 *
 * Operates on the raw string (not on parsed hunks) to preserve git's exact
 * output format. The diff is partitioned at `diff --git a/... b/...` headers,
 * which is git's contract for per-file boundaries.
 *
 * Returns the diff text with excluded files replaced by a one-line marker so
 * the model knows the file changed but the content was omitted by policy.
 */
export function stripExcludedFilesFromDiff(rawDiff: string, excludedPaths: Set<string>): string {
  if (excludedPaths.size === 0 || !rawDiff) return rawDiff;
  const lines = rawDiff.split('\n');
  const out: string[] = [];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    const m = line.match(/^diff --git a\/(.+?) b\/(.+)$/);
    if (!m) {
      // Pre-header noise (shouldn't normally exist before first diff header);
      // keep as-is for safety.
      out.push(line);
      i++;
      continue;
    }
    const filePath = m[2];
    // Find the start of the next file section (or end of input).
    let j = i + 1;
    while (j < lines.length && !lines[j].startsWith('diff --git ')) j++;
    if (excludedPaths.has(filePath)) {
      out.push(`diff --git a/${filePath} b/${filePath}`);
      out.push(`(file content omitted from review context by claudeReviewer.contextExcludeGlobs)`);
      out.push('');
    } else {
      for (let k = i; k < j; k++) out.push(lines[k]);
    }
    i = j;
  }
  return out.join('\n');
}

/**
 * keep only the per-file sections of a unified diff whose filename
 * is in `includePaths`. Files outside the scope are replaced by a one-line
 * marker so the model knows the file changed but isn't in scope for this
 * specialist's lens. Mirrors stripExcludedFilesFromDiff's per-file
 * partitioning logic.
 *
 * When includePaths is empty (no scope matched), returns the original
 * diff unchanged — better to give the specialist everything than nothing.
 */
export function stripDiffToFiles(rawDiff: string, includePaths: Set<string>): string {
  if (!rawDiff) return rawDiff;
  if (includePaths.size === 0) return rawDiff;
  const lines = rawDiff.split('\n');
  const out: string[] = [];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    const m = line.match(/^diff --git a\/(.+?) b\/(.+)$/);
    if (!m) {
      out.push(line);
      i++;
      continue;
    }
    const filePath = m[2];
    let j = i + 1;
    while (j < lines.length && !lines[j].startsWith('diff --git ')) j++;
    if (includePaths.has(filePath)) {
      for (let k = i; k < j; k++) out.push(lines[k]);
    } else {
      out.push(`diff --git a/${filePath} b/${filePath}`);
      out.push(`(file outside this pass's scope; another specialist owns this domain)`);
      out.push('');
    }
    i = j;
  }
  return out.join('\n');
}

function globMatch(pattern: string, str: string): boolean {
  // Single-pass compile: glob tokens are translated to regex fragments as we
  // scan, so a fragment we emit (which itself contains *, ?, (, ), etc.) is
  // never re-processed by a later token translation. The previous multi-pass
  // .replace() chain corrupted EVERY "**/" pattern — the * and ? inside the
  // injected "(?:.*/)?" were rewritten by the subsequent * and ? passes into
  // "([^/]:.[^/]*/)[^/]" — so none of the default "**/" globs (node_modules,
  // lockfiles, snapshots, .env) ever matched and those exclusions silently
  // no-op'd. Compiling in one pass fixes the whole family of patterns.
  const SPECIAL = '.+^${}()|[]\\';
  let re = '^';
  for (let i = 0; i < pattern.length; i++) {
    const c = pattern[i];
    if (c === '*') {
      if (pattern[i + 1] === '*') {
        if (pattern[i + 2] === '/') {
          re += '(?:.*/)?'; // "**/" → zero or more leading path segments
          i += 2;
        } else {
          re += '.*'; // "**" → anything, including path separators
          i += 1;
        }
      } else {
        re += '[^/]*'; // "*" → anything except a path separator
      }
    } else if (c === '?') {
      re += '[^/]';
    } else if (SPECIAL.includes(c)) {
      re += '\\' + c;
    } else {
      re += c;
    }
  }
  re += '$';
  return new RegExp(re).test(str);
}
