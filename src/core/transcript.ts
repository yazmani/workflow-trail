import { promises as fs } from 'node:fs';
import type { AgentTrace, CallMark, StepDetail, StepImage, StepItem, Tally, TraceItem } from '../shared/types';
import { type Usage, messageCost } from './cost';
import { describeTool } from './tools';

const CHUNK_BYTES = 1 << 20;
const MAX_TEXT = 20_000;
const MAX_OUTPUT = 200_000;
const MAX_IMAGE_BYTES = 8 << 20;
const MAX_MARKS = 400;
const MAX_MARK_LABEL = 48;
const SAFE_IMAGES = new Set(['image/png', 'image/jpeg', 'image/gif', 'image/webp']);

interface Span {
  offset: number;
  length: number;
}

interface StepRecord extends StepItem {
  call: Span;
  result?: Span;
}

type Block = Record<string, unknown>;
const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const blocks = (message: unknown): Block[] => {
  const content = isObject(message) ? message.content : undefined;
  return Array.isArray(content) ? content.filter(isObject) : [];
};
const parseTime = (v: unknown): number => {
  const n = typeof v === 'string' ? Date.parse(v) : NaN;
  return Number.isNaN(n) ? 0 : n;
};
const capped = (s: string, max = MAX_TEXT): string => (s.length > max ? `${s.slice(0, max)}\n\n…cut off here` : s);

/** Removes the harness framing around a computed task, leaving the words the script wrote. */
export function unframePrompt(text: string): string {
  const marker = 'The computed task text follows:\n';
  const at = text.startsWith('[Workflow harness') ? text.indexOf(marker) : -1;
  if (at < 0) return text;
  return text
    .slice(at + marker.length)
    .split('\n')
    .map((line) => (line.startsWith('  ') ? line.slice(2) : line))
    .join('\n');
}

/** Counts changed lines by trimming what both sides share at the start and end. */
export function editCounts(before: string, after: string): { added: number; removed: number } {
  const a = before.split('\n');
  const b = after.split('\n');
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start++;
  let tail = 0;
  while (tail < a.length - start && tail < b.length - start && a[a.length - 1 - tail] === b[b.length - 1 - tail]) tail++;
  return { added: b.length - start - tail, removed: a.length - start - tail };
}

/** The line that says what went wrong, skipping the bare "Exit code N" a failed command opens with. */
export function errorSummary(text: string): { error?: string; exit?: number } {
  const lines = text.split('\n').map((l) => l.trim()).filter(Boolean);
  const code = /^Exit code (\d+)$/.exec(lines[0] ?? '');
  const line = (code ? lines[1] ?? lines[0] : lines[0]) ?? '';
  return { error: line.slice(0, 240) || undefined, exit: code ? Number(code[1]) : undefined };
}

function resultText(content: unknown): { text: string; images: StepImage[]; truncated: boolean } {
  const images: StepImage[] = [];
  let text = '';
  let imageBytes = 0;
  let truncated = false;
  if (typeof content === 'string') text = content;
  else if (Array.isArray(content)) {
    for (const part of content.filter(isObject)) {
      if (part.type === 'text' && typeof part.text === 'string') text += (text ? '\n' : '') + part.text;
      else if (part.type === 'tool_reference' && typeof part.tool_name === 'string') text += (text ? '\n' : '') + `Loaded ${part.tool_name}`;
      else if (part.type === 'image' && isObject(part.source)) {
        const { media_type: mime, data } = part.source;
        if (typeof mime === 'string' && typeof data === 'string' && SAFE_IMAGES.has(mime)) {
          if (imageBytes + data.length <= MAX_IMAGE_BYTES) {
            images.push({ mime, data });
            imageBytes += data.length;
          } else truncated = true;
        }
      }
    }
  }
  if (text.length > MAX_OUTPUT) {
    text = text.slice(0, MAX_OUTPUT);
    truncated = true;
  }
  return { text, images, truncated };
}

const SKIP_PREFIX = Buffer.from('{"type":"api-request');
const ATTACHMENT = Buffer.from('"attachment":{');

