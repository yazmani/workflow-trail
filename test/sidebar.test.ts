import { describe, expect, it } from 'vitest';
import { limitFrom, liveCallFromTail, saidLine } from '../src/core/live';
import type { RunListItem } from '../src/shared/types';
import { activity, attention, filterRuns, groupByTime, limitResetAt, needsLook, overview, timeMap } from '../src/webview/sidebar/model';
import { lines, T0, toolCall, toolResult } from './fixture';

const HOUR = 3_600_000;
const run = (over: Partial<RunListItem> & { id: string }): RunListItem => ({
  name: over.id,
  summary: '',
  project: 'app',
  status: 'completed',
  startedAt: T0,
  updatedAt: T0 + HOUR,
  agents: { total: 2, finished: 2, failed: 0, running: 0 },
  ...over,
});

describe('liveCallFromTail', () => {
  it('reports the call still waiting for its result', () => {
    const tail = `{"cut-off half line\n${lines(
      toolCall('t1', 'Read', { file_path: '/repo/a.ts' }, 1),
      toolResult('t1', 'ok', 2),
      toolCall('t2', 'Bash', { command: 'cargo test', description: 'Run the tests' }, 3),
    )}`;
    expect(liveCallFromTail(tail, 'a1', 'build:one')).toEqual({
      agentId: 'a1', agent: 'build:one', kind: 'command', title: 'Run the tests', since: T0 + 3000, thinking: false,
    });
  });

  it('says what an agent did last while it thinks', () => {
    const tail = lines(toolCall('t1', 'Edit', { file_path: '/repo/a.ts', old_string: 'a', new_string: 'b' }, 1), toolResult('t1', 'ok', 4));
    expect(liveCallFromTail(tail, 'a1', 'x')).toMatchObject({ thinking: true, title: 'Edited a.ts', kind: 'edit', since: T0 + 4000 });
  });

  it('carries what the agent last wrote', () => {
    const wrote = JSON.stringify({ type: 'assistant', timestamp: new Date(T0).toISOString(), message: { role: 'assistant', content: [{ type: 'text', text: '**Tests pass.** Next, `api`.' }] } });
    const tail = lines(wrote, toolCall('t1', 'Bash', { command: 'make' }, 1));
    expect(liveCallFromTail(tail, 'a1', 'x')).toMatchObject({ title: 'make', said: 'Tests pass. Next, api.' });
    expect(saidLine('```\ncode only\n```')).toBeUndefined();
  });

  it('knows nothing from an empty tail', () => {
    expect(liveCallFromTail('', 'a1', 'x')).toBeUndefined();
  });
});

describe('limitFrom', () => {
  it('keeps the limit and when it resets', () => {
    expect(limitFrom("You've hit your 5-hour limit · resets 2:30am (Europe/Paris) · out of usage credits")).toBe('5-hour limit · resets 2:30am (Europe/Paris)');
    expect(limitFrom('{"text":"You\'ve hit your session limit · resets 3:50am (Europe/Paris)"}')).toBe('session limit · resets 3:50am (Europe/Paris)');
    expect(limitFrom('all fine')).toBeUndefined();
  });
});

