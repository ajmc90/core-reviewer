import * as vscode from 'vscode';
import { GitService } from './git/gitService';
import { ClaudeCliClient } from './claude/cliClient';
import { normalizeVerdict } from './claude/parser';
import { FindingsTreeProvider, GroupMode } from './ui/findingsTree';
import { SummaryViewProvider, HistoryEntry } from './ui/summaryView';
import { FindingsDecorator } from './ui/decorations';
import { ReviewPanel, PartialReviewSummary } from './ui/reviewPanel';
import { ReviewStatusBar } from './ui/statusBar';
import { FixPreviewProvider } from './ui/fixPreview';
import { SilenceStore } from './core/silenceStore';
import { PassFailureDecision, PassName, ReviewEventBus } from './core/events';
import { PassConfig, ReviewResult } from './types';
import { Lang, getLang, onDidChangeLanguage, setLang, t } from './i18n';
import { CACHE_KEY, ExtensionRuntime } from './core/extensionContext';
import { loadPartial, buildSummary } from './core/partialState';
import { clearAllHistory, deleteHistoryEntry, loadHistory, loadHistoryResult, recordHistory } from './core/historyStore';
import { runReview } from './core/reviewController';
import { translateFindingOnDemand } from './claude/onDemandTranslator';
import { registerAllCommands } from './commands';

const GROUPBY_KEY = 'claudeReviewer.findingsGroupBy';

// One-time forced-default migrations, each LABELED BY THE RELEASE it ships in.
// On the first activation after an update, any migration whose version is newer
// than the highest one this install has already applied (a high-water-mark stored
// in globalState) runs exactly once, then records the newest applied version and
// never re-applies — so a user who later turns a flag back off is respected.
//
// To force a future default: append a NEW entry tagged with the release it lands
// in; never mutate an existing entry. Keying on the release version (not an opaque
// counter, and not the live extension version — which would re-fire every release)
// makes "forced once, in version X" self-documenting and correct.
interface ForcedDefaultMigration {
  /** The extension release this forced default shipped in. */
  version: string;
  defaults: ReadonlyArray<{ key: string; value: unknown }>;
}
const FORCED_DEFAULT_MIGRATIONS: ReadonlyArray<ForcedDefaultMigration> = [
  {
    version: '0.7.0',
    defaults: [
      { key: 'effortByPass', value: true },
      { key: 'leanExplore', value: true },
    ],
  },
];
const FORCED_DEFAULTS_KEY = 'claudeReviewer.forcedDefaultsAppliedThrough';

/** a > b for simple dotted "x.y.z" versions (no pre-release tags expected). */
function isNewerVersion(a: string, b: string): boolean {
  const pa = a.split('.').map((n) => parseInt(n, 10) || 0);
  const pb = b.split('.').map((n) => parseInt(n, 10) || 0);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const d = (pa[i] || 0) - (pb[i] || 0);
    if (d !== 0) return d > 0;
  }
  return false;
}

/**
 * Apply any forced-default migration newer than the stored high-water-mark, once.
 * Only writes a setting when the user's current effective value differs from the
 * target, so a fresh install (already on the new package.json defaults) is left
 * untouched — only an explicit, stale `false` from before the update is overridden.
 */
async function forceOptimizationDefaultsOnce(
  context: vscode.ExtensionContext,
  log: (m: string) => void,
): Promise<void> {
  const appliedThrough = context.globalState.get<string>(FORCED_DEFAULTS_KEY, '0.0.0');
  const pending = FORCED_DEFAULT_MIGRATIONS.filter((m) => isNewerVersion(m.version, appliedThrough));
  if (pending.length === 0) return; // already migrated past every defined version
  const cfg = vscode.workspace.getConfiguration('claudeReviewer');
  const changed: string[] = [];
  for (const m of pending) {
    for (const { key, value } of m.defaults) {
      try {
        if (cfg.get(key) === value) continue; // already at the new default — don't touch the user's settings
        await cfg.update(key, value, vscode.ConfigurationTarget.Global);
        changed.push(`${key}=${String(value)} (v${m.version})`);
      } catch (e) {
        log(`[migrate] could not force claudeReviewer.${key}: ${(e as Error).message}`);
      }
    }
  }
  const newest = pending.reduce((max, m) => (isNewerVersion(m.version, max) ? m.version : max), appliedThrough);
  await context.globalState.update(FORCED_DEFAULTS_KEY, newest);
  log(
    changed.length > 0
      ? `[migrate] forced optimization defaults through v${newest}: ${changed.join(', ')}`
      : `[migrate] optimization defaults through v${newest} already in effect; nothing to force`,
  );
}