interface MessageUsage {
  usage: Usage;
  model?: string;
}

/** Follows one append-only transcript and folds it into a trace without keeping raw lines. */
export class TranscriptFollower {
  private offset = 0;
  private inode = 0;
  private items: (StepRecord | TraceItem)[] = [];
  private steps = new Map<string, StepRecord>();
  /** Per assistant message id, so a message split across lines is counted once. */
  private usageByMessage = new Map<string, MessageUsage>();
  private lastModel: string | undefined;
  /** The last thing the agent wrote. */
  lastText?: string;
  prompt?: string;
  cwd?: string;
  version = 0;
  thinkingMs = 0;
  contextTokens = 0;
  firstAt = 0;
  lastAt = 0;

  /** The latest pull, which the next one waits for. */
  private pulling: Promise<boolean> | undefined;

  constructor(readonly file: string) {}

  /**
   * Reads what was appended since the last pull. Returns whether anything new was folded in.
   * Pulls wait their turn: two at once would both read from the same offset and fold the same lines twice.
   */
  pull(): Promise<boolean> {
    const next = (): Promise<boolean> => this.readAppended();
    this.pulling = this.pulling ? this.pulling.then(next, next) : next();
    return this.pulling;
  }

  private async readAppended(): Promise<boolean> {
    let handle: fs.FileHandle;
    try {
      handle = await fs.open(this.file, 'r');
    } catch {
      return false;
    }
    try {
      const stat = await handle.stat();
      if (stat.size < this.offset || (this.inode && stat.ino !== this.inode)) this.reset();
      this.inode = stat.ino;
      if (stat.size === this.offset) return false;
      const before = this.version;
      let carry: Buffer = Buffer.alloc(0);
      let position = this.offset;
      while (position < stat.size) {
        const size = Math.min(CHUNK_BYTES, stat.size - position);
        const buffer = Buffer.allocUnsafe(size);
        const { bytesRead } = await handle.read(buffer, 0, size, position);
        if (bytesRead === 0) break;
        position += bytesRead;
        const data = carry.length ? Buffer.concat([carry, buffer.subarray(0, bytesRead)]) : buffer.subarray(0, bytesRead);
        const dataStart = position - data.length;
        let start = 0;
        for (;;) {
          const newline = data.indexOf(10, start);
          if (newline < 0) break;
          this.foldLine(data.subarray(start, newline), dataStart + start);
          start = newline + 1;
          this.offset = dataStart + start;
        }
        carry = data.subarray(start);
      }
      return this.version !== before;
    } finally {
      await handle.close();
    }
  }

  private reset(): void {
    this.offset = 0;
    this.items = [];
    this.steps.clear();
    this.usageByMessage.clear();
    this.lastModel = undefined;
    this.lastText = undefined;
    this.prompt = undefined;
    this.thinkingMs = 0;
    this.contextTokens = 0;
    this.firstAt = 0;
    this.lastAt = 0;
    this.version++;
  }

  private foldLine(line: Buffer, offset: number): void {
    if (line.subarray(0, SKIP_PREFIX.length).equals(SKIP_PREFIX)) return;
    if (line.subarray(0, 240).includes(ATTACHMENT)) return;
    let event: unknown;
    try {
      event = JSON.parse(line.toString('utf8'));
    } catch {
      return;
    }
    if (!isObject(event)) return;
    const at = parseTime(event.timestamp);
    if (typeof event.cwd === 'string' && !this.cwd) this.cwd = event.cwd;
    if (event.type === 'user') this.foldUser(event, at, { offset, length: line.length });
    else if (event.type === 'assistant') this.foldAssistant(event, at, { offset, length: line.length });
    else return;
    if (at) {
      if (!this.firstAt) this.firstAt = at;
      this.lastAt = Math.max(this.lastAt, at);
    }
    this.version++;
  }

