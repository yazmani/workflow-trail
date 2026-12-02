import { describe, expect, it } from 'vitest';
import { aheadText, forecast, limitAhead, quotaCredits, quotaWindows, recordSamples, resetTime, spanText, usedSince, type QuotaSample, type QuotaWindow } from '../src/core/quota';

const NOW = Date.parse('2026-12-02T04:51:00.000Z');
const MIN = 60_000;
const HOUR = 60 * MIN;

describe('reading the usage payload', () => {
  it('reads the limits list, 5-hour first, naming scoped caps by their model', () => {
    const windows = quotaWindows({
      five_hour: { utilization: 99, resets_at: 'ignored when limits has entries' },
      limits: [
        { kind: 'weekly_all', group: 'weekly', percent: 42, resets_at: '2026-12-06T14:00:00Z' },
        { kind: 'weekly_scoped', group: 'weekly', percent: 16, is_active: true, scope: { model: { display_name: 'Opus' } }, resets_at: '2026-12-06T14:00:00Z' },
        { kind: 'session', group: 'session', percent: 63, resets_at: '2026-12-02T07:30:00Z' },
      ],
    });
    expect(windows.map((w) => [w.key, w.label, w.percent, w.active])).toEqual([
      ['session', '5-hour', 63, undefined],
      ['weekly', 'Weekly', 42, undefined],
      ['scoped:Opus', 'Weekly · Opus', 16, true],
    ]);
    expect(windows[0]!.resetsAt).toBe(Date.parse('2026-12-02T07:30:00Z'));
  });
  it('falls back to one field per window, skipping retired ones that come back null', () => {
    const windows = quotaWindows({ five_hour: { utilization: '12.5', resets_at: '2026-12-02T07:30:00Z' }, seven_day: { utilization: 3 }, seven_day_opus: null });
    expect(windows.map((w) => [w.key, w.percent])).toEqual([['session', 12.5], ['weekly', 3]]);
  });
  it('reads Claude Code status line windows, whose resets are epoch seconds', () => {
    expect(quotaWindows({ five_hour: { used_percentage: 20, resets_at: 1_796_000_000 } })[0]!.resetsAt).toBe(1_796_000_000_000);
    expect(resetTime('')).toBe(0);
    expect(quotaWindows(null)).toEqual([]);
    expect(quotaWindows({ limits: [{ kind: 'mystery' }] })).toEqual([]);
  });
  it('reads extra usage in major units, only when it is on', () => {
    expect(quotaCredits({ extra_usage: { is_enabled: true, used_credits: 1240, monthly_limit: 5000, currency: 'EUR', utilization: 24.8 } })).toEqual({ used: 12.4, limit: 50, currency: 'EUR', percent: 24.8 });
    expect(quotaCredits({ extra_usage: { is_enabled: false, used_credits: 10 } })).toBeUndefined();
    expect(quotaCredits({})).toBeUndefined();
  });
});

const session = (percent: number, resetsAt = NOW + 2 * HOUR + 39 * MIN): QuotaWindow => ({ key: 'session', kind: 'session', label: '5-hour', percent, resetsAt });
const climb = (points: [number, number][], resetsAt = NOW + 2 * HOUR + 39 * MIN): QuotaSample[] => points.map(([ago, percent]) => ({ at: NOW - ago * MIN, percent, resetsAt }));

describe('history and pace', () => {
  it('keeps a reading per change, drops old ones and those of an earlier window', () => {
    let history = recordSamples({}, [session(10)], NOW - 20 * MIN);
    history = recordSamples(history, [session(10)], NOW - 18 * MIN);
    history = recordSamples(history, [session(14)], NOW - 10 * MIN);
    expect(history.session!.map((s) => s.percent)).toEqual([10, 14]);
    const nextWindow = recordSamples(history, [session(2, NOW + 5 * HOUR)], NOW);
    expect(nextWindow.session!.map((s) => s.percent)).toEqual([2]);
  });
  it('forecasts when a window runs out before it resets', () => {
    // 20 points in 20 minutes is 60 an hour: the last 37 run out in 37 minutes, well before the reset.
    const f = forecast(session(63), climb([[20, 43], [10, 53], [0, 63]]), NOW)!;
    expect(Math.round(f.ratePerHour)).toBe(60);
    expect(Math.round((f.hitsAt! - NOW) / MIN)).toBe(37);
    expect(f.atReset).toBe(100);
  });
  it('forecasts where a slow window ends instead, and needs ten minutes of readings', () => {
    const f = forecast(session(40), climb([[30, 37], [0, 40]]), NOW)!;
    expect(f.hitsAt).toBeUndefined();
    expect(Math.round(f.atReset!)).toBe(56);
    expect(forecast(session(40), climb([[5, 39], [0, 40]]), NOW)).toBeUndefined();
  });
  it('measures how much a run used since it started', () => {
    expect(usedSince(session(63), climb([[40, 41], [25, 50], [0, 63]]), NOW - 26 * MIN)).toBe(13);
    expect(usedSince(session(63), climb([[0, 63]]), NOW - 60 * MIN)).toBeUndefined();
  });
  it('warns about the window a run is heading into', () => {
    const state = { windows: [session(63)], history: { session: climb([[20, 43], [0, 63]]) } };
    const ahead = limitAhead(state, NOW)!;
    expect(ahead.window.key).toBe('session');
    expect(aheadText(ahead, NOW)).toMatch(/^At this pace your 5-hour limit runs out in ~37m \(.+\), before it resets at .+\.$/);
    expect(limitAhead({ windows: [session(100)], history: {} }, NOW)?.hitsAt).toBe(NOW);
    expect(limitAhead({ windows: [session(30)], history: {} }, NOW)).toBeUndefined();
  });
  it('writes spans in two units at most', () => {
    expect([spanText(40 * MIN), spanText(159 * MIN), spanText((4 * 24 + 10) * HOUR)]).toEqual(['40m', '2h 39m', '4d 10h']);
  });
});
