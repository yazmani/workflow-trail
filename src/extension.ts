import * as fs from 'node:fs';
import * as path from 'node:path';
import * as vscode from 'vscode';
import { reportMarkdown } from './core/report';
import { announceEnded } from './host/notifications';
import { PlanLimits } from './host/planLimits';
import { ReaderClient } from './host/readerClient';
import { NO_RUNS, RUN_VIEW, RunPanel } from './host/runPanel';
import { claudeDir, notifyMode, planLimitsMode, setSetting } from './host/settings';
import { SIDEBAR_VIEW, SidebarProvider } from './host/sidebar';
import { StatusBar } from './host/statusBar';
import { type FromSidebar, isSubagents, type RunListItem, type RunView, type SidebarAction } from './shared/types';

const PINS_KEY = 'workflowTrail.pinned';
const SEEN_KEY = 'workflowTrail.seen';
const SEEN_KEEP_MS = 30 * 24 * 3_600_000;
const LIST_REFRESH_MS = 10_000;
/** While something runs and the sidebar is open, the list refreshes this often so live cards keep up. */
const LIVE_LIST_REFRESH_MS = 3000;

const friendlyTime = (at: number): string => {
  const minutes = Math.round((Date.now() - at) / 60_000);
  if (minutes < 1) return 'just now';
  if (minutes < 60) return `${minutes}m ago`;
  if (minutes < 60 * 24) return `${Math.round(minutes / 60)}h ago`;
  return `${Math.round(minutes / (60 * 24))}d ago`;
};

/**
 * Wires the pieces together: the run list is read here and fanned out to the sidebar, the status bar,
 * notifications and plan limits; the run panel reads its own run.
 */
