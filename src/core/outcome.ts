/** How a run and each of its agents ended, judged from saved state and results. */
import type { AgentStatus, RunStatus, Verdict } from '../shared/types';

/** A run with no final state counts as interrupted once it has been silent this long, even if its session is open. */
const LIVE_SILENCE_MS = 2 * 60 * 60 * 1000;
/** Without a session registry entry, a run counts as live only while its files keep changing. */
const UNKNOWN_SESSION_SILENCE_MS = 3 * 60 * 1000;

const VERDICT_KEYS = ['ready', 'approved', 'passed', 'pass', 'success', 'ok', 'merged', 'done', 'complete'];

export function verdictOf(result: unknown): Verdict | undefined {
  if (typeof result !== 'object' || result === null || Array.isArray(result)) return undefined;
  const record = result as Record<string, unknown>;
  for (const key of VERDICT_KEYS) {
    const value = record[key];
    if (typeof value !== 'boolean') continue;
    const word = key.charAt(0).toUpperCase() + key.slice(1);
    return { ok: value, label: value ? word : `Not ${key}` };
  }
  return undefined;
}

const OUTCOME_KEYS = ['summary', 'verdict', 'outcome', 'conclusion', 'message', 'built', 'fixed', 'changes', 'result'];

/** One line on how an agent ended, taken from its result. */
export const firstLineOf = (text: string): string => {
  const line = text.trim().split('\n', 1)[0] ?? '';
  return line.length > 140 ? `${line.slice(0, 139)}…` : line;
};

export function outcomeLine(result: unknown): string | undefined {
  const trim = (s: string): string => {
    const lines = s.split('\n').map((l) => l.trim()).filter(Boolean);
    // A line that only introduces a list says little by itself, so prefer what follows it.
    const line = (lines[0]?.endsWith(':') ? lines[1] ?? lines[0] : lines[0] ?? '').replace(/^[-*]\s+/, '');
    return line.length > 160 ? `${line.slice(0, 159)}…` : line;
  };
  if (typeof result === 'string') return trim(result) || undefined;
  if (typeof result !== 'object' || result === null || Array.isArray(result)) return undefined;
  const record = result as Record<string, unknown>;
  for (const key of OUTCOME_KEYS) {
    const value = record[key];
    if (typeof value === 'string' && value.trim()) return trim(value);
  }
  const strings = Object.values(record).filter((v): v is string => typeof v === 'string');
  const prose = strings.find((s) => s.includes(' ')) ?? strings[0];
  if (prose) return trim(prose);
  const list = Object.entries(record).find(([, v]) => Array.isArray(v));
  if (list) {
    const count = (list[1] as unknown[]).length;
    return count === 0 ? `No ${list[0].replace(/_/g, ' ')}` : `${count} ${list[0].replace(/_/g, ' ')}`;
  }
  return undefined;
}

export interface AgentFacts {
  started: boolean;
  supersededByRetry: boolean;
  journalResult: boolean;
  journalFailed: boolean;
  journalStopped?: boolean;
  progressState?: string;
  cached?: boolean;
}

export function agentStatus(facts: AgentFacts, runStatus: RunStatus): AgentStatus {
  if (facts.journalResult || facts.progressState === 'done') return facts.cached ? 'reused' : 'done';
  if (facts.supersededByRetry) return 'retried';
  if (facts.journalFailed || facts.progressState === 'error') return 'failed';
  return runStatus === 'running' && !facts.journalStopped ? 'running' : 'stopped';
}

/** Agents that start after the final state was saved mean the run was resumed, so that state no longer describes it. */
export const RESUME_GRACE_MS = 30_000;

export function runStatusOf(
  stateStatus: string | undefined,
  sessionAlive: boolean | undefined,
  lastWrite: number,
  now: number,
  resumed = false,
): RunStatus {
  if (resumed) return runStatusOf(undefined, sessionAlive, lastWrite, now);
  if (stateStatus === 'completed') return 'completed';
  if (stateStatus === 'failed') return 'failed';
  if (stateStatus === 'killed') return 'stopped';
  if (stateStatus) return 'interrupted';
  const silence = now - lastWrite;
  if (sessionAlive === true) return silence < LIVE_SILENCE_MS ? 'running' : 'interrupted';
  if (sessionAlive === false) return 'interrupted';
  return silence < UNKNOWN_SESSION_SILENCE_MS ? 'running' : 'interrupted';
}
