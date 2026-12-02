/**
 * Plan limits: what is left of the claude.ai subscription windows (the rolling 5-hour window, the weekly
 * window and any weekly cap scoped to one model), read from the usage Claude Code itself shows in /usage.
 * Pure, so it is tested without VS Code or the network.
 */

export type QuotaKind = 'session' | 'weekly' | 'scoped';

export interface QuotaWindow {
  /** Stable across polls, so samples of the same window line up. */
  key: string;
  kind: QuotaKind;
  label: string;
  /** 0 to 100, possibly above once the limit is passed. */
  percent: number;
  /** When the window resets, ms since epoch; 0 when unknown. */
  resetsAt: number;
  /** The API marks the window that binds right now. */
  active?: boolean;
}

export interface QuotaCredits {
  used: number;
  limit?: number;
  currency: string;
  percent?: number;
}

export interface QuotaSample {
  at: number;
  percent: number;
  resetsAt: number;
}

export const SESSION_MS = 5 * 3_600_000;
export const WEEK_MS = 7 * 24 * 3_600_000;
export const periodOf = (kind: QuotaKind): number => (kind === 'session' ? SESSION_MS : WEEK_MS);

const num = (v: unknown): number | undefined => {
  const n = typeof v === 'string' ? Number(v) : v;
  return typeof n === 'number' && Number.isFinite(n) ? n : undefined;
};

/** Reset times come as ISO strings or epoch seconds. */
export function resetTime(v: unknown): number {
  if (typeof v === 'number') return v < 1e12 ? v * 1000 : v;
  if (typeof v === 'string' && v) {
    const n = Number(v);
    if (Number.isFinite(n)) return n < 1e12 ? n * 1000 : n;
    const t = Date.parse(v);
    return Number.isFinite(t) ? t : 0;
  }
  return 0;
}

type Json = Record<string, unknown>;
const obj = (v: unknown): Json | undefined => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Json) : undefined);

function fromEntry(entry: Json, index: number): QuotaWindow | undefined {
  const kindText = typeof entry.kind === 'string' ? entry.kind : '';
  const group = typeof entry.group === 'string' ? entry.group : '';
  const kind: QuotaKind | undefined =
    kindText === 'session' || (!kindText && group === 'session') ? 'session'
      : kindText === 'weekly_all' ? 'weekly'
        : kindText === 'weekly_scoped' || group === 'weekly' ? 'scoped'
          : group === 'session' ? 'session' : undefined;
  if (!kind) return undefined;
  const percent = num(entry.percent) ?? num(entry.utilization) ?? num(entry.used_percentage);
  if (percent === undefined) return undefined;
  const scope = obj(entry.scope);
  const scopeName = (obj(scope?.model)?.display_name as string | undefined) || (typeof scope?.surface === 'string' ? scope.surface : undefined);
  const label = kind === 'session' ? '5-hour' : kind === 'weekly' ? 'Weekly' : `Weekly · ${scopeName ?? 'scoped'}`;
  return {
    key: kind === 'scoped' ? `scoped:${scopeName ?? index}` : kind,
    kind,
    label,
    percent,
    resetsAt: resetTime(entry.resets_at),
    active: entry.is_active === true || undefined,
  };
}

function fromLegacy(value: unknown, kind: QuotaKind, label: string, key: string): QuotaWindow | undefined {
  const window = obj(value);
  if (!window) return undefined;
  const percent = num(window.utilization) ?? num(window.used_percentage) ?? num(window.percent);
  if (percent === undefined) return undefined;
  return { key, kind, label, percent, resetsAt: resetTime(window.resets_at) };
}

const RANK: Record<QuotaKind, number> = { session: 0, weekly: 1, scoped: 2 };

/**
 * Every window the usage payload describes, 5-hour first. Newer payloads list windows in `limits`, older
 * ones (and Claude Code's status line input) have one field per window; `limits` wins when it has any.
 */
