import { isAbsolutePath, joinPath, shortenPaths } from '../../shared/paths';
export function duration(ms: number): string {
  const seconds = Math.max(0, Math.round(ms / 1000));
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return seconds % 60 && minutes < 10 ? `${minutes}m ${seconds % 60}s` : `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  return minutes % 60 ? `${hours}h ${minutes % 60}m` : `${hours}h`;
}

/** For single calls, where the difference between 0.3s and 4.2s matters. */
export function preciseDuration(ms: number): string {
  return ms < 9950 ? `${(Math.max(0, ms) / 1000).toFixed(1)}s` : duration(ms);
}

export function tokens(n: number): string {
  if (n < 1000) return String(n);
  if (n < 1_000_000) return `${(n / 1000).toFixed(n < 10_000 ? 1 : 0)}k`;
  return `${(n / 1_000_000).toFixed(1)}M`;
}

/** A rough dollar figure: $0.42, $3.1, $123. */
export function money(n: number): string {
  if (n >= 100) return `$${Math.round(n).toLocaleString('en-US')}`;
  if (n >= 10) return `$${n.toFixed(1)}`;
  return `$${n.toFixed(2)}`;
}

export const clock = (at: number): string =>
  new Date(at).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' });

export const clockSeconds = (at: number): string =>
  new Date(at).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' });

export const humanKey = (key: string): string => {
  const spaced = key.replace(/[_-]+/g, ' ').replace(/([a-z])([A-Z])/g, '$1 $2').trim().toLowerCase();
  return spaced.charAt(0).toUpperCase() + spaced.slice(1);
};

export interface DiffLine {
  op: ' ' | '-' | '+';
  text: string;
}

const MAX_LCS_CELLS = 4_000_000;

export function diffLines(before: string, after: string): DiffLine[] {
  const a = before.split('\n');
  const b = after.split('\n');
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start++;
  let endA = a.length;
  let endB = b.length;
  while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) {
    endA--;
    endB--;
  }
  const out: DiffLine[] = a.slice(0, start).map((text) => ({ op: ' ', text }));
  const midA = a.slice(start, endA);
  const midB = b.slice(start, endB);
  if (midA.length * midB.length > MAX_LCS_CELLS) {
    out.push(...midA.map((text): DiffLine => ({ op: '-', text })), ...midB.map((text): DiffLine => ({ op: '+', text })));
  } else {
    const w = midB.length + 1;
    const table = new Uint32Array((midA.length + 1) * w);
    for (let i = midA.length - 1; i >= 0; i--) {
      for (let j = midB.length - 1; j >= 0; j--) {
        table[i * w + j] = midA[i] === midB[j]
          ? table[(i + 1) * w + j + 1]! + 1
          : Math.max(table[(i + 1) * w + j]!, table[i * w + j + 1]!);
      }
    }
    let i = 0;
    let j = 0;
    while (i < midA.length || j < midB.length) {
      if (i < midA.length && j < midB.length && midA[i] === midB[j]) {
        out.push({ op: ' ', text: midA[i]! });
        i++;
        j++;
      } else if (i < midA.length && (j === midB.length || table[(i + 1) * w + j]! >= table[i * w + j + 1]!)) {
        out.push({ op: '-', text: midA[i++]! });
      } else {
        out.push({ op: '+', text: midB[j++]! });
      }
    }
  }
  out.push(...a.slice(endA).map((text): DiffLine => ({ op: ' ', text })));
  return out;
}

export interface TimeBreak {
  at: number;
  idleMs: number;
}

export interface TimeScale {
  place: (t: number) => number;
  breaks: TimeBreak[];
  /** The idle stretches drawn short, as clock times. */
  gaps: [number, number][];
}

const BREAK_WIDTH = 0.015;

/** Maps clock time to 0..1 across the run, shrinking long stretches when no agent was active. */
export function timeScale(intervals: [number, number][], start: number, end: number): TimeScale {
  const span = Math.max(1, end - start);
  const threshold = Math.max(5 * 60_000, span * 0.08);
  const sorted = [...intervals].sort((x, y) => x[0] - y[0]);
  const gaps: [number, number][] = [];
  let reach = start;
  for (const [from, to] of sorted) {
    if (from - reach > threshold) gaps.push([reach, from]);
    reach = Math.max(reach, to);
  }
  if (gaps.length === 0) return { place: (t) => clamp01((t - start) / span), breaks: [], gaps };
  const hidden = gaps.reduce((sum, [from, to]) => sum + (to - from), 0);
  const shownSpan = Math.max(1, span - hidden);
  const ink = 1 - BREAK_WIDTH * gaps.length;
  const place = (t: number): number => {
    let shown = t - start;
    let slots = 0;
    for (const [from, to] of gaps) {
      if (t <= from) break;
      shown -= Math.min(t, to) - from;
      slots += t >= to ? 1 : (t - from) / (to - from);
    }
    return clamp01((shown / shownSpan) * ink + slots * BREAK_WIDTH);
  };
  return { place, breaks: gaps.map(([from, to]) => ({ at: place(from) + BREAK_WIDTH / 2, idleMs: to - from })), gaps };
}

const clamp01 = (n: number): number => Math.min(1, Math.max(0, n));

/** The stretch of the run on screen: all of it, or `windowMs` ending at `anchor`, or at the end when following. */
export function viewWindow(start: number, end: number, windowMs: number | null, anchor: number | null): { from: number; to: number } {
  if (windowMs === null || windowMs >= end - start) return { from: start, to: end };
  const to = Math.min(end, Math.max(start + windowMs, anchor ?? end));
  return { from: to - windowMs, to };
}

/** The clock time a position on a time scale stands for. */
export function invertScale(place: (t: number) => number, start: number, end: number, fraction: number): number {
  let low = start;
  let high = end;
  for (let i = 0; i < 40; i++) {
    const mid = (low + high) / 2;
    if (place(mid) < fraction) low = mid;
    else high = mid;
  }
  return (low + high) / 2;
}

const AXIS_STEPS = [5, 10, 15, 30, 60, 120, 300, 600, 900, 1800, 3600, 7200, 21_600, 43_200, 86_400].map((s) => s * 1000);

/**
 * Round clock times across a stretch, spaced so their labels never collide. Stretches drawn short (`folded`)
 * take almost no width, so the spacing goes by the time that is actually drawn and no tick lands inside one.
 */
export function axisTicks(from: number, to: number, widthPx: number, minGapPx = 68, folded: [number, number][] = []): number[] {
  const inView = folded.map(([a, b]): [number, number] => [Math.max(a, from), Math.min(b, to)]).filter(([a, b]) => b > a);
  const hidden = inView.reduce((sum, [a, b]) => sum + (b - a), 0);
  const span = Math.max(1, to - from - hidden);
  const wanted = (span / Math.max(1, widthPx)) * minGapPx;
  const step = AXIS_STEPS.find((s) => s >= wanted) ?? AXIS_STEPS[AXIS_STEPS.length - 1]!;
  const ticks: number[] = [];
  for (let t = Math.ceil(from / step) * step; t <= to; t += step) {
    if (!inView.some(([a, b]) => t > a && t < b)) ticks.push(t);
  }
  return ticks;
}

/** Long absolute paths cut to their last folder or file, so the words around them stay readable. */
export function shortPaths(text: string): string {
  return shortenPaths(text);
}

export type OutputPart = string | { text: string; path: string; line?: number };

const FILE_PATH = /(?<![\w:/.@-])((?:\.{1,2}\/|\/)?[\w@+-][\w@.+-]*(?:\/[\w@.+-]+)*\/[\w@+-][\w@+.-]*\.[A-Za-z]\w{0,7}|[A-Za-z]:\\(?:[\w@.+-]+\\)*[\w@+-][\w@+.-]*\.[A-Za-z]\w{0,7})(?::(\d+)(?::\d+)?)?(?![\w/\\])/g;
const MAX_LINKED_OUTPUT = 100_000;

/** Splits tool output around anything shaped like a file path, resolved against the agent's folder. */
export function linkPaths(text: string, cwd?: string): OutputPart[] {
  if (text.length > MAX_LINKED_OUTPUT) return [text];
  const parts: OutputPart[] = [];
  let last = 0;
  for (const match of text.matchAll(FILE_PATH)) {
    const raw = match[1]!;
    if (!isAbsolutePath(raw) && !cwd) continue;
    const at = match.index;
    if (at > last) parts.push(text.slice(last, at));
    parts.push({
      text: match[0],
      path: joinPath(cwd, raw),
      line: match[2] ? Number(match[2]) : undefined,
    });
    last = at + match[0].length;
  }
  if (last < text.length) parts.push(text.slice(last));
  return parts;
}

export interface MessageCluster<T> {
  /** What every message in the cluster opens with, or empty when it stands alone. */
  shared: string;
  items: { rest: string; item: T }[];
}

const SHARED_MIN = 32;

/**
 * Messages that open with the same long sentence (differing only in numbers) are shown under it once,
 * each with just the part that differs, so the difference is what stays on screen.
 */
export function clusterMessages<T>(list: T[], text: (item: T) => string): MessageCluster<T>[] {
  const shown = list.map((item) => ({ item, full: shortPaths(text(item)) }));
  const mask = (s: string): string => s.replace(/\d/g, '#');
  const clusters: { key: string; members: typeof shown }[] = [];
  for (const entry of shown) {
    const key = mask(entry.full).slice(0, SHARED_MIN);
    const found = entry.full.length > SHARED_MIN ? clusters.find((c) => c.key === key) : undefined;
    if (found) found.members.push(entry);
    else clusters.push({ key, members: [entry] });
  }
  return clusters.map(({ members }) => {
    if (members.length < 2) return { shared: '', items: members.map((m) => ({ rest: m.full, item: m.item })) };
    const masked = members.map((m) => mask(m.full));
    let length = 0;
    while (masked.every((m) => m[length] !== undefined && m[length] === masked[0]![length])) length++;
    // End the shared part on a word, so neither half starts mid-word.
    const cut = masked[0]!.slice(0, length).search(/[\s,;:—-]+\S*$/);
    const at = cut > SHARED_MIN / 2 ? cut : length;
    return {
      shared: members[0]!.full.slice(0, at).replace(/[\s,;:—-]+$/, ''),
      items: members.map((m) => ({ rest: m.full.slice(at).replace(/^[\s,;:—-]+/, ''), item: m.item })),
    };
  });
}