export async function activate(context: vscode.ExtensionContext) {
  const output = vscode.window.createOutputChannel('Claude Review', { log: true });
  const log = (m: string) => output.appendLine(m);

  // Force validated optimization defaults once, on the first run after an update.
  void forceOptimizationDefaultsOnce(context, log);

  const tr = (key: Parameters<typeof t>[0], params?: Record<string, string | number>) =>
    t(key, getLang(context), params);

  const findingsTree = new FindingsTreeProvider();
  const fixPreview = new FixPreviewProvider();
  const silenceStore = new SilenceStore(context.workspaceState);

  const savedGroupBy = context.workspaceState.get<GroupMode>(GROUPBY_KEY);
  if (savedGroupBy === 'severity' || savedGroupBy === 'file' || savedGroupBy === 'category') {
    findingsTree.setGroupBy(savedGroupBy);
  }
  void vscode.commands.executeCommand('setContext', 'claudeReviewer.findingsGroupBy', findingsTree.getGroupBy());

  const decorator = new FindingsDecorator();
  const bus = new ReviewEventBus();
  const statusBar = new ReviewStatusBar(bus, () => getLang(context));

  const findingsTreeView = vscode.window.createTreeView('claudeReviewer.findings', {
    treeDataProvider: findingsTree,
    showCollapseAll: true,
  });
  findingsTree.onDidChangeGroupBy((mode) => {
    void context.workspaceState.update(GROUPBY_KEY, mode);
    void vscode.commands.executeCommand('setContext', 'claudeReviewer.findingsGroupBy', mode);
  });

  // Mutable state shared across modules via ExtensionRuntime.
  // Migrate-on-read: normalize the persisted result's verdict so old caches
  // with raw LLM verdict strings ("DO NOT MERGE...") can't break the UI.
  const persistedResult = context.workspaceState.get<ReviewResult>(CACHE_KEY) ?? null;
  if (persistedResult?.summary) {
    persistedResult.summary.overallVerdict = normalizeVerdict(persistedResult.summary.overallVerdict);
  }
  const runtimeState = {
    lastResult: persistedResult as ReviewResult | null,
    currentReviewCts: null as vscode.CancellationTokenSource | null,
  };
  const pendingDecisions = new Map<PassName, (d: PassFailureDecision) => void>();

  const cancelCurrentReview = () => {
    if (runtimeState.currentReviewCts) {
      log('Cancellation requested.');
      runtimeState.currentReviewCts.cancel();
    }
  };

  const getWorkspaceRoot = (): string | null => {
    const folder = vscode.workspace.workspaceFolders?.[0];
    if (!folder) {
      vscode.window.showErrorMessage(tr('notif.openFolderFirst'));
      return null;
    }
    return folder.uri.fsPath;
  };

  const buildCli = (): ClaudeCliClient => {
    const cfg = vscode.workspace.getConfiguration('claudeReviewer');
    const cliPath = cfg.get<string>('claudeCliPath', 'claude');
    return new ClaudeCliClient(cliPath);
  };

  // summaryView depends on a callback that recall-history calls back into us —
  // we forward-declare via let so summaryDeps can reference recallReviewFromHistory.
  let summaryView!: SummaryViewProvider;

  const recallReviewFromHistory = async (id: string) => {
    const r = loadHistoryResult(context.workspaceState, id);
    if (!r) {
      vscode.window.showInformationMessage(tr('notif.historyResultMissing'));
      vscode.commands.executeCommand('claudeReviewer.showPanel');
      return;
    }
    runtimeState.lastResult = r;
    await context.workspaceState.update(CACHE_KEY, r);
    findingsTree.setResult(r);
    summaryView.setResult(r);
    decorator.setFindings(r.findings);
    ReviewPanel.currentInstance()?.setResult(r);
    refreshFindingsBadge();
    void vscode.commands.executeCommand('setContext', 'claudeReviewer.hasResult', true);
    vscode.commands.executeCommand('claudeReviewer.showPanel');
  };

  const summaryDeps = {
    getLang: () => getLang(context),
    getCurrentBranch: async (): Promise<string | null> => {
      const root = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
      if (!root) return null;
      try {
        const g = new GitService(root);
        if (!(await g.isRepo())) return null;
        return await g.currentBranch();
      } catch {
        return null;
      }
    },
    getDefaultBaseBranch: async (): Promise<string | null> => {
      const root = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
      if (!root) return null;
      try {
        const cfg = vscode.workspace.getConfiguration('claudeReviewer');
        const configured = cfg.get<string>('baseBranch', '');
        if (configured) return configured;
        const g = new GitService(root);
        if (!(await g.isRepo())) return null;
        return await g.detectDefaultBaseBranch();
      } catch {
        return null;
      }
    },
    getPartialSummary: (): PartialReviewSummary | null => buildSummary(loadPartial(context.workspaceState, log)),
    startReviewCurrentBranch: () => vscode.commands.executeCommand('claudeReviewer.reviewCurrentBranch'),
    startReviewInteractive: () => vscode.commands.executeCommand('claudeReviewer.reviewBranch'),
    openPanel: () => vscode.commands.executeCommand('claudeReviewer.showPanel'),
    cancelReview: () => cancelCurrentReview(),
    resumeReview: () => vscode.commands.executeCommand('claudeReviewer.resumeReview'),
    discardPartial: () => vscode.commands.executeCommand('claudeReviewer.discardPartial'),
    exportReport: () => vscode.commands.executeCommand('claudeReviewer.exportReport'),
    recallReview: (id: string) => recallReviewFromHistory(id),
    deleteHistoryEntry: async (id: string) => {
      // Per-entry deletion. Quietly destructive (single click, no dialog)
      // because the row goes away from the user's sight immediately and
      // the affected data is small + per-workspace. The "Clear all" action
      // is the one that escalates to a confirm.
      const existing = loadHistory(context.workspaceState);
      const entry = existing.find((e) => e.id === id);
      if (!entry) return;
      await deleteHistoryEntry(context.workspaceState, id);
      // If the deleted entry was the currently-cached lastResult, evict the
      // cache too so the panel doesn't keep showing a "Last review" that no
      // longer lives in history.
      const cached = runtimeState.lastResult;
      if (cached && cached.summary.branch === entry.headBranch && cached.summary.baseBranch === entry.baseBranch) {
        runtimeState.lastResult = null;
        await context.workspaceState.update(CACHE_KEY, undefined);
        findingsTree.setResult(null);
        summaryView.setResult(null);
        decorator.setFindings([]);
        ReviewPanel.currentInstance()?.setResult(null);
        refreshFindingsBadge();
        void vscode.commands.executeCommand('setContext', 'claudeReviewer.hasResult', false);
      }
      summaryView.refresh();
    },
    clearHistory: async () => {
      const entries = loadHistory(context.workspaceState);
      if (entries.length === 0) return;
      const confirmLabel = tr('notif.clearHistoryButton');
      const pick = await vscode.window.showWarningMessage(
        tr('notif.clearHistoryConfirm', { count: entries.length }),
        { modal: true },
        confirmLabel,
      );
      if (pick !== confirmLabel) return;
      await clearAllHistory(context.workspaceState);
      // Clearing history also evicts the cached lastResult — otherwise the
      // "Last review" pill would point at a result the user just asked us
      // to forget.
      runtimeState.lastResult = null;
      await context.workspaceState.update(CACHE_KEY, undefined);
      findingsTree.setResult(null);
      summaryView.setResult(null);
      decorator.setFindings([]);
      ReviewPanel.currentInstance()?.setResult(null);
      refreshFindingsBadge();
      void vscode.commands.executeCommand('setContext', 'claudeReviewer.hasResult', false);
      summaryView.refresh();
    },
    getHistory: (): HistoryEntry[] => loadHistory(context.workspaceState),
    isReviewRunning: () => runtimeState.currentReviewCts !== null,
  };
  summaryView = new SummaryViewProvider(summaryDeps, bus);

  const refreshFindingsBadge = () => {
    const n = findingsTree.attentionCount();
    findingsTreeView.badge = n > 0
      ? { value: n, tooltip: t('view.findings.badgeTooltip', getLang(context), { count: n }) }
      : undefined;
  };
  findingsTree.onDidChangeTreeData(refreshFindingsBadge);

  context.subscriptions.push(
    findingsTreeView,
    vscode.window.registerWebviewViewProvider(SummaryViewProvider.viewType, summaryView),
    summaryView,
    decorator,
    statusBar,
    bus,
    output,
    vscode.workspace.registerTextDocumentContentProvider(FixPreviewProvider.scheme, fixPreview),
  );

  if (runtimeState.lastResult) {
    findingsTree.setResult(runtimeState.lastResult);
    summaryView.setResult(runtimeState.lastResult);
    decorator.setFindings(runtimeState.lastResult.findings);
    refreshFindingsBadge();
  }
  void vscode.commands.executeCommand('setContext', 'claudeReviewer.hasResult', runtimeState.lastResult !== null);
  summaryView.setPartialSummary(buildSummary(loadPartial(context.workspaceState, log)));

  const broadcastPartialSummary = () => {
    const summary = buildSummary(loadPartial(context.workspaceState, log));
    ReviewPanel.currentInstance()?.setPartialSummary(summary);
    summaryView.setPartialSummary(summary);
  };

  const setResult = async (r: ReviewResult | null) => {
    if (r) {
      silenceStore.applyTo(r.findings);
    }
    runtimeState.lastResult = r;
    await context.workspaceState.update(CACHE_KEY, r);
    findingsTree.setResult(r);
    summaryView.setResult(r);
    decorator.setFindings(r?.findings ?? []);
    ReviewPanel.currentInstance()?.setResult(r);
    refreshFindingsBadge();
    void vscode.commands.executeCommand('setContext', 'claudeReviewer.hasResult', r !== null);
    if (r) {
      await recordHistory(context.workspaceState, r);
      summaryView.setResult(r);
    }
  };

  const rt: ExtensionRuntime = {
    ctx: context,
    output,
    log,
    tr,
    findingsTree,
    findingsTreeView,
    summaryView,
    decorator,
    fixPreview,
    bus,
    silenceStore,
    state: runtimeState,
    pendingDecisions,
    buildCli,
    getWorkspaceRoot,
    refreshFindingsBadge,
    setResult,
    broadcastPartialSummary,
    cancelCurrentReview,
  };

  const panelDeps = {
    getGit: (): GitService | null => {
      const root = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
      return root ? new GitService(root) : null;
    },
    startReview: async (base: string, head: string, passes?: Partial<PassConfig>) => {
      await runReview(rt, panelDeps, { baseBranch: base, headBranch: head, passes: passes as PassConfig | undefined });
    },
    cancelReview: () => cancelCurrentReview(),
    getPartialSummary: () => buildSummary(loadPartial(context.workspaceState, log)),
    submitPassDecision: (pass: PassName, decision: PassFailureDecision) => {
      const resolver = pendingDecisions.get(pass);
      if (resolver) {
        pendingDecisions.delete(pass);
        resolver(decision);
      }
    },
    resumeReview: () => vscode.commands.executeCommand('claudeReviewer.resumeReview'),
    retryPass: (pass: PassName) => vscode.commands.executeCommand('claudeReviewer.retryPass', pass),
    discardPartial: () => vscode.commands.executeCommand('claudeReviewer.discardPartial'),
    getLang: () => getLang(context),
    setLang: (lang: Lang) => setLang(context, lang),
    translateFinding: async (id: string, targetLang: Lang) => {
      await translateFindingOnDemand(rt, id, targetLang);
    },
  };

  context.subscriptions.push(...registerAllCommands(rt, panelDeps));

  context.subscriptions.push(
    onDidChangeLanguage((lang) => {
      statusBar.onLanguageChanged();
      summaryView.onLanguageChanged();
      refreshFindingsBadge();
      ReviewPanel.currentInstance()?.onLanguageChanged(lang);
    }),
  );
}

export function deactivate() {}
