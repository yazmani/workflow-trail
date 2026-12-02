import * as vscode from 'vscode';
import { statusView } from '../core/status';
import type { QuotaState, RunListItem } from '../shared/types';
import { SIDEBAR_VIEW } from './sidebar';

/** The status bar item: the running workflow's progress, with a tooltip that lists every live run. */
export class StatusBar implements vscode.Disposable {
  private readonly item = vscode.window.createStatusBarItem('workflowTrail.status', vscode.StatusBarAlignment.Left, 40);
  private lastTooltip = '';

  constructor() {
    this.item.name = 'Workflow Trail';
  }

  show(runs: RunListItem[], quota: QuotaState | undefined): void {
    const status = this.item;
    const view = statusView(runs, Date.now(), quota);
    if (!view) {
      status.hide();
      this.lastTooltip = '';
      return;
    }
    if (status.text !== view.text) {
      status.text = view.text;
      status.accessibilityInformation = { label: view.text.replace(/\$\([^)]+\)\s*/g, ''), role: 'button' };
    }
    // Setting the tooltip again, even to the same text, closes an open hover and redraws it.
    if (view.tooltip === this.lastTooltip) {
      status.show();
      return;
    }
    this.lastTooltip = view.tooltip;
    const tip = new vscode.MarkdownString(view.tooltip, true);
    // Only colour spans: the status text is built from escaped run data, never raw transcript HTML.
    tip.supportHtml = true;
    tip.isTrusted = { enabledCommands: ['workflowTrail.openRun', 'workflowTrail.run.copyReport', 'workflowTrail.checkLimits', `${SIDEBAR_VIEW}.focus`] };
    status.tooltip = tip;
    status.command = { command: 'workflowTrail.openRun', title: 'Open run', arguments: [view.runId] };
    status.backgroundColor = view.tone === 'bad' ? new vscode.ThemeColor('statusBarItem.warningBackground') : undefined;
    status.show();
  }

  dispose(): void {
    this.item.dispose();
  }
}
