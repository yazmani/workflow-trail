/** Facts about a run's timing that several views of the run panel need. */
import type { RunView } from '../../shared/types';
import { timeScale } from '../ui/format';

/** When the run ended, or now while it runs. */
export function runEnd(run: RunView, now: number): number {
  if (run.status === 'running') return now;
  const agents = run.phases.flatMap((p) => p.agents);
  return Math.max(run.endedAt ?? 0, ...agents.map((a) => a.endedAt ?? 0), run.startedAt + 1);
}

/** The longest stretch with no agent working, when it is long enough to matter. */
export function longestIdle(run: RunView, now: number): number {
  const intervals = run.phases.flatMap((p) => p.agents)
    .filter((a) => a.startedAt)
    .map((a): [number, number] => [a.startedAt!, a.endedAt ?? (a.status === 'running' ? now : a.startedAt!)]);
  return Math.max(0, ...timeScale(intervals, run.startedAt, runEnd(run, now)).gaps.map(([a, b]) => b - a));
}

export const LIMIT_PAUSE_MS = 10 * 60_000;