export function quotaWindows(payload: unknown): QuotaWindow[] {
  const data = obj(payload);
  if (!data) return [];
  const listed = Array.isArray(data.limits)
    ? data.limits.map((e, i) => (obj(e) ? fromEntry(obj(e)!, i) : undefined)).filter((w): w is QuotaWindow => Boolean(w))
    : [];
  const windows = listed.length
    ? listed
    : [
        fromLegacy(data.five_hour, 'session', '5-hour', 'session'),
        fromLegacy(data.seven_day, 'weekly', 'Weekly', 'weekly'),
        fromLegacy(data.seven_day_opus, 'scoped', 'Weekly · Opus', 'scoped:Opus'),
        fromLegacy(data.seven_day_sonnet, 'scoped', 'Weekly · Sonnet', 'scoped:Sonnet'),
      ].filter((w): w is QuotaWindow => Boolean(w));
  return windows.map((w, i) => ({ w, i })).sort((a, b) => RANK[a.w.kind] - RANK[b.w.kind] || a.i - b.i).map(({ w }) => w);
}

/** Extra usage bought on top of the plan, when it is turned on. */
export function quotaCredits(payload: unknown): QuotaCredits | undefined {
  const extra = obj(obj(payload)?.extra_usage);
  if (!extra || extra.is_enabled === false) return undefined;
  const scale = 10 ** (num(extra.decimal_places) ?? 2);
  const used = num(extra.used_credits);
  if (used === undefined) return undefined;
  const limit = num(extra.monthly_limit);
  return {
    used: used / scale,
    limit: limit !== undefined && limit > 0 ? limit / scale : undefined,
    currency: typeof extra.currency === 'string' && extra.currency ? extra.currency : 'USD',
    percent: num(extra.utilization),
  };
}

/** Samples kept per window: enough for a few hours at one per two minutes. */
const MAX_SAMPLES = 240;
const KEEP_MS = 8 * 3_600_000;

/** Adds the latest reading of each window to its history, dropping old samples and those of earlier windows. */
export function recordSamples(history: Record<string, QuotaSample[]>, windows: QuotaWindow[], at: number): Record<string, QuotaSample[]> {
  const next: Record<string, QuotaSample[]> = {};
  for (const w of windows) {
    const kept = (history[w.key] ?? []).filter((s) => at - s.at < KEEP_MS && sameWindow(s.resetsAt, w.resetsAt));
    const last = kept[kept.length - 1];
    if (!last || last.percent !== w.percent || at - last.at > 10 * 60_000) kept.push({ at, percent: w.percent, resetsAt: w.resetsAt });
    next[w.key] = kept.slice(-MAX_SAMPLES);
  }
  return next;
}

/** Reset times wobble by seconds between responses; a different window resets at least an hour apart. */
const sameWindow = (a: number, b: number): boolean => !a || !b || Math.abs(a - b) < 30 * 60_000;

export interface Forecast {
  /** Percent per hour over the recent past. */
  ratePerHour: number;
  /** When the window would reach 100% at that rate, if before it resets. */
  hitsAt?: number;
  /** Where the window would end up when it resets, at that rate, capped at 100. */
  atReset?: number;
}

/**
 * How fast usage climbs: over the last half hour for the 5-hour window, the last three hours for weekly ones.
 * Needs two samples at least ten minutes apart.
 */
const RATE_LOOKBACK_MS: Record<QuotaKind, number> = { session: 30 * 60_000, weekly: 3 * 3_600_000, scoped: 3 * 3_600_000 };
const RATE_MIN_SPAN_MS = 10 * 60_000;
/** A burst of work says little about days ahead: a weekly window is only called out when it would run out within this. */
const WEEKLY_HORIZON_MS = 12 * 3_600_000;