  private foldUser(event: Record<string, unknown>, at: number, span: Span): void {
    const message = event.message;
    const content = isObject(message) ? message.content : undefined;
    if (this.prompt === undefined) {
      const text = typeof content === 'string'
        ? content
        : blocks(message).filter((b) => b.type === 'text').map((b) => String(b.text ?? '')).join('\n');
      if (text) this.prompt = capped(unframePrompt(text));
    }
    for (const block of blocks(message)) {
      if (block.type !== 'tool_result' || typeof block.tool_use_id !== 'string') continue;
      const step = this.steps.get(block.tool_use_id);
      if (!step) continue;
      step.result = span;
      step.state = block.is_error ? 'error' : 'ok';
      if (at && step.at) step.ms = Math.max(0, at - step.at);
      if (block.is_error) Object.assign(step, errorSummary(resultText(block.content).text));
    }
  }

  private foldAssistant(event: Record<string, unknown>, at: number, span: Span): void {
    const message = event.message;
    if (typeof event.thinkingDurationMs === 'number') this.thinkingMs += event.thinkingDurationMs;
    if (isObject(message) && isObject(message.usage)) {
      const u = message.usage as Record<string, number | undefined>;
      const model = typeof message.model === 'string' ? message.model : undefined;
      // Harness-side notices ("Your computer went to sleep mid-response") are not API calls: their zero
      // usage would mark every estimate partial and their model would poison the fallback. The text still
      // folds into the trace; only the accounting is skipped.
      if (model !== '<synthetic>') {
        if (model) this.lastModel = model;
        // Transcripts split cache writes by duration; without the split, the flat count is a 5-minute write.
        const byTtl = isObject(u.cache_creation) ? (u.cache_creation as Record<string, number | undefined>) : undefined;
        const written5m = byTtl ? (byTtl.ephemeral_5m_input_tokens ?? 0) : (u.cache_creation_input_tokens ?? 0);
        const written1h = byTtl ? (byTtl.ephemeral_1h_input_tokens ?? 0) : 0;
        if (typeof message.id === 'string') {
          this.usageByMessage.set(message.id, {
            usage: {
              input: u.input_tokens ?? 0,
              cacheCreation5m: written5m,
              cacheCreation1h: written1h,
              cacheRead: u.cache_read_input_tokens ?? 0,
              output: u.output_tokens ?? 0,
            },
            model,
          });
        }
        this.contextTokens = (u.input_tokens ?? 0) + written5m + written1h + (u.cache_read_input_tokens ?? 0) + (u.output_tokens ?? 0);
      }
    }
    for (const block of blocks(message)) {
      if (block.type === 'text' && typeof block.text === 'string' && block.text.trim()) {
        this.lastText = block.text;
        this.items.push({ t: 'text', id: `t${this.items.length}`, at, text: capped(block.text) });
      } else if (block.type === 'tool_use' && typeof block.id === 'string' && typeof block.name === 'string') {
        const input = isObject(block.input) ? block.input : {};
        const step: StepRecord = {
          t: 'step',
          id: block.id,
          at,
          name: block.name,
          state: 'open',
          call: span,
          ...describeTool(block.name, input, this.cwd),
        };
        if (block.name === 'Edit' && typeof input.old_string === 'string' && typeof input.new_string === 'string') {
          Object.assign(step, editCounts(input.old_string, input.new_string));
        }
        this.steps.set(block.id, step);
        this.items.push(step);
      }
    }
  }

  get outTokens(): number {
    let total = 0;
    for (const { usage } of this.usageByMessage.values()) total += usage.output;
    return total;
  }

  /** What the read messages would cost at API prices, or undefined when no message names a priced model. */
  get costUsd(): number | undefined {
    let total: number | undefined;
    for (const { usage, model } of this.usageByMessage.values()) {
      const cost = messageCost(model ?? this.lastModel, usage);
      if (cost !== undefined) total = (total ?? 0) + cost;
    }
    return total;
  }

  /** True when some message's usage could not be priced, so costUsd covers less than the whole transcript. */
  get costPartial(): boolean {
    for (const { usage, model } of this.usageByMessage.values()) {
      if (messageCost(model ?? this.lastModel, usage) === undefined) return true;
    }
    return false;
  }

