/** Grouping, filtering and ranking runs for the sidebar, with no UI code. */
import type { RunListItem } from '../../shared/types';

export type RunFilter = 'all' | 'live' | 'issues' | 'pinned';
export type Range = '24h' | '7d' | '30d';
export type Grouping = 'time' | 'project';

const HOUR = 3_600_000;
const DAY = 24 * HOUR;

export const isLive = (run: RunListItem): boolean => run.status === 'running';

/** A run that ended badly, lost agents along the way, or was cut off by a usage limit. */
export function needsLook(run: RunListItem): boolean {
  if (run.status === 'running') return false;
  return run.status !== 'completed' || run.agents.failed > 0 || Boolean(run.limit);
}

export function matches(run: RunListItem, query: string): boolean {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  if (!words.length) return true;
  const hay = [run.name, run.project, run.summary, run.id, run.model ?? '', run.error ?? '', run.status, ...(run.crew ?? []).map((c) => c.label)]
    .join(' ')
    .toLowerCase();
  return words.every((w) => hay.includes(w));
}

export interface Criteria {
  query: string;
  filter: RunFilter;
  pinned: string[];
  project?: string;
  /** Only runs active inside this window. */
  window?: [number, number];
}

export function filterRuns(runs: RunListItem[], c: Criteria): RunListItem[] {
  return runs.filter((run) => {
    if (c.filter === 'live' && !isLive(run)) return false;
    if (c.filter === 'issues' && !needsLook(run)) return false;
    if (c.filter === 'pinned' && !c.pinned.includes(run.id)) return false;
    if (c.project && run.project !== c.project) return false;
    if (c.window && !(run.startedAt < c.window[1] && (run.endedAt ?? run.updatedAt) >= c.window[0])) return false;
    return matches(run, c.query);
  });
}

export interface Group {
  key: string;
  title: string;
  runs: RunListItem[];
}

const startOfDay = (at: number): number => {
  const d = new Date(at);
  d.setHours(0, 0, 0, 0);
  return d.getTime();
};

/** Today, yesterday, this week, this month, earlier: the way people remember when something ran. */
export function groupByTime(runs: RunListItem[], now: number): Group[] {
  const today = startOfDay(now);
  const buckets: [string, string, number][] = [
    ['today', 'Today', today],
    ['yesterday', 'Yesterday', today - DAY],
    ['week', 'Earlier this week', today - 6 * DAY],
    ['month', 'Earlier this month', today - 29 * DAY],
    ['older', 'Older', -Infinity],
  ];
  const groups = buckets.map(([key, title]) => ({ key, title, runs: [] as RunListItem[] }));
  for (const run of runs) {
    const at = run.updatedAt || run.startedAt;
    const index = buckets.findIndex(([, , from]) => at >= from);
    groups[index]!.runs.push(run);
  }
  return groups.filter((g) => g.runs.length);
}

/** Projects ordered by their latest activity. */
export function groupByProject(runs: RunListItem[]): Group[] {
  const map = new Map<string, RunListItem[]>();
  for (const run of runs) map.set(run.project, [...(map.get(run.project) ?? []), run]);
  return [...map]
    .map(([project, list]) => ({ key: `project:${project}`, title: project, runs: list }))
    .sort((a, b) => Math.max(...b.runs.map((r) => r.updatedAt)) - Math.max(...a.runs.map((r) => r.updatedAt)));
}

export interface Bucket {
  from: number;
  to: number;
  completed: number;
  troubled: number;
  running: number;
  agentMs: number;
}

/** Runs per hour for a day, per day otherwise, by when they started. */
export function activity(runs: RunListItem[], range: Range, now: number): Bucket[] {
  const step = range === '24h' ? HOUR : DAY;
  const count = range === '24h' ? 24 : range === '7d' ? 7 : 30;
  const end = range === '24h' ? Math.floor(now / HOUR) * HOUR + HOUR : startOfDay(now) + DAY;
  const buckets: Bucket[] = Array.from({ length: count }, (_, i) => ({
    from: end - (count - i) * step,
    to: end - (count - i - 1) * step,
    completed: 0,
    troubled: 0,
    running: 0,
    agentMs: 0,
  }));
  for (const run of runs) {
    const bucket = buckets.find((b) => run.startedAt >= b.from && run.startedAt < b.to);
    if (!bucket) continue;
    if (isLive(run)) bucket.running++;
    else if (needsLook(run)) bucket.troubled++;
    else bucket.completed++;
    bucket.agentMs += run.agentMs ?? 0;
  }
  return buckets;
}

