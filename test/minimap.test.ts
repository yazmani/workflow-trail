/**
 * The minimap memoizes its paths, so its key must move when the picture moves: a new revision of the run
 * (a call finishing, a call arriving), and a time scale that advanced a whole minimap unit — while a
 * sub-unit drift stays put, so the 200ms ticks of a live run do not rebuild the paths.
 */
import { describe, expect, it } from 'vitest';
import type { AgentSummary } from '../src/shared/types';
import { minimapKey } from '../src/webview/run/lanes';

const agent = (id: string, calls: { ms?: number; state?: 'open' | 'ok' | 'error' }[] = [{ ms: 100 }]): AgentSummary => ({
  id,
  label: id,
  status: 'done',
  toolCalls: calls.length,
  outTokens: 0,
  failedCalls: calls.filter((c) => c.state === 'error').length,
  tally: {},
  calls: calls.map((c, i) => ({ id: `${id}-${i}`, at: i * 100, kind: 'command', state: c.state ?? 'ok', ms: c.ms, label: `call ${i}` })),
  attempt: 1,
});

describe('minimapKey', () => {
  it('is stable while nothing moves', () => {
    const agents = [agent('a'), agent('b')];
    expect(minimapKey(agents, 3, 0, 60_000)).toBe(minimapKey(agents, 3, 0, 60_000));
  });

  it('moves with the run revision even when the shape is unchanged', () => {
    // A call finishing keeps the count and the failures: only the revision says the picture moved.
    const done = [agent('a', [{ ms: 250, state: 'ok' }])];
    expect(minimapKey(done, 1, 0, 60_000)).not.toBe(minimapKey(done, 2, 0, 60_000));
  });

  it('follows a live scale at one-second resolution', () => {
    const agents = [agent('a')];
    const start = 1_700_000_000_000;
    // Inside the same second the scale has not moved the picture enough to redraw.
    expect(minimapKey(agents, 1, start, 60_400)).toBe(minimapKey(agents, 1, start, 60_000));
    // Past the second the key moves, so the paths are rebuilt in step with the scale.
    expect(minimapKey(agents, 1, start, 60_000)).not.toBe(minimapKey(agents, 1, start, 61_000));
  });

  it('moves when an agent gains a call or a failure', () => {
    const one = [agent('a', [{ ms: 10 }])];
    const two = [agent('a', [{ ms: 10 }, { ms: 10 }])];
    const failed = [agent('a', [{ ms: 10, state: 'error' }])];
    expect(minimapKey(two, 1, 0, 1000)).not.toBe(minimapKey(one, 1, 0, 1000));
    expect(minimapKey(failed, 1, 0, 1000)).not.toBe(minimapKey(one, 1, 0, 1000));
  });
});
