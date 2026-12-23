import * as fs from 'node:fs';
import * as path from 'node:path';
import * as vscode from 'vscode';
import type { AgentTrace, FromWebview, RunListItem, RunView, StepDetail, ToWebview } from '../shared/types';
import type { ReaderClient } from './readerClient';
import { webviewHtml } from './webviewHtml';

export const RUN_VIEW = 'workflowTrail.run';
const LIVE_REFRESH_MS = 1500;
export const NO_RUNS = 'Nothing has run yet. Workflows and subagents appear here as soon as Claude Code starts some.';

export interface RunPanelHost {
  runs(): RunListItem[];
  refreshList(): Promise<void>;
  /** The open run changed, or the panel opened or closed. */
  changed(): void;
  opened(runId: string): void;
}

/** The run panel: one editor tab showing a run's timeline, refreshed while the run is live. */
export class RunPanel implements vscode.Disposable {
  private panel: vscode.WebviewPanel | undefined;
  private currentRun: string | undefined;
  private currentAgent: string | null = null;
  /** An agent to select once the run it belongs to has loaded. */
  private pendingAgent: string | null = null;
  /** The view and trace last sent to the panel, so a tick where nothing moved sends nothing. */
  private shownView: { runId: string; rev: number } | undefined;
  private shownTrace: { runId: string; agentId: string; version: number } | undefined;
  private tick: NodeJS.Timeout | undefined;
  private busy = false;
  /** A refresh was asked for while one was running, so another follows it. */
  private again = false;
  /** The run whose view last reached the panel. */
  shownRun: string | undefined;

  constructor(
    private readonly root: vscode.Uri,
    private readonly client: ReaderClient,
    private readonly host: RunPanelHost,
  ) {}

  /** The run the open panel shows, if a panel is open. */
  get openRun(): string | undefined {
    return this.panel ? this.currentRun : undefined;
  }

  /** Forget what the panel has already shown, so the next push posts even at the same revision. */
  private forgetShown(): void {
    this.shownView = undefined;
    this.shownTrace = undefined;
  }

  async open(runId: string, agentId?: string): Promise<void> {
    this.host.opened(runId);
    this.currentAgent = null;
    this.pendingAgent = agentId ?? null;
    if (this.panel) {
      const changed = this.currentRun !== runId;
      this.currentRun = runId;
      this.panel.reveal();
      this.host.changed();
      if (changed || agentId) {
        this.forgetShown();
        await this.pushView();
      }
      return;
    }
    this.currentRun = runId;
    this.host.changed();
    this.forgetShown();
    this.adopt(vscode.window.createWebviewPanel(RUN_VIEW, 'Workflow Trail', vscode.ViewColumn.Active, { enableScripts: true }));
  }

  /** Takes over a panel VS Code restored from the last session. */
  restore(restored: vscode.WebviewPanel, runId: string | undefined): void {
    this.currentRun = runId;
    this.forgetShown();
    this.adopt(restored);
  }

  private adopt(panel: vscode.WebviewPanel): void {
    this.panel = panel;
    panel.iconPath = {
      light: vscode.Uri.joinPath(this.root, 'media', 'trail-light.svg'),
      dark: vscode.Uri.joinPath(this.root, 'media', 'trail.svg'),
    };
    panel.webview.options = { enableScripts: true, localResourceRoots: [vscode.Uri.joinPath(this.root, 'dist')] };
    panel.webview.html = webviewHtml(panel.webview, this.root, 'webview');
    panel.webview.onDidReceiveMessage((message: FromWebview) => {
      this.onMessage(message).catch((error: unknown) => console.error('Workflow Trail:', error));
    });
    panel.onDidChangeViewState(() => {
      if (this.panel?.visible) void this.pushView();
      else this.scheduleLive(false);
    });
    panel.onDidDispose(() => {
      this.panel = undefined;
      this.currentRun = undefined;
      this.currentAgent = null;
      this.scheduleLive(false);
      this.host.changed();
    });
  }

  private post(message: ToWebview): void {
    // An empty page holds no run or trace, so the next ones are sent whatever was sent before.
    if (message.type === 'empty') this.forgetShown();
    void this.panel?.webview.postMessage(message);
  }