export interface Overview {
  runs: number;
  finished: number;
  troubled: number;
  live: number;
  /** Share of settled runs that finished with every agent done, 0–1, or undefined with nothing settled. */
  successRate?: number;
  agents: number;
  failedAgents: number;
  retries: number;
  agentMs: number;
  wallMs: number;
  toolCalls: number;
  tokens: number;
  limitHits: number;
}

export function overview(runs: RunListItem[], now: number): Overview {
  const settled = runs.filter((r) => !isLive(r));
  const clean = settled.filter((r) => !needsLook(r));
  const sum = (pick: (r: RunListItem) => number | undefined): number => runs.reduce((n, r) => n + (pick(r) ?? 0), 0);
  return {
    runs: runs.length,
    finished: clean.length,
    troubled: settled.length - clean.length,
    live: runs.length - settled.length,
    successRate: settled.length ? clean.length / settled.length : undefined,
    agents: sum((r) => r.agents.total),
    failedAgents: sum((r) => r.agents.failed),
    retries: sum((r) => r.retries),
    agentMs: sum((r) => r.agentMs),
    wallMs: sum((r) => (r.startedAt ? Math.max(0, (r.endedAt ?? (isLive(r) ? now : r.updatedAt)) - r.startedAt) : 0)),
    toolCalls: sum((r) => r.toolCalls),
    tokens: sum((r) => r.tokens),
    limitHits: runs.filter((r) => r.limit).length,
  };
}

export interface ProjectShare {
  project: string;
  runs: number;
  agentMs: number;
  troubled: number;
}

export function projectShares(runs: RunListItem[], top = 4): ProjectShare[] {
  const map = new Map<string, ProjectShare>();
  for (const run of runs) {
    const share = map.get(run.project) ?? { project: run.project, runs: 0, agentMs: 0, troubled: 0 };
    share.runs++;
    share.agentMs += run.agentMs ?? 0;
    if (needsLook(run)) share.troubled++;
    map.set(run.project, share);
  }
  return [...map.values()].sort((a, b) => b.agentMs - a.agentMs || b.runs - a.runs).slice(0, top);
}

export type Tone = 'bad' | 'warn';
export interface Attention {
  runId: string;
  tone: Tone;
  title: string;
  detail: string;
  at: number;
}

/**
 * When a usage limit named in "5-hour limit · resets 2:30am (Europe/Paris)" resets: the first such time after
 * the run was cut off, in local time. Undefined when the text names no clock time.
 */
export function limitResetAt(limit: string, cutAt: number): number | undefined {
  const m = /resets\s+(\d{1,2})(?::(\d{2}))?\s*(am|pm)?/i.exec(limit);
  if (!m || !cutAt) return undefined;
  let hour = Number(m[1]);
  const pm = m[3]?.toLowerCase() === 'pm';
  if (m[3]) hour = (hour % 12) + (pm ? 12 : 0);
  if (hour > 23) return undefined;
  const at = new Date(cutAt);
  at.setHours(hour, Number(m[2] ?? 0), 0, 0);
  return at.getTime() <= cutAt ? at.getTime() + DAY : at.getTime();
}

const resetNote = (limit: string, cutAt: number, now: number): string => {
  const reset = limitResetAt(limit, cutAt);
  if (reset === undefined) return `Hit the ${limit}`;
  const name = limit.split('·')[0]!.trim();
  return reset <= now ? `Hit the ${name}, which has reset since: ready to resume` : `Hit the ${name} · resets in ${longSpan(reset - now)}`;
};

/**
 * The few recent runs that still need something from you, worst first. A run that retried its way past a limit
 * and finished needs nothing, so it is left out, and so is any run you have opened since it ended (seen maps a
 * run to when it was last opened).
 */
