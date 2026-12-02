/** Small helpers several sidebar sections share. */
import type { RunListItem } from '../../shared/types';
import { isLive } from './model';

/** A call this long is worth pointing out: the agent may be stuck. */
export const LONG_CALL_MS = 10 * 60_000;

export const wallMs = (run: RunListItem, now: number): number =>
  run.startedAt ? Math.max(0, (run.endedAt ?? (isLive(run) ? now : run.updatedAt)) - run.startedAt) : 0;
export const plural = (n: number, one: string, many = `${one}s`): string => `${n.toLocaleString('en-US')} ${n === 1 ? one : many}`;