describe('sidebar model', () => {
  const runs = [
    run({ id: 'live', status: 'running', startedAt: T0 + 5 * HOUR, updatedAt: T0 + 6 * HOUR, agents: { total: 3, finished: 1, failed: 0, running: 2 } }),
    run({ id: 'clean', project: 'web', agentMs: 2 * HOUR, tokens: 1000, toolCalls: 40 }),
    run({ id: 'lossy', agents: { total: 4, finished: 3, failed: 1, running: 0 }, agentMs: HOUR, tokens: 500, toolCalls: 10 }),
    run({ id: 'cut', status: 'interrupted', limit: '5-hour limit · resets 2:30am', updatedAt: T0 + 2 * HOUR }),
    run({ id: 'boom', status: 'failed', error: 'TypeError: nope', updatedAt: T0 + 3 * HOUR }),
  ];

  it('tells which runs need a look', () => {
    expect(runs.filter(needsLook).map((r) => r.id)).toEqual(['lossy', 'cut', 'boom']);
  });

  it('filters by kind, project, words and time window together', () => {
    expect(filterRuns(runs, { query: '', filter: 'live', pinned: [] }).map((r) => r.id)).toEqual(['live']);
    expect(filterRuns(runs, { query: '', filter: 'pinned', pinned: ['boom'] }).map((r) => r.id)).toEqual(['boom']);
    expect(filterRuns(runs, { query: 'typeerror', filter: 'all', pinned: [] }).map((r) => r.id)).toEqual(['boom']);
    expect(filterRuns(runs, { query: '', filter: 'all', pinned: [], project: 'web' }).map((r) => r.id)).toEqual(['clean']);
    expect(filterRuns(runs, { query: '', filter: 'all', pinned: [], window: [T0 + 4 * HOUR, T0 + 7 * HOUR] }).map((r) => r.id)).toEqual(['live']);
  });

  it('groups by the day people remember', () => {
    const now = new Date(T0).setHours(12, 0, 0, 0);
    const groups = groupByTime([run({ id: 'a', updatedAt: now - HOUR }), run({ id: 'b', updatedAt: now - 24 * HOUR }), run({ id: 'c', updatedAt: now - 40 * 24 * HOUR })], now);
    expect(groups.map((g) => [g.title, g.runs.map((r) => r.id)])).toEqual([['Today', ['a']], ['Yesterday', ['b']], ['Older', ['c']]]);
  });

  it('adds up a period and its success rate', () => {
    const o = overview(runs, T0 + 6 * HOUR);
    expect(o).toMatchObject({ runs: 5, live: 1, finished: 1, troubled: 3, agentMs: 3 * HOUR, tokens: 1500, toolCalls: 50, limitHits: 1 });
    expect(o.successRate).toBeCloseTo(0.25);
  });

  it('counts runs per hour by how they went', () => {
    const buckets = activity(runs, '24h', T0 + 6 * HOUR);
    expect(buckets).toHaveLength(24);
    const filled = buckets.filter((b) => b.completed + b.troubled + b.running);
    expect(filled.map((b) => [b.completed, b.troubled, b.running])).toEqual([[1, 3, 0], [0, 0, 1]]);
  });

  it('puts the worst recent trouble first', () => {
    const items = attention(runs, T0 + 6 * HOUR);
    expect(items.map((i) => [i.runId, i.tone])).toEqual([['boom', 'bad'], ['cut', 'warn'], ['lossy', 'bad']]);
    expect(items[1]!.detail).toContain('5-hour limit');
    expect(attention(runs, T0 + 30 * 24 * HOUR)).toEqual([]);
  });
});

describe('timeMap', () => {
  it('maps time straight across when agents kept working', () => {
    const map = timeMap([[0, 60], [50, 100]], 0, 100);
    expect(map.breaks).toEqual([]);
    expect(map.at(25)).toBeCloseTo(0.25);
  });

  it('folds a long idle stretch so the work keeps the width', () => {
    const map = timeMap([[0, 10], [90, 100]], 0, 100);
    expect(map.breaks).toHaveLength(1);
    expect(map.breaks[0]!.ms).toBe(80);
    expect(map.at(10)).toBeCloseTo(0.485);
    expect(map.at(90)).toBeCloseTo(0.515);
    expect(map.at(100)).toBeCloseTo(1);
  });
});


describe('worth a look', () => {
  const at = new Date(2026, 11, 2, 1, 10).getTime();
  const cut = run({ id: 'cut', name: 'nightly', status: 'interrupted', limit: '5-hour limit · resets 2:30am (Europe/Paris)', updatedAt: at, endedAt: at, agents: { total: 4, finished: 0, failed: 0, running: 0 } });
  it('works out when a limit resets, and says when a cut-off run is ready to resume', () => {
    expect(limitResetAt('5-hour limit · resets 2:30am (Europe/Paris)', at)).toBe(new Date(2026, 11, 2, 2, 30).getTime());
    expect(limitResetAt('5-hour limit · resets 1am', at)).toBe(new Date(2026, 11, 3, 1, 0).getTime());
    expect(limitResetAt('weekly limit', at)).toBeUndefined();
    expect(attention([cut], at + 20 * 60_000)[0]!.detail).toBe('Hit the 5-hour limit · resets in 1h · 0 of 4 agents done');
    expect(attention([cut], at + 2 * HOUR)[0]!.detail).toBe('Hit the 5-hour limit, which has reset since: ready to resume · 0 of 4 agents done');
  });
  it('leaves out runs that sorted themselves out, and runs opened since they ended', () => {
    const retried = run({ id: 'retried', status: 'completed', limit: '5-hour limit · resets 2:30am', updatedAt: at });
    expect(attention([retried], at + HOUR)).toEqual([]);
    expect(attention([cut], at + HOUR, undefined, undefined, { cut: at + 5 * 60_000 })).toEqual([]);
    expect(attention([cut], at + HOUR, undefined, undefined, { cut: at - 60_000 })).toHaveLength(1);
  });
});