  get allSteps(): StepRecord[] {
    return [...this.steps.values()];
  }

  get lastStep(): StepRecord | undefined {
    let last: StepRecord | undefined;
    for (const s of this.steps.values()) last = s;
    return last;
  }

  /** The step still waiting for its result, newest first; parallel calls show the latest. */
  get openStep(): StepRecord | undefined {
    let open: StepRecord | undefined;
    for (const s of this.steps.values()) if (s.state === 'open') open = s;
    return open;
  }

  tally(): Tally {
    const tally: Tally = {};
    for (const s of this.steps.values()) tally[s.kind] = (tally[s.kind] ?? 0) + 1;
    return tally;
  }

  get failedCalls(): number {
    let failed = 0;
    for (const s of this.steps.values()) if (s.state === 'error') failed++;
    return failed;
  }

  /** The lane's calls. Very long agents are thinned by time, always keeping open, failed and long calls. */
  marks(): CallMark[] {
    const steps = this.allSteps.filter((s) => s.at);
    const toMark = (s: StepRecord): CallMark => ({
      id: s.id,
      at: s.at,
      kind: s.kind,
      state: s.state,
      ms: s.ms,
      label: s.title.length > MAX_MARK_LABEL ? `${s.title.slice(0, MAX_MARK_LABEL - 1)}…` : s.title,
    });
    if (steps.length <= MAX_MARKS) return steps.map(toMark);
    const first = steps[0]!.at;
    const width = Math.max(1, steps[steps.length - 1]!.at - first) / MAX_MARKS;
    const weight = (s: StepRecord): number => (s.state === 'open' ? Infinity : s.state === 'error' ? 1e12 : s.ms ?? 0);
    const buckets = new Map<number, StepRecord>();
    for (const s of steps) {
      const key = Math.min(MAX_MARKS - 1, Math.floor((s.at - first) / width));
      const held = buckets.get(key);
      if (!held || weight(s) > weight(held)) buckets.set(key, s);
    }
    return [...buckets.values()].map(toMark);
  }

  trace(runId: string, agentId: string, result: unknown): AgentTrace {
    const items = this.items.map((item): TraceItem => {
      if (item.t !== 'step') return item;
      const { call: _call, result: _result, ...step } = item as StepRecord;
      return step;
    });
    return {
      runId,
      agentId,
      prompt: this.prompt,
      cwd: this.cwd,
      items,
      result,
      // The result comes from the journal, after the transcript's last line, so its arrival counts as a change too.
      version: this.version + (result === undefined ? 0 : 1),
      thinkingMs: this.thinkingMs,
      contextTokens: this.contextTokens,
    };
  }

  /** Re-reads one step's full input and output from disk, so memory holds only the summaries. */
  async detail(stepId: string): Promise<StepDetail> {
    const step = this.steps.get(stepId);
    const empty: StepDetail = { name: step?.name ?? '', input: {}, images: [], isError: false, truncated: false, missing: true };
    if (!step) return empty;
    let handle: fs.FileHandle | undefined;
    try {
      handle = await fs.open(this.file, 'r');
      const readEvent = async (span: Span): Promise<Record<string, unknown>> => {
        const buffer = Buffer.allocUnsafe(span.length);
        await handle!.read(buffer, 0, span.length, span.offset);
        return JSON.parse(buffer.toString('utf8')) as Record<string, unknown>;
      };
      const call = blocks((await readEvent(step.call)).message).find((b) => b.id === stepId);
      const detail: StepDetail = {
        name: step.name,
        input: isObject(call?.input) ? call.input : {},
        images: [],
        isError: step.state === 'error',
        truncated: false,
      };
      if (step.result) {
        const result = blocks((await readEvent(step.result)).message).find((b) => b.tool_use_id === stepId);
        const output = resultText(result?.content);
        detail.output = output.text;
        detail.images = output.images;
        detail.truncated = output.truncated;
      }
      return detail;
    } catch {
      return empty;
    } finally {
      await handle?.close();
    }
  }
}