export function forecast(window: QuotaWindow, samples: QuotaSample[], now: number): Forecast | undefined {
  const recent = samples.filter((s) => now - s.at <= RATE_LOOKBACK_MS[window.kind] && sameWindow(s.resetsAt, window.resetsAt));
  const first = recent[0];
  const last = recent[recent.length - 1];
  if (!first || !last || last.at - first.at < RATE_MIN_SPAN_MS) return undefined;
  const ratePerHour = ((last.percent - first.percent) / (last.at - first.at)) * 3_600_000;
  if (ratePerHour <= 0) return { ratePerHour: 0, atReset: window.resetsAt ? window.percent : undefined };
  const left = 100 - window.percent;
  const hitsIn = (left / ratePerHour) * 3_600_000;
  const untilReset = window.resetsAt ? window.resetsAt - now : Infinity;
  const horizon = window.kind === 'session' ? Infinity : WEEKLY_HORIZON_MS;
  return {
    ratePerHour,
    hitsAt: left > 0 && hitsIn < untilReset && hitsIn < horizon ? now + hitsIn : undefined,
    atReset: Number.isFinite(untilReset) && window.kind === 'session' ? Math.min(100, window.percent + (ratePerHour * untilReset) / 3_600_000) : undefined,
  };
}

/** How much of a window a run has used: the climb since the reading closest to its start, in the same window. */
export function usedSince(window: QuotaWindow, samples: QuotaSample[], since: number): number | undefined {
  const before = samples.filter((s) => sameWindow(s.resetsAt, window.resetsAt) && s.at <= since + 2 * 60_000);
  const start = before[before.length - 1];
  if (!start || since - start.at > 15 * 60_000) return undefined;
  return Math.max(0, window.percent - start.percent);
}

export type QuotaProblem = 'signed-out' | 'expired' | 'denied' | 'rate-limited' | 'network' | 'unexpected';

export const PROBLEM_TEXT: Record<QuotaProblem, string> = {
  'signed-out': 'No Claude sign-in found. Sign in to Claude Code with a Pro or Max plan to see your limits.',
  expired: 'Your Claude sign-in has expired. It renews the next time Claude Code runs.',
  denied: 'Anthropic would not share usage for this sign-in.',
  'rate-limited': 'Anthropic asked to slow down; trying again in a few minutes.',
  network: 'Could not reach Anthropic; trying again in a few minutes.',
  unexpected: 'Anthropic answered in a way this version does not understand.',
};

/** A span in at most two units: 40m, 2h 39m, 4d 10h. */
export function spanText(ms: number): string {
  const minutes = Math.max(0, Math.round(ms / 60_000));
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return minutes % 60 ? `${hours}h ${minutes % 60}m` : `${hours}h`;
  const days = Math.floor(hours / 24);
  return hours % 24 ? `${days}d ${hours % 24}h` : `${days}d`;
}

/** A moment as a person reads it: 07:30 today, or Sun 15:00 further off. */
export function clockText(at: number, now: number): string {
  const time = new Date(at).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' });
  return at - now < 20 * 3_600_000 ? time : `${new Date(at).toLocaleDateString(undefined, { weekday: 'short' })} ${time}`;
}

export const resetText = (w: QuotaWindow, now: number): string =>
  w.resetsAt > now ? `resets in ${spanText(w.resetsAt - now)} (${clockText(w.resetsAt, now)})` : 'resetting';

/** The worst window a running workflow is on course to exhaust before it resets, if any. */
export function limitAhead(state: { windows: QuotaWindow[]; history: Record<string, QuotaSample[]> }, now: number): { window: QuotaWindow; hitsAt: number } | undefined {
  let worst: { window: QuotaWindow; hitsAt: number } | undefined;
  for (const window of state.windows) {
    if (window.percent >= 100) return { window, hitsAt: now };
    const f = forecast(window, state.history[window.key] ?? [], now);
    if (f?.hitsAt && (!worst || f.hitsAt < worst.hitsAt)) worst = { window, hitsAt: f.hitsAt };
  }
  return worst;
}

export function aheadText(ahead: { window: QuotaWindow; hitsAt: number }, now: number): string {
  const name = ahead.window.kind === 'session' ? 'your 5-hour limit' : `your ${ahead.window.label.toLowerCase()} limit`;
  if (ahead.hitsAt <= now) return `You have used all of ${name}${ahead.window.resetsAt > now ? `; it resets in ${spanText(ahead.window.resetsAt - now)}` : ''}.`;
  return `At this pace ${name} runs out in ~${spanText(ahead.hitsAt - now)} (${clockText(ahead.hitsAt, now)}), before it resets at ${clockText(ahead.window.resetsAt, now)}.`;
}