  private async pushView(): Promise<void> {
    if (!this.panel || !this.currentRun) return;
    if (this.busy) {
      this.again = true;
      return;
    }
    this.busy = true;
    this.again = false;
    const runId = this.currentRun;
    try {
      const send = (run: RunView): void => {
        if (runId !== this.currentRun) return;
        if (run.rev !== undefined && this.shownView?.runId === runId && this.shownView.rev === run.rev) return;
        // A partial view has no revision; once one is on the page, the full view must follow even if it was sent before.
        this.shownView = run.rev === undefined ? undefined : { runId, rev: run.rev };
        this.shownRun = runId;
        this.post({ type: 'run', run });
      };
      const run = await this.client.call<RunView | undefined>('view', [runId], send);
      if (run) send(run);
      else this.post({ type: 'empty', message: 'This run is no longer on disk. Open another run from the Workflow Trail sidebar.' });
      if (run && this.pendingAgent && runId === this.currentRun) {
        this.currentAgent = this.pendingAgent;
        this.pendingAgent = null;
        this.shownTrace = undefined;
        this.post({ type: 'select', agentId: this.currentAgent });
      }
      if (run && this.currentAgent && runId === this.currentRun) await this.pushTrace(runId, this.currentAgent);
      this.scheduleLive(run?.status === 'running');
    } catch (error) {
      this.post({ type: 'empty', message: `Could not read this run: ${(error as Error).message}` });
    } finally {
      this.busy = false;
    }
    // Another run was selected, or a new page got ready, while this one loaded.
    if (this.again || (this.currentRun && this.currentRun !== runId)) void this.pushView();
  }

  private async pushTrace(runId: string, agentId: string): Promise<void> {
    const trace = await this.client.call<AgentTrace | undefined>('trace', [runId, agentId]);
    if (!trace || runId !== this.currentRun || agentId !== this.currentAgent) return;
    // The webview drops an unchanged trace anyway, so the cheapest fix is not to send it.
    if (this.shownTrace?.runId === runId && this.shownTrace.agentId === agentId && this.shownTrace.version === trace.version) return;
    this.shownTrace = { runId, agentId, version: trace.version };
    this.post({ type: 'trace', trace });
  }

  private scheduleLive(live: boolean): void {
    if (this.tick) clearTimeout(this.tick);
    this.tick = undefined;
    if (live && this.panel?.visible) this.tick = setTimeout(() => void this.pushView(), LIVE_REFRESH_MS);
  }

  private async onMessage(message: FromWebview): Promise<void> {
    switch (message.type) {
      case 'ready':
        this.currentRun = this.currentRun ?? message.runId ?? this.host.runs()[0]?.id;
        if (!this.currentRun) {
          await this.host.refreshList();
          this.currentRun = this.host.runs()[0]?.id;
        }
        this.host.changed();
        // VS Code destroys a hidden page and loads it anew when shown, so a page that says ready holds nothing yet.
        this.forgetShown();
        if (this.currentRun) await this.pushView();
        else this.post({ type: 'empty', message: NO_RUNS });
        return;
      case 'trace':
        this.currentAgent = message.agentId;
        // The webview asks only when it holds no trace for this agent, such as after the agent was
        // deselected and picked again, so this one is sent even if its version was sent before.
        this.shownTrace = undefined;
        if (message.agentId) await this.pushTrace(message.runId, message.agentId);
        return;
      case 'step': {
        let detail: StepDetail | undefined;
        try {
          detail = await this.client.call<StepDetail | undefined>('step', [message.runId, message.agentId, message.stepId]);
        } catch {
          // The webview waits on this reqId; answer it with a missing detail rather than let the request hang.
        }
        this.post({
          type: 'step',
          reqId: message.reqId,
          detail: detail ?? { name: '', input: {}, images: [], isError: false, truncated: false, missing: true },
        });
        return;
      }
      case 'openFile':
        if (!path.isAbsolute(message.path) || !fs.existsSync(message.path)) {
          void vscode.window.showInformationMessage(`This file is gone, likely with its worktree: ${message.path}`);
          return;
        }
        await vscode.window.showTextDocument(vscode.Uri.file(message.path), {
          preview: true,
          viewColumn: vscode.ViewColumn.Beside,
          selection: message.line ? new vscode.Range(message.line - 1, 0, message.line - 1, 0) : undefined,
        });
        return;
      case 'pickRun':
        await vscode.commands.executeCommand('workflowTrail.pickRun');
    }
  }

  dispose(): void {
    this.scheduleLive(false);
  }
}
