import { describe, expect, it } from 'vitest';
import { statusView } from '../src/core/status';
import type { RunListItem } from '../src/shared/types';
import { T0 } from './fixture';

const MIN = 60_000;
const run = (over: Partial<RunListItem> & { id: string }): RunListItem => ({
  name: over.id, summary: '', project: 'app', status: 'completed', startedAt: T0, updatedAt: T0 + 10 * MIN,
  agents: { total: 4, finished: 4, failed: 0, running: 0 }, ...over,
});

describe('statusView', () => {
  it('shows the live run with progress, its phase, time and a stuck call', () => {
    const live = run({
      id: 'live', name: 'nightly-build', status: 'running', agents: { total: 24, finished: 22, failed: 1, running: 2 },
      phaseCounts: [{ title: 'Build', total: 8, done: 8, failed: 0, running: 0 }, { title: 'Fix', total: 8, done: 6, failed: 0, running: 2 }],
      live: [
        { agentId: 'a', agent: 'fix:facts', kind: 'command', title: 'Run the *tests*', since: T0 + 50 * MIN, thinking: false },
        { agentId: 'b', agent: 'fix:y', kind: 'edit', title: 'Edited a.ts', since: T0 + 64 * MIN, thinking: true },
      ],
    });
    const view = statusView([live, run({ id: 'other', status: 'running' })], T0 + 65 * MIN)!;
    expect(view.text).toBe('$(sync~spin) nightly-build · 22/24 $(error) 1 $(watch) · Fix · 1h 5m  +1');
    expect(view).toMatchObject({ runId: 'live', tone: 'live' });
    expect(view.tooltip).toContain('$(pass) Build 8/8  ·  $(sync~spin) **Fix** 6/8');
    expect(view.tooltip).toContain('Run the \\*tests\\* · 15m $(warning) long call');
    expect(view.tooltip).toContain('_thinking, after_ Edited a.ts · 1m');
    expect(view.tooltip).toContain(`command:workflowTrail.openRun?${encodeURIComponent('["live"]')}`);
  });

  it('adds plan limits, what the run used and a warning when it is heading into a limit', () => {
    const now = T0 + 30 * MIN;
    const resetsAt = now + 2 * 60 * MIN;
    const samples = [{ at: T0 - MIN, percent: 33, resetsAt }, { at: T0 + 10 * MIN, percent: 43, resetsAt }, { at: now, percent: 63, resetsAt }];
    const quota = { mode: 'on' as const, checking: false, windows: [{ key: 'session', kind: 'session' as const, label: '5-hour', percent: 63, resetsAt }], history: { session: samples } };
    const view = statusView([run({ id: 'live', name: 'cook', status: 'running', agents: { total: 8, finished: 0, failed: 0, running: 8 } })], now, quota)!;
    expect(view.text).toBe('$(sync~spin) cook · 0/8 · 30m $(warning)');
    expect(view.tooltip).toContain('**5-hour** 63% used · resets in 2h (');
    expect(view.tooltip).toContain('This run has used about 30% of your 5-hour window');
    expect(view.tooltip).toContain('$(warning) At this pace your 5-hour limit runs out in \\~37m');
  });

  it('keeps a run that just ended, flagged when it went badly, then lets it go', () => {
    const ended = run({ id: 'cut', name: 'nightly', status: 'interrupted', limit: '5-hour limit · resets 2:30am', endedAt: T0 + 10 * MIN, agents: { total: 4, finished: 2, failed: 0, running: 0 } });
    const view = statusView([ended], T0 + 13 * MIN)!;
    expect(view.text).toBe('$(debug-pause) nightly cut off · 10m');
    expect(view.tone).toBe('bad');
    expect(view.tooltip).toContain('Hit the 5-hour limit · resets 2:30am');
    expect(statusView([run({ id: 'ok' })], T0 + 12 * MIN)).toMatchObject({ text: '$(pass) ok finished · 10m', tone: 'good' });
    expect(statusView([ended], T0 + 60 * MIN)).toBeUndefined();
  });
});
