/**
 * per-specialist scope resolvers.
 *
 * Each specialist's prompt declares which files it cares about (security
 * focuses on new-feature / config / deps / migration / cross-cutting,
 * etc.), but we used to ship the full diff anyway. The model would
 * usually heed the focus instruction, but it still paid attention tokens
 * and occasionally surfaced findings about out-of-scope files —
 * duplicating other specialists.
 *
 * Computing the scope JS-side and stripping the diff to it makes the
 * constraint structural rather than advisory: a security specialist can't
 * accidentally flag a docs file because the docs file's hunks aren't in
 * its diff. The changeMap is still passed in full so the model has the
 * project context, only the diff hunks shrink.
 *
 * Safety: when the scope resolves to fewer than MIN_SCOPE_FILES files
 * (3 by default) we return the full diff. Better to give the specialist
 * everything than starve it of context on a tiny review.
 */

import { ChangeMapEntry } from '../../types';
import { stripDiffToFiles } from '../../git/gitService';

const MIN_SCOPE_FILES = 3;

export interface ScopedDiffResult {
  diff: string;
  /** Number of files actually fed to the specialist. */
  fileCount: number;
  /** Total files in the changeMap. */
  totalFiles: number;
  /** True when scoping was bypassed because the scope was too small. */
  bypassed: boolean;
  /**
   * The set of file paths this specialist's scope covers. Exposed so the
   * ledger render can be filtered to the same scope (large-review robustness).
   * When bypassed=true this is still populated with what would have been
   * the scope; callers can ignore it in that case.
   */
  files: Set<string>;
}

function applyScope(rawDiff: string, totalFiles: number, scope: Set<string>): ScopedDiffResult {
  if (scope.size < MIN_SCOPE_FILES) {
    return { diff: rawDiff, fileCount: totalFiles, totalFiles, bypassed: true, files: scope };
  }
  return {
    diff: stripDiffToFiles(rawDiff, scope),
    fileCount: scope.size,
    totalFiles,
    bypassed: false,
    files: scope,
  };
}

/**
 * Security cares about: new code, configuration, dependencies, migrations,
 * AND anything with module-or-broader blast radius (could affect auth/
 * trust boundaries even in a refactor).
 */
export function securityScope(rawDiff: string, changeMap: ChangeMapEntry[]): ScopedDiffResult {
  const scope = new Set(
    changeMap
      .filter((c) =>
        ['new-feature', 'config', 'deps', 'migration'].includes(c.kind) ||
        ['module', 'cross-cutting'].includes(c.blastRadius),
      )
      .map((c) => c.file),
  );
  return applyScope(rawDiff, changeMap.length, scope);
}

/**
 * Performance cares about: code likely to affect hot paths — new features,
 * refactors, bugfixes — AND only when blast radius is module or wider. A
 * local-only refactor in a non-hot file rarely matters perf-wise; let
 * specialists with broader lenses (tests, gaps) catch the edge cases.
 */
export function performanceScope(rawDiff: string, changeMap: ChangeMapEntry[]): ScopedDiffResult {
  const scope = new Set(
    changeMap
      .filter((c) =>
        ['new-feature', 'refactor', 'bugfix'].includes(c.kind) &&
        ['module', 'cross-cutting'].includes(c.blastRadius),
      )
      .map((c) => c.file),
  );
  return applyScope(rawDiff, changeMap.length, scope);
}

/**
 * Tests cares about: code that SHOULD have tests — new features, bugfixes,
 * refactors. Test files themselves are deliberately included so the
 * specialist can spot anti-patterns in the tests too (flaky sleeps,
 * implementation-detail assertions).
 */
export function testsScope(rawDiff: string, changeMap: ChangeMapEntry[]): ScopedDiffResult {
  const scope = new Set(
    changeMap
      .filter((c) => ['new-feature', 'bugfix', 'refactor', 'test'].includes(c.kind))
      .map((c) => c.file),
  );
  return applyScope(rawDiff, changeMap.length, scope);
}

// Note: accessibility already gets a filtered diff via detectUiFiles in
// passes/specialists.ts — its scope is structurally tighter than what
// changeMap would tell us. We leave that path alone.
//
// gaps deliberately sees everything: its job is "what's missing", which
// requires whole-branch visibility.
//
// permute sees rawDiff but anchors to criticalFindings, so the diff is
// already narrowly scoped by the findings list, not by changeMap.
