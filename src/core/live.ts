import type { Kind, LiveCall } from '../shared/types';
import { describeTool } from './tools';

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const time = (v: unknown): number => {
  const n = typeof v === 'string' ? Date.parse(v) : NaN;
  return Number.isNaN(n) ? 0 : n;
};

const MAX_SAID = 240;

/** What an agent wrote between two calls, as one plain line: the reader wants the sentence, not its markdown. */
export function saidLine(text: string): string | undefined {
  const plain = text
    .replace(/```[\s\S]*?(?:```|$)/g, ' ')
    .replace(/^\s*(?:#{1,6}|[-*>]|\d+\.)\s+/gm, '')
    .replace(/\*\*|`/g, '')
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
    .replace(/\s+/g, ' ')
    .trim();
  return plain.length > MAX_SAID ? `${plain.slice(0, MAX_SAID - 1)}…` : plain || undefined;
}

/**
 * What an agent is doing now, from the tail of its transcript: the last call still waiting for its result,
 * or thinking since the last thing it heard back. The first line of a tail is usually cut and is skipped.
 */
export function liveCallFromTail(text: string, agentId: string, agent: string, cwd?: string): LiveCall | undefined {
  let open: { id: string; kind: Kind; title: string; at: number } | undefined;
  let last: { kind: Kind; title: string } | undefined;
  let lastAt = 0;
  let said: string | undefined;
  for (const line of text.split('\n')) {
    if (!line.startsWith('{"') || line.startsWith('{"type":"api-request')) continue;
    let entry: Record<string, unknown>;
    try {
      entry = JSON.parse(line) as Record<string, unknown>;
    } catch {
      continue;
    }
    const at = time(entry.timestamp);
    const message = isObject(entry.message) ? entry.message : undefined;
    const content = Array.isArray(message?.content) ? message.content.filter(isObject) : [];
    if (entry.type === 'assistant') {
      if (at) lastAt = at;
      for (const block of content) {
        if (block.type === 'text' && typeof block.text === 'string') said = saidLine(block.text) ?? said;
        if (block.type !== 'tool_use' || typeof block.id !== 'string') continue;
        const step = describeTool(String(block.name ?? ''), isObject(block.input) ? block.input : {}, cwd);
        open = { id: block.id, kind: step.kind, title: step.title, at };
      }
    } else if (entry.type === 'user') {
      if (at) lastAt = at;
      if (open && content.some((b) => b.type === 'tool_result' && b.tool_use_id === open?.id)) {
        last = { kind: open.kind, title: open.title };
        open = undefined;
      }
    }
  }
  const words = said ? { said } : {};
  if (open) return { agentId, agent, kind: open.kind, title: open.title, since: open.at || lastAt, thinking: false, ...words };
  if (!lastAt) return undefined;
  // Thinking: the title names the last call.
  return { agentId, agent, kind: last?.kind ?? 'other', title: last?.title ?? 'Thinking', since: lastAt, thinking: true, ...words };
}

const LIMIT = /hit your ([\w -]{1,30}?)limit(?:[^"\n]{0,6}?(resets [^"\n·\\]{1,60}))?/i;

/** The usage limit that cut a run off, in its own words, such as "5-hour limit · resets 2:30am (Europe/Paris)". */
export function limitFrom(text: string | undefined): string | undefined {
  const m = text ? LIMIT.exec(text) : null;
  if (!m) return undefined;
  const what = `${(m[1] ?? '').trim()} limit`.trim();
  return m[2] ? `${what} · ${m[2].trim()}` : what;
}
