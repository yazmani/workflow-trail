/** The visible slice of a lane's calls must match a plain scan, however long and sparse the lane is. */
import { describe, expect, it } from 'vitest';
import type { CallMark } from '../src/shared/types';
import { visibleRange } from '../src/webview/run/lanes';

const mark = (id: number, at: number, ms?: number, state: CallMark['state'] = 'ok'): CallMark => ({
  id: `c${id}`,
  at,
  kind: 'command',
  state,
  ms,
  label: `call ${id}`,
});

const endOf = (call: CallMark): number => (call.state === 'open' ? Infinity : call.at + (call.ms ?? 0));

const visible = (calls: CallMark[], from: number, to: number): CallMark[] => {
  const [start, stop] = visibleRange(calls, from, to);
  return calls.slice(start, stop);
};

describe('visibleRange', () => {
  it('is empty when there are no calls', () => {
    expect(visibleRange([], 0, 100)).toEqual([0, 0]);
  });

  it('drops calls entirely before or after the window', () => {
    const calls = Array.from({ length: 10 }, (_, i) => mark(i, i * 10, 10));
    expect(visible(calls, 25, 55).map((c) => c.at)).toEqual([20, 30, 40, 50]);
    expect(visible(calls, 200, 300)).toEqual([]);
    expect(visible(calls, -100, 5)).toHaveLength(1);
  });

  it('keeps a long call that started before the window and still runs into it', () => {
    const calls = [mark(0, 0, 500), mark(1, 600, 10)];
    expect(visible(calls, 100, 200).map((c) => c.id)).toEqual(['c0']);
  });

  it('keeps an open call that started before the window: it is still running', () => {
    const calls = [mark(0, 0, undefined, 'open'), mark(1, 500, 10)];
    expect(visible(calls, 100, 200).map((c) => c.id)).toEqual(['c0']);
  });

  it('agrees with a plain scan over random lanes', () => {
    let seed = 42;
    const random = (n: number): number => {
      seed = (seed * 1_103_515_245 + 12_345) % 2 ** 31;
      return seed % n;
    };
    for (let trial = 0; trial < 200; trial++) {
      const calls: CallMark[] = [];
      let at = 0;
      const count = random(60);
      for (let i = 0; i < count; i++) {
        at += random(50);
        calls.push(mark(i, at, random(80)));
      }
      // As in a real transcript, only the last call can still be open.
      if (calls.length && random(4) === 0) calls[calls.length - 1] = mark(count - 1, calls[count - 1]!.at, undefined, 'open');
      const from = random(2_000) - 500;
      const to = from + random(500);
      const slow = calls.filter((c) => endOf(c) >= from && c.at <= to);
      // The slice is allowed to hold extra calls the lane filters out at render time, but never one too few.
      const slice = visible(calls, from, to);
      expect(slice.filter((c) => endOf(c) >= from && c.at <= to)).toEqual(slow);
      expect(slice.length).toBeGreaterThanOrEqual(slow.length);
    }
  });
});