export function activate(context: vscode.ExtensionContext): { runs: () => RunListItem[]; shownRun: () => string | undefined } {
  const client = new ReaderClient(path.join(context.extensionPath, 'dist', 'worker.js'), claudeDir);
  let runs: RunListItem[] = [];
  let loaded = false;
  let listedAt = 0;
  let listError: string | undefined;
  const lastStatus = new Map<string, RunListItem['status']>();
  /**
   * The status bar, notifications and plan limits follow workflows only: a session starts subagents many
   * times an hour, and says itself when they are done.
   */
  const workflows = (): RunListItem[] => runs.filter((r) => !isSubagents(r));
  const isLive = (): boolean => workflows().some((r) => r.status === 'running');

  const pinned = (): string[] => context.globalState.get<string[]>(PINS_KEY, []);
  const seen = (): Record<string, number> => context.globalState.get<Record<string, number>>(SEEN_KEY, {});
  const markSeen = async (runId: string): Promise<void> => {
    const now = Date.now();
    const kept = Object.fromEntries(Object.entries(seen()).filter(([, at]) => now - at < SEEN_KEEP_MS));
    await context.globalState.update(SEEN_KEY, { ...kept, [runId]: now });
    pushSidebar();
  };

  const sidebar = new SidebarProvider(
    context.extensionUri,
    (message) => void onSidebar(message).catch((error: unknown) => console.error('Workflow Trail:', error)),
    () => void refreshList(),
  );
  const status = new StatusBar();
  const showStatus = (): void => status.show(workflows(), limits.on ? limits.state() : undefined);
  const limits = new PlanLimits(context.globalState, isLive, () => {
    pushSidebar();
    showStatus();
  });
  const panel = new RunPanel(context.extensionUri, client, {
    // What a panel with nothing to restore falls back to: the latest workflow, if there is one.
    runs: () => (workflows().length ? workflows() : runs),
    refreshList: () => refreshList(),
    changed: () => pushSidebar(),
    opened: (runId) => void markSeen(runId),
  });

  const pushSidebar = (): void =>
    sidebar.post({
      type: 'state',
      state: { quota: limits.state(), seen: seen(), runs, pinned: pinned(), shownRun: panel.openRun, claudeDir: claudeDir(), notify: notifyMode(), loaded, error: listError, at: listedAt },
    });

  let listTick: NodeJS.Timeout | undefined;
  const scheduleList = (live: boolean): void => {
    if (listTick) clearTimeout(listTick);
    listTick = setTimeout(() => void refreshList(), live && sidebar.visible ? LIVE_LIST_REFRESH_MS : LIST_REFRESH_MS);
  };

  const refreshList = async (): Promise<void> => {
    try {
      const before = new Set(runs.filter((r) => r.status === 'running').map((r) => r.id));
      runs = await client.call<RunListItem[]>('list', []);
      // The reader treats a missing or unreadable folder as "no runs"; it says so itself, so the sidebar can point at the setting.
      listError = await client.call<string | undefined>('folderProblem', []);
      if (loaded) {
        announceEnded(lastStatus, workflows(), notifyMode(), {
          open: (id) => void panel.open(id),
          copyReport: (id) => void runAction('copyReport', id),
        });
      }
      if (loaded && workflows().some((r) => r.status === 'running' && !before.has(r.id))) void limits.poll();
      for (const run of runs) lastStatus.set(run.id, run.status);
      loaded = true;
      listedAt = Date.now();
      pushSidebar();
      const live = runs.filter((r) => r.status === 'running');
      if (sidebar.view) {
        sidebar.view.badge = live.length ? { value: live.length, tooltip: `${live.length} ${live.length === 1 ? 'run' : 'runs'} running` } : undefined;
      }
      scheduleList(live.length > 0);
      showStatus();
    } catch (error) {
      console.error('Workflow Trail: could not list runs', error);
      listError = error instanceof Error && error.message ? `Could not read the run list: ${error.message}` : 'Could not read the run list.';
      pushSidebar();
      scheduleList(false);
    }
  };

  const runAction = async (action: SidebarAction, runId: string): Promise<void> => {
    const run = runs.find((r) => r.id === runId);
    switch (action) {
      case 'open':
        await panel.open(runId);
        return;
      case 'pin': {
        const list = pinned();
        await context.globalState.update(PINS_KEY, list.includes(runId) ? list.filter((id) => id !== runId) : [runId, ...list]);
        pushSidebar();
        return;
      }
      case 'copyId':
        await vscode.env.clipboard.writeText(runId);
        void vscode.window.setStatusBarMessage('$(check) Run id copied', 2500);
        return;
      case 'copyReport': {
        const view = await client.call<RunView | undefined>('view', [runId]);
        if (!view) {
          void vscode.window.showInformationMessage('This run is no longer on disk.');
          return;
        }
        await vscode.env.clipboard.writeText(reportMarkdown(view));
        void vscode.window.setStatusBarMessage(`$(check) Report for ${view.name} copied as Markdown`, 3000);
        return;
      }
      case 'reveal':
        if (run?.folder) await vscode.commands.executeCommand('revealFileInOS', vscode.Uri.file(run.folder));
        return;
      case 'openScript':
        if (run?.scriptPath && fs.existsSync(run.scriptPath)) {
          await vscode.window.showTextDocument(vscode.Uri.file(run.scriptPath), { preview: true });
        } else void vscode.window.showInformationMessage('This run has no saved script.');
    }
  };

  const onSidebar = async (message: FromSidebar): Promise<void> => {
    switch (message.type) {
      case 'ready':
        pushSidebar();
        await refreshList();
        return;
      case 'run':
        await runAction(message.action, message.runId);
        return;
      case 'openAgent':
        await panel.open(message.runId, message.agentId);
        return;
      case 'notify':
        await setSetting('notify', message.mode);
        pushSidebar();
        return;
      case 'settings':
        await vscode.commands.executeCommand('workbench.action.openSettings', '@ext:yazmani.workflow-trail');
        return;
      case 'refresh':
        limits.pollIfStale();
        await refreshList();
        return;
      case 'dismiss':
        await markSeen(message.runId);
        return;
      case 'quota':
        if (message.action === 'enable') await setSetting('planLimits', 'on');
        else if (message.action === 'dismiss' || message.action === 'disable') await setSetting('planLimits', 'off');
        else void limits.poll();
        return;
    }
  };

  const pickRun = async (): Promise<void> => {
    await refreshList();
    const picked = await vscode.window.showQuickPick(
      runs.map((run) => ({
        label: `$(${run.status === 'running' ? 'sync~spin' : run.status === 'completed' ? 'pass' : run.status === 'failed' ? 'error' : 'circle-slash'}) ${run.name}`,
        description: `${isSubagents(run) ? 'subagents, ' : ''}${run.project}, ${friendlyTime(run.updatedAt)}`,
        detail: run.summary,
        id: run.id,
      })),
      { placeHolder: 'Open a workflow run or a group of subagents', matchOnDescription: true, matchOnDetail: true },
    );
    if (picked) await panel.open(picked.id);
  };

  const contextRun = (handler: (runId: string) => Promise<void>) => (arg?: { runId?: string }): Promise<void> | undefined =>
    arg?.runId ? handler(arg.runId) : undefined;

  context.subscriptions.push(
    client,
    status,
    panel,
    limits,
    vscode.window.registerWebviewViewProvider(SIDEBAR_VIEW, sidebar),
    { dispose: () => listTick && clearTimeout(listTick) },
    vscode.commands.registerCommand('workflowTrail.checkLimits', async () => {
      if (planLimitsMode() !== 'on') await setSetting('planLimits', 'on');
      else await limits.poll();
    }),
    vscode.commands.registerCommand('workflowTrail.focusSearch', async () => {
      await vscode.commands.executeCommand(`${SIDEBAR_VIEW}.focus`);
      sidebar.post({ type: 'focusSearch' });
    }),
    vscode.commands.registerCommand('workflowTrail.run.open', contextRun((id) => runAction('open', id))),
    vscode.commands.registerCommand('workflowTrail.run.pin', contextRun((id) => runAction('pin', id))),
    vscode.commands.registerCommand('workflowTrail.run.unpin', contextRun((id) => runAction('pin', id))),
    vscode.commands.registerCommand('workflowTrail.run.copyReport', contextRun((id) => runAction('copyReport', id))),
    vscode.commands.registerCommand('workflowTrail.run.copyId', contextRun((id) => runAction('copyId', id))),
    vscode.commands.registerCommand('workflowTrail.run.reveal', contextRun((id) => runAction('reveal', id))),
    vscode.commands.registerCommand('workflowTrail.run.openScript', contextRun((id) => runAction('openScript', id))),
    vscode.commands.registerCommand('workflowTrail.openRun', (runId: string, agentId?: string) => panel.open(runId, agentId)),
    vscode.commands.registerCommand('workflowTrail.pickRun', pickRun),
    vscode.commands.registerCommand('workflowTrail.refresh', refreshList),
    vscode.commands.registerCommand('workflowTrail.openLatest', async () => {
      await refreshList();
      const first = workflows()[0] ?? runs[0];
      if (first) await panel.open(first.id);
      else void vscode.window.showInformationMessage(NO_RUNS);
    }),
    vscode.window.registerWebviewPanelSerializer(RUN_VIEW, {
      deserializeWebviewPanel: async (restored, state: { runId?: string } | undefined) => panel.restore(restored, state?.runId),
    }),
    vscode.workspace.onDidChangeConfiguration((event) => {
      if (event.affectsConfiguration('workflowTrail.claudeDir')) {
        client.restart();
        lastStatus.clear();
        loaded = false;
        void refreshList();
      }
      if (event.affectsConfiguration('workflowTrail.notify')) pushSidebar();
      if (event.affectsConfiguration('workflowTrail.planLimits')) {
        if (limits.on) void limits.poll();
        else limits.reset();
        pushSidebar();
        showStatus();
      }
    }),
  );

  void refreshList();
  if (limits.on) void limits.poll();
  return { runs: () => runs, shownRun: () => panel.shownRun };
}

export function deactivate(): void {
  // Disposables registered in activate stop the worker and timers.
}
