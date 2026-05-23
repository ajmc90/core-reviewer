import * as vscode from 'vscode';
import * as path from 'path';
import * as fs from 'fs';
import { getLang, setLang, t } from '../i18n';
import { ExtensionRuntime } from '../core/extensionContext';
import { renderReportMarkdown } from '../core/reportMarkdown';
import { GitService } from '../git/gitService';
import { estimateReviewCost, buildEstimatorInput } from '../core/estimator';
import { SampleStore } from '../core/estimator/sampleStore';
import { PassName } from '../core/events/events';
import { ReviewPanel } from '../ui/reviewPanel';

export function registerMiscCommands(rt: ExtensionRuntime): vscode.Disposable[] {
  return [
    vscode.commands.registerCommand('claudeReviewer.exportReport', async () => {
      if (!rt.state.lastResult) {
        vscode.window.showInformationMessage(rt.tr('notif.noReviewToExport'));
        return;
      }
      const root = rt.getWorkspaceRoot();
      if (!root) return;
      const target = await vscode.window.showSaveDialog({
        defaultUri: vscode.Uri.file(path.join(root, `claude-review-${Date.now()}.md`)),
        filters: { Markdown: ['md'] },
      });
      if (!target) return;
      const md = renderReportMarkdown(rt.state.lastResult, getLang(rt.ctx));
      fs.writeFileSync(target.fsPath, md, 'utf8');
      vscode.window.showInformationMessage(rt.tr('notif.reportSaved', { path: target.fsPath }));
    }),
    vscode.commands.registerCommand('claudeReviewer.setLanguageEn', async () => {
      await setLang(rt.ctx, 'en');
      vscode.window.showInformationMessage(t('notif.languageSwitched', 'en', { lang: t('lang.englishLong', 'en') }));
    }),
    vscode.commands.registerCommand('claudeReviewer.setLanguageEs', async () => {
      await setLang(rt.ctx, 'es');
      vscode.window.showInformationMessage(t('notif.languageSwitched', 'es', { lang: t('lang.spanishLong', 'es') }));
    }),
    vscode.commands.registerCommand('claudeReviewer.findings.groupBySeverity', () =>
      rt.findingsTree.setGroupBy('severity'),
    ),
    vscode.commands.registerCommand('claudeReviewer.findings.groupByFile', () =>
      rt.findingsTree.setGroupBy('file'),
    ),
    vscode.commands.registerCommand('claudeReviewer.findings.groupByCategory', () =>
      rt.findingsTree.setGroupBy('category'),
    ),
    vscode.commands.registerCommand('claudeReviewer.findings.refresh', () => {
      rt.findingsTree.refresh();
      void rt.summaryView.refreshBranchInfo();
    }),
    // Debug command: estimate the cost of reviewing current branch vs default
    // base WITHOUT actually running the review. Used to validate the
    // estimator's predictions against later real-run telemetry.
    vscode.commands.registerCommand('claudeReviewer.estimateReview', async () => {
      const root = rt.getWorkspaceRoot();
      if (!root) {
        vscode.window.showErrorMessage(rt.tr('notif.notGitRepo'));
        return;
      }
      const git = new GitService(root);
      if (!(await git.isRepo())) {
        vscode.window.showErrorMessage(rt.tr('notif.notGitRepo'));
        return;
      }
      const cfg = vscode.workspace.getConfiguration('claudeReviewer');
      const configuredBase = cfg.get<string>('baseBranch', '');
      const base = configuredBase || (await git.detectDefaultBaseBranch());
      const head = await git.currentBranch();
      let stat;
      let rawDiffBytes = 0;
      try {
        stat = await git.diffStat(base, head);
        const rawDiff = await git.rawDiff(base, head);
        rawDiffBytes = Buffer.byteLength(rawDiff, 'utf8');
      } catch (e: any) {
        vscode.window.showErrorMessage(`Could not diff ${base}...${head}: ${e.message}`);
        return;
      }
      if (stat.filesChanged === 0) {
        vscode.window.showInformationMessage(`No changes between ${base} and ${head}.`);
        return;
      }
      const depth = cfg.get<'fast' | 'balanced' | 'deep' | 'obsessive'>('reasoningDepth', 'deep');
      const useSessionReuse = cfg.get<boolean>('useSessionReuse', true);
      const passesCfg = cfg.get<Record<string, boolean>>('passes', {});
      const passes: PassName[] = [];
      if (passesCfg.structural !== false) passes.push('structural');
      if (passesCfg.explore !== false) passes.push('explore');
      if (passesCfg.security !== false) passes.push('security');
      if (passesCfg.performance !== false) passes.push('performance');
      // accessibility skipped — we can't tell without scanning the diff for UI files
      if (passesCfg.tests !== false) passes.push('tests');
      if (passesCfg.gaps !== false) passes.push('gaps');
      if (passesCfg.permute !== false && (depth === 'deep' || depth === 'obsessive')) passes.push('permute');
      if (passesCfg.critique !== false) passes.push('critique');
      passes.push('summary');

      const input = buildEstimatorInput({
        rawDiffBytes,
        linesAdded: stat.insertions,
        linesRemoved: stat.deletions,
        filesChanged: stat.filesChanged,
        passes,
        depth,
        useSessionReuse,
      });
      const est = estimateReviewCost(input);

      const sampleStore = new SampleStore(rt.ctx);
      const counts = sampleStore.getSampleCounts();

      rt.log(`[estimate] base=${base} head=${head} files=${stat.filesChanged} +${stat.insertions}/-${stat.deletions}`);
      rt.log(`[estimate] depth=${depth} sessionReuse=${useSessionReuse} passes=${passes.length}`);
      rt.log(`[estimate] central=${est.centralTokens.toLocaleString()} tokens  (range ${est.lowTokens.toLocaleString()}–${est.highTokens.toLocaleString()})`);
      rt.log(`[estimate] buckets: fresh=${est.totalFreshInputTokens.toLocaleString()}  cacheCreation=${est.totalCacheCreationTokens.toLocaleString()}  cacheReuse=${est.totalCacheReadTokens.toLocaleString()}  output=${est.totalOutputTokens.toLocaleString()}`);
      rt.log(`[estimate] duration: ~${est.estimatedDurationSec}s`);
      rt.log(`[estimate] confidence: ${est.confidence}  samples: workspace=${counts.workspace} global=${counts.global}`);
      for (const f of est.factors) rt.log(`[estimate]   factor: ${f}`);
      for (const p of est.byPass) {
        rt.log(`[estimate]   ${p.pass.padEnd(12)} ~${p.tokens.toLocaleString().padStart(8)} tok  (fresh ${p.freshInputTokens.toLocaleString()} · cacheC ${p.cacheCreationTokens.toLocaleString()} · cacheR ${p.cacheReadTokens.toLocaleString()} · out ${p.outputTokens.toLocaleString()})`);
      }

      const summary = `~${(est.centralTokens / 1000).toFixed(0)}K tokens  •  ~${Math.round(est.estimatedDurationSec / 60)} min`;
      vscode.window.showInformationMessage(`Estimate: ${summary}  (see Output channel for breakdown)`);
    }),
    // Debug command: dump the current sample store contents to the output
    // channel so users can verify what the estimator is calibrating on.
    vscode.commands.registerCommand('claudeReviewer.dumpSamples', async () => {
      const sampleStore = new SampleStore(rt.ctx);
      const counts = sampleStore.getSampleCounts();
      const { samples, scope } = sampleStore.getCalibratedSamples(1);
      rt.log(`[samples] counts: workspace=${counts.workspace} global=${counts.global} usingScope=${scope}`);
      for (const s of samples) {
        const dur = s.totalDurationMs ? `${Math.round(s.totalDurationMs / 1000)}s` : '?';
        const cachePct = s.totalTokens > 0 ? Math.round((s.totalCacheReadTokens / s.totalTokens) * 100) : 0;
        rt.log(`[samples] ${new Date(s.at).toISOString()}  ${s.totalTokens.toLocaleString()} tok (cache ${cachePct}%)  ${dur}  ${s.actualFindingsCount} findings  depth=${s.depth}  sessions=${s.useSessionReuse}`);
      }
      vscode.window.showInformationMessage(`Samples: workspace=${counts.workspace} global=${counts.global} (see Output channel)`);
    }),
    // Reset estimator calibration data. Two-step UX:
    //   1) QuickPick to pick scope (workspace / global / both), with the
    //      current counts inline so the user knows what they'd wipe.
    //   2) Modal warning to confirm — the wipe is irreversible (we don't
    //      keep a tombstone) and the next estimates will be heuristic-only
    //      until 5+ new samples accumulate.
    // The samples are stored in VS Code's workspaceState / globalState
    // mementos, not on disk we own — so this is the only supported way
    // to remove them.
    vscode.commands.registerCommand('claudeReviewer.resetCalibration', async () => {
      const sampleStore = new SampleStore(rt.ctx);
      const counts = sampleStore.getSampleCounts();
      const total = counts.workspace + counts.global;
      if (total === 0) {
        vscode.window.showInformationMessage(rt.tr('notif.resetCalibrationEmpty'));
        return;
      }
      type ScopePick = vscode.QuickPickItem & { scope: 'workspace' | 'global' | 'both' };
      const items: ScopePick[] = [
        {
          scope: 'workspace',
          label: `$(folder) ${rt.tr('resetCalibration.workspace.label')}`,
          description: rt.tr('resetCalibration.count', { count: String(counts.workspace) }),
          detail: rt.tr('resetCalibration.workspace.detail'),
        },
        {
          scope: 'global',
          label: `$(globe) ${rt.tr('resetCalibration.global.label')}`,
          description: rt.tr('resetCalibration.count', { count: String(counts.global) }),
          detail: rt.tr('resetCalibration.global.detail'),
        },
        {
          scope: 'both',
          label: `$(trash) ${rt.tr('resetCalibration.both.label')}`,
          description: rt.tr('resetCalibration.count', { count: String(total) }),
          detail: rt.tr('resetCalibration.both.detail'),
        },
      ];
      const picked = await vscode.window.showQuickPick(items, {
        title: rt.tr('resetCalibration.pickTitle'),
        placeHolder: rt.tr('resetCalibration.pickPlaceholder'),
        ignoreFocusOut: true,
      });
      if (!picked) return;
      const willWipe =
        picked.scope === 'workspace' ? counts.workspace :
        picked.scope === 'global' ? counts.global :
        total;
      if (willWipe === 0) {
        vscode.window.showInformationMessage(rt.tr('notif.resetCalibrationScopeEmpty'));
        return;
      }
      const confirmLabel = rt.tr('resetCalibration.confirmButton');
      const choice = await vscode.window.showWarningMessage(
        rt.tr('resetCalibration.confirmTitle', { count: String(willWipe) }),
        {
          modal: true,
          detail: rt.tr('resetCalibration.confirmDetail'),
        },
        confirmLabel,
      );
      if (choice !== confirmLabel) return;
      const wiped = await sampleStore.reset(picked.scope);
      const wipedTotal = wiped.workspace + wiped.global;
      rt.log(`[resetCalibration] scope=${picked.scope} wiped workspace=${wiped.workspace} global=${wiped.global}`);
      // Nudge the open panel (if any) so its cost-pill estimate refetches
      // with the new sample counts — otherwise the cached state still shows
      // a 'calibrated' badge + reset button against samples that no longer
      // exist, and the user has to reload the window to see it update.
      ReviewPanel.currentInstance()?.requestEstimateRefresh();
      vscode.window.showInformationMessage(
        rt.tr('notif.resetCalibrationDone', { count: String(wipedTotal) }),
      );
    }),
  ];
}
