/** Reads a session's transcript for what it says about its subagents: the message that started them, and how each ended. */
import { promises as fs } from 'node:fs';
import { firstLineOf } from './outcome';

const CHUNK_BYTES = 4 << 20;
const MAX_MESSAGE = 300;
const PROMPT_ID = Buffer.from('"promptId":"');
const NOTICE = Buffer.from('<task-notification>');
/** Copies of whole requests: by far the largest lines, and nothing in them is news. */
const SKIP_PREFIX = Buffer.from('{"type":"api-request');

/** What the session was told when an agent ended. */
export interface Notice {
  status: string;
  at: number;
  text?: string;
}

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const originOf = (event: Record<string, unknown>): unknown => (isObject(event.origin) ? event.origin.kind : undefined);

function textOf(event: Record<string, unknown>): string {
  const content = isObject(event.message) ? event.message.content : undefined;
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content.filter(isObject).map((b) => (b.type === 'text' && typeof b.text === 'string' ? b.text : '')).join(' ');
}

/** The words someone typed, without the context the editor and the harness put around them. */
export function launchMessage(event: Record<string, unknown>): string | undefined {
  const origin = originOf(event);
  if (origin === 'task-notification') return 'Started after a background task reported back.';
  if (origin === 'peer') return 'Started by a message from another session.';
  const text = textOf(event)
    .replace(/<(system-reminder|ide_\w+|local-command-[\w-]+|command-message)>[\s\S]*?<\/\1>/g, ' ')
    .replace(/<\/?command-(?:name|args)>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return text.length > MAX_MESSAGE ? `${text.slice(0, MAX_MESSAGE - 1)}…` : text || undefined;
}

/**
 * Follows one session transcript. It can be hundreds of megabytes, so it is searched as bytes, once, and
 * then only as it grows; the few lines that matter are the only ones parsed.
 */
export class SessionScan {
  /** By prompt id: the message that started that stretch of work. */
  readonly messages = new Map<string, string | undefined>();
  /** By agent id: the latest word on how it ended. */
  readonly notices = new Map<string, Notice>();
  /** The last message someone typed, which later work that no message started still belongs to. */
  private typed: string | undefined;
  private offset = 0;
  private inode = 0;
  private reading: Promise<void> | undefined;

  constructor(private readonly file: string) {}

  /** Reads what was added since the last look. Reads wait their turn, so none starts from the same offset. */
  read(): Promise<void> {
    const next = (): Promise<void> => this.readAppended();
    this.reading = this.reading ? this.reading.then(next, next) : next();
    return this.reading;
  }

  private async readAppended(): Promise<void> {
    let handle: fs.FileHandle;
    try {
      handle = await fs.open(this.file, 'r');
    } catch {
      return;
    }
    try {
      const { size, ino } = await handle.stat();
      if (size < this.offset || (this.inode && ino !== this.inode)) {
        this.offset = 0;
        this.messages.clear();
        this.typed = undefined;
        this.notices.clear();
      }
      this.inode = ino;
      let position = this.offset;
      let carry: Buffer = Buffer.alloc(0);
      while (position < size) {
        const chunk = Buffer.allocUnsafe(Math.min(CHUNK_BYTES, size - position));
        const { bytesRead } = await handle.read(chunk, 0, chunk.length, position);
        if (!bytesRead) break;
        position += bytesRead;
        const read = chunk.subarray(0, bytesRead);
        const end = read.lastIndexOf(10) + 1;
        if (!end) {
          carry = Buffer.concat([carry, read]);
          continue;
        }
        this.fold(Buffer.concat([carry, read.subarray(0, end)]));
        carry = Buffer.from(read.subarray(end));
        // Only up to the last whole line, so a half-written line is read again in full.
        this.offset = position - carry.length;
      }
    } catch {
      // Unreadable for now; the next look starts where this one stopped.
    } finally {
      await handle.close();
    }
  }

  private fold(data: Buffer): void {
    for (let at = data.indexOf(PROMPT_ID); at >= 0; at = data.indexOf(PROMPT_ID, at + PROMPT_ID.length)) {
      const from = at + PROMPT_ID.length;
      const id = data.toString('latin1', from, data.indexOf(34, from));
      // Every line of a stretch of work repeats its prompt id; the first one is the message itself.
      if (this.messages.has(id)) continue;
      const event = this.eventAt(data, at);
      if (event?.type !== 'user' || event.promptId !== id) continue;
      const message = launchMessage(event);
      const origin = originOf(event);
      if (origin === undefined || origin === 'human') this.typed = event.isMeta || event.isCompactSummary ? this.typed : message ?? this.typed;
      // A background task reporting back carries on with what was asked before it.
      this.messages.set(id, origin === 'task-notification' ? this.typed ?? message : message);
    }
    for (let at = data.indexOf(NOTICE); at >= 0; at = data.indexOf(NOTICE, at + NOTICE.length)) {
      const event = this.eventAt(data, at);
      // Only the session's own notices count, not a transcript or a log that quotes one.
      const text = event?.type === 'queue-operation' && typeof event.content === 'string' ? event.content
        : event && originOf(event) === 'task-notification' ? textOf(event) : '';
      if (text.trimStart().startsWith('<task-notification>')) this.note(text, Date.parse(String(event?.timestamp)) || 0);
    }
  }

  private note(text: string, at: number): void {
    const tag = (name: string): string | undefined => new RegExp(`<${name}>([\\s\\S]*?)</${name}>`).exec(text)?.[1]?.trim();
    const id = tag('task-id');
    const status = tag('status');
    if (!id || !status || at < (this.notices.get(id)?.at ?? 0)) return;
    this.notices.set(id, { status, at, text: firstLineOf(tag('summary') ?? '') || undefined });
  }

  private eventAt(data: Buffer, at: number): Record<string, unknown> | undefined {
    const start = data.lastIndexOf(10, at) + 1;
    if (data.subarray(start, start + SKIP_PREFIX.length).equals(SKIP_PREFIX)) return undefined;
    try {
      const event: unknown = JSON.parse(data.toString('utf8', start, data.indexOf(10, at)));
      return isObject(event) ? event : undefined;
    } catch {
      return undefined;
    }
  }
}
