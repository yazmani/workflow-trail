import * as vscode from 'vscode';
import type { NotifyMode, RunListItem } from '../shared/types';

const span = (ms: number): string => {
  const minutes = Math.max(0, Math.round(ms / 60_000));
  if (minutes < 60) return `${minutes}m`;
  return minutes % 60 ? `${Math.floor(minutes / 60)}h ${minutes % 60}m` : `${minutes / 60}h`;
};

/** Says when a run that was running ends, so nobody has to keep watching. */
export function announceEnded(
  before: ReadonlyMap<string, RunListItem['status']>,
  next: RunListItem[],
  mode: NotifyMode,
  actions: { open: (runId: string) => void; copyReport: (runId: string) => void },
): void {
  if (mode === 'off') return;
  for (const run of next) {
    if (before.get(run.id) !== 'running' || run.status === 'running') continue;
    const bad = run.status !== 'completed' || run.agents.failed > 0;
    if (mode === 'failures' && !bad) continue;
    const took = run.startedAt ? ` in ${span((run.endedAt ?? Date.now()) - run.startedAt)}` : '';
    const text = run.status === 'completed'
      ? `${run.name} finished${took}: ${run.agents.finished} of ${run.agents.total} agents done${run.agents.failed ? `, ${run.agents.failed} failed` : ''}.`
      : run.limit
        ? `${run.name} was cut off by the ${run.limit}.`
        : `${run.name} ${run.status === 'failed' ? 'failed' : 'stopped'}${took}${run.error ? `: ${run.error}` : '.'}`;
    const show = bad ? vscode.window.showWarningMessage : vscode.window.showInformationMessage;
    void show(text, 'Open Run', 'Copy Report').then((choice) => {
      if (choice === 'Open Run') actions.open(run.id);
      else if (choice === 'Copy Report') actions.copyReport(run.id);
    });
  }
}