export function attention(runs: RunListItem[], now: number, within = 7 * DAY, max = 4, seen: Record<string, number> = {}): Attention[] {
  const out: (Attention & { weight: number })[] = [];
  for (const run of runs) {
    const at = run.endedAt ?? run.updatedAt ?? run.startedAt;
    if (now - at > within || !needsLook(run) || (seen[run.id] ?? 0) >= at) continue;
    const done = `${run.agents.finished} of ${run.agents.total} agents done`;
    if (run.status === 'failed') out.push({ runId: run.id, tone: 'bad', title: `${run.name} failed`, detail: run.error ?? done, at, weight: 4 });
    else if (run.limit && run.status !== 'completed') {
      out.push({ runId: run.id, tone: 'warn', title: `${run.name} was cut off`, detail: `${resetNote(run.limit, at, now)} · ${done}`, at, weight: 3 });
    } else if (run.status === 'interrupted') {
      out.push({ runId: run.id, tone: 'warn', title: `${run.name} never finished`, detail: `Its session went quiet · ${done}`, at, weight: 2 });
    } else if (run.status === 'stopped') {
      out.push({ runId: run.id, tone: 'warn', title: `${run.name} was stopped`, detail: done, at, weight: 2 });
    } else if (run.agents.failed > 0) {
      const lost = `${run.agents.failed} of ${run.agents.total} ${run.agents.total === 1 ? 'agent' : 'agents'} failed`;
      out.push({ runId: run.id, tone: 'bad', title: `${run.name}: ${lost}`, detail: run.limit ? `Some hit the ${run.limit.split('·')[0]!.trim()}` : 'The run finished without them', at, weight: 1 });
    }
  }
  return out.sort((a, b) => b.weight - a.weight || b.at - a.at).slice(0, max).map(({ weight: _w, ...rest }) => rest);
}

export function ago(at: number, now: number): string {
  const minutes = Math.round((now - at) / 60_000);
  if (minutes < 1) return 'just now';
  if (minutes < 60) return `${minutes}m ago`;
  if (minutes < 60 * 24) return `${Math.round(minutes / 60)}h ago`;
  const days = Math.round(minutes / (60 * 24));
  if (days < 7) return `${days}d ago`;
  return new Date(at).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
}

export function compact(n: number): string {
  if (n < 1000) return String(Math.round(n));
  if (n < 1_000_000) return `${(n / 1000).toFixed(n < 10_000 ? 1 : 0)}k`;
  if (n < 1_000_000_000) return `${(n / 1_000_000).toFixed(n < 10_000_000 ? 1 : 0)}M`;
  return `${(n / 1_000_000_000).toFixed(1)}B`;
}

/** A long span in at most two units: 41h 12m, 3d 4h. */
export function longSpan(ms: number): string {
  const minutes = Math.max(0, Math.round(ms / 60_000));
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  if (hours < 48) return minutes % 60 ? `${hours}h ${minutes % 60}m` : `${hours}h`;
  const days = Math.floor(hours / 24);
  return hours % 24 ? `${days}d ${hours % 24}h` : `${days}d`;
}

export interface TimeMap {
  /** Where a moment falls across the chart, 0 to 1. */
  at: (t: number) => number;
  /** Where idle stretches were folded, 0 to 1, with how long each was. */
  breaks: { at: number; ms: number }[];
}

/**
 * Maps time onto a chart, folding long stretches when no agent was working (a run resumed hours later)
 * into a thin break, so the work itself keeps the width.
 */
export function timeMap(spans: [number, number][], from: number, to: number, foldShare = 0.15, foldWidth = 0.03): TimeMap {
  const total = Math.max(1, to - from);
  const merged: [number, number][] = [];
  for (const [s, e] of [...spans].sort((a, b) => a[0] - b[0])) {
    const last = merged[merged.length - 1];
    if (last && s <= last[1]) last[1] = Math.max(last[1], e);
    else merged.push([s, e]);
  }
  const gaps: [number, number][] = [];
  let cursor = from;
  for (const [s, e] of merged) {
    if (s - cursor > total * foldShare) gaps.push([cursor, s]);
    cursor = Math.max(cursor, e);
  }
  if (!gaps.length) return { at: (t) => Math.min(1, Math.max(0, (t - from) / total)), breaks: [] };
  const folded = gaps.reduce((n, [s, e]) => n + (e - s), 0);
  const scale = (1 - foldWidth * gaps.length) / Math.max(1, total - folded);
  const at = (t: number): number => {
    let x = 0;
    let prev = from;
    for (const [s, e] of gaps) {
      if (t <= s) break;
      x += (s - prev) * scale;
      if (t < e) return Math.min(1, x + ((t - s) / (e - s)) * foldWidth);
      x += foldWidth;
      prev = e;
    }
    return Math.min(1, Math.max(0, x + (Math.max(t, prev) - prev) * scale));
  };
  return { at, breaks: gaps.map(([s, e]) => ({ at: at(s) + foldWidth / 2, ms: e - s })) };
}
