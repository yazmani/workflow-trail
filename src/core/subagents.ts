/**
 * Finds the subagents a session started outside any workflow and groups them by the message that started
 * them. A group is described with the same records a workflow run has, so everything that shows a run shows it.
 */
import { promises as fs } from 'node:fs';
import * as path from 'node:path';
import type { RunStatus } from '../shared/types';
import { listDir, readJson, readTail } from './files';
import { RESUME_GRACE_MS, runStatusOf } from './outcome';
import type { JournalEntry, RunState, SubagentGroup } from './records';
import { SessionScan } from './sessionScan';

const HEAD_BYTES = 256 * 1024;
/** How much of a transcript's end is read to see whether the agent is done; the larger only when the smaller holds no answer. */
const TAIL_BYTES = [64 * 1024, 2 * 1024 * 1024];
/** The tool an agent hands its report back with. */
const HANDBACK = 'SubagentHandback';

/** What never changes about an agent once its transcript has begun. */
interface Origin {
  promptId: string;
  startedAt: number;
}

interface Meta {
  description?: string;
  finished?: boolean;
}

/** What the end of an agent's transcript says. */
export interface Ending {
  state: 'done' | 'stopped' | 'open';
  report?: string;
}

type AgentState = 'running' | 'done' | 'failed' | 'stopped' | 'unknown';

export interface GroupReading {
  /** Both stay the same objects until something in them changes, so an unchanged view is not rebuilt. */
  state: RunState;
  journal: JournalEntry[];
  status: RunStatus;
  lastWrite: number;
}

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

function* eventsOf(lines: string[]): Generator<Record<string, unknown>> {
  for (const line of lines) {
    if (!line.startsWith('{"') || line.startsWith('{"type":"api-request')) continue;
    try {
      const event: unknown = JSON.parse(line);
      if (isObject(event)) yield event;
    } catch {
      // A line cut in half by where the read started, or still being written.
    }
  }
}

/** Whether an agent is done, from the end of its transcript. Undefined when that end holds no turn to judge by. */
export function endingOf(tail: string): Ending | undefined {
  for (const event of eventsOf(tail.split('\n').reverse())) {
    if (event.type !== 'user' && event.type !== 'assistant') continue;
    const message = isObject(event.message) ? event.message : {};
    const blocks = Array.isArray(message.content) ? message.content.filter(isObject) : [];
    const text = typeof message.content === 'string' ? message.content : blocks.map((b) => (b.type === 'text' ? String(b.text ?? '') : '')).join('\n').trim();
    if (event.type === 'user') {
      if (text.startsWith('[Request interrupted')) return { state: 'stopped' };
      if (blocks.some((b) => b.type === 'tool_result')) continue;
      // A message it has not answered yet: it just started, or was sent back to work.
      return { state: 'open' };
    }
    const calls = blocks.filter((b) => b.type === 'tool_use');
    const handback = calls.find((b) => b.name === HANDBACK);
    if (handback) return { state: 'done', report: isObject(handback.input) && typeof handback.input.message === 'string' ? handback.input.message : undefined };
    if (calls.length) return { state: 'open' };
    if (text) return message.stop_reason === 'end_turn' ? { state: 'done', report: text } : { state: 'open' };
    // Only thinking: what came before it decides.
  }
  return undefined;
}

export class Subagents {
  private origins = new Map<string, Origin>();
  private metas = new Map<string, { stamp: number; meta: Meta }>();
  private endings = new Map<string, { stamp: number; ending: Ending }>();
  private scans = new Map<string, SessionScan>();
  private readings = new Map<string, { key: string; reading: GroupReading }>();

  /** A session's groups. An agent whose transcript has not begun is left for the next look. */
  async groups(sessionId: string, sessionDir: string): Promise<SubagentGroup[]> {
    const dir = path.join(sessionDir, 'subagents');
    const names = new Set(await listDir(dir));
    const groups = new Map<string, SubagentGroup>();
    const found: { id: string; origin: Origin }[] = [];
    for (const name of names) {
      const id = /^agent-(.+)\.jsonl$/.exec(name)?.[1];
      // Claude Code keeps transcripts of its own here too, such as compaction; only agents someone launched are described.
      if (!id || !names.has(`agent-${id}.meta.json`)) continue;
      const origin = await this.origin(path.join(dir, name), id);
      if (origin) found.push({ id, origin });
    }
    found.sort((a, b) => a.origin.startedAt - b.origin.startedAt);
    for (const { id, origin } of found) {
      const group = groups.get(origin.promptId)
        ?? { id: `sa_${sessionId}_${origin.promptId}`, promptId: origin.promptId, sessionDir, sessionId, agents: [], startedAt: origin.startedAt };
      group.agents.push(id);
      groups.set(origin.promptId, group);
    }
    return [...groups.values()];
  }

  /** The words of the message that started a group, read from the session's transcript. */
  async findMessage(group: SubagentGroup): Promise<void> {
    if (!this.scan(group).messages.has(group.promptId)) await this.scan(group).read();
  }

  /** The last reading of a group, for a request that follows one that read it. */
  last(groupId: string): GroupReading | undefined {
    return this.readings.get(groupId)?.reading;
  }

  async read(group: SubagentGroup, alive: Set<string> | undefined, now: number): Promise<GroupReading> {
    const sessionAlive = alive ? alive.has(group.sessionId) : undefined;
    const journal: JournalEntry[] = [];
    const states: AgentState[] = [];
    const marks: string[] = [];
    let lastWrite = 0;
    let error: string | undefined;
    for (const id of group.agents) {
      const file = path.join(group.sessionDir, 'subagents', `agent-${id}.jsonl`);
      const written = await this.stamp(file);
      lastWrite = Math.max(lastWrite, written);
      const { meta, stamp } = await this.meta(file.replace(/\.jsonl$/, '.meta.json'));
      const ending = await this.ending(file, written);
      const { state, text } = await this.judge(group, id, { ending, written, meta, metaStamp: stamp }, sessionAlive, now);
      states.push(state);
      marks.push(`${id}:${state}:${state === 'running' ? '' : written}:${text ?? ''}:${meta.description ?? ''}`);
      journal.push({ type: 'started', key: id, agentId: id, label: meta.description });
      if (state === 'done') journal.push({ type: 'result', key: id, agentId: id, result: ending.report });
      else if (state === 'failed') {
        journal.push({ type: 'failed', key: id, agentId: id, error: text });
        error ??= text;
      } else if (state === 'stopped') journal.push({ type: 'stopped', key: id, agentId: id });
    }
    const status: RunStatus = states.includes('running') ? 'running'
      : states.includes('unknown') ? 'interrupted'
      : states.includes('stopped') ? 'stopped'
      : states.every((s) => s === 'failed') ? 'failed' : 'completed';
    const summary = this.scans.get(group.sessionDir)?.messages.get(group.promptId);
    const key = JSON.stringify([marks, status, summary]);
    const held = this.readings.get(group.id);
    if (held?.key === key) {
      held.reading.lastWrite = lastWrite;
      return held.reading;
    }
    const first = journal[0]?.label ?? 'Subagent';
    const others = group.agents.length - 1;
    const reading: GroupReading = {
      state: {
        workflowName: others ? `${first} + ${others} more` : first,
        summary,
        startTime: group.startedAt,
        error: status === 'failed' ? error : undefined,
      },
      journal,
      status,
      lastWrite,
    };
    this.readings.set(group.id, { key, reading });
    return reading;
  }

  private async judge(
    group: SubagentGroup,
    id: string,
    facts: { ending: Ending; written: number; meta: Meta; metaStamp: number },
    sessionAlive: boolean | undefined,
    now: number,
  ): Promise<{ state: AgentState; text?: string }> {
    const { ending, written, meta, metaStamp } = facts;
    if (ending.state !== 'open') return { state: ending.state };
    const live = runStatusOf(undefined, sessionAlive, written, now) === 'running';
    // An agent can be sent back to work after it finished: then its transcript grows past the mark.
    if (meta.finished && (!live || written <= metaStamp + RESUME_GRACE_MS)) return { state: 'done' };
    // One that failed or was stopped leaves no trace in its own files; only the session was told.
    const scan = this.scan(group);
    await scan.read();
    const notice = scan.notices.get(id);
    if (notice && notice.at >= written - RESUME_GRACE_MS) {
      if (notice.status === 'failed') return { state: 'failed', text: notice.text };
      return { state: notice.status === 'completed' ? 'done' : 'stopped' };
    }
    return { state: live ? 'running' : 'unknown' };
  }

  private scan(group: SubagentGroup): SessionScan {
    let scan = this.scans.get(group.sessionDir);
    if (!scan) {
      scan = new SessionScan(`${group.sessionDir}.jsonl`);
      this.scans.set(group.sessionDir, scan);
    }
    return scan;
  }

  private async stamp(file: string): Promise<number> {
    try {
      return (await fs.stat(file)).mtimeMs;
    } catch {
      return 0;
    }
  }

  private async meta(file: string): Promise<{ stamp: number; meta: Meta }> {
    const stamp = await this.stamp(file);
    const held = this.metas.get(file);
    if (held?.stamp === stamp) return held;
    const meta = await readJson<Meta>(file);
    if (!meta) return held ?? { stamp, meta: {} };
    const fresh = { stamp, meta: { description: meta.description, finished: meta.finished } };
    this.metas.set(file, fresh);
    return fresh;
  }

  private async ending(file: string, stamp: number): Promise<Ending> {
    const held = this.endings.get(file);
    if (held?.stamp === stamp) return held.ending;
    let ending: Ending | undefined;
    for (const bytes of TAIL_BYTES) if ((ending = endingOf(await readTail(file, bytes)))) break;
    ending ??= { state: 'open' };
    this.endings.set(file, { stamp, ending });
    return ending;
  }

  private async origin(file: string, id: string): Promise<Origin | undefined> {
    const held = this.origins.get(file);
    if (held) return held;
    let head: string;
    let size: number;
    try {
      const handle = await fs.open(file, 'r');
      try {
        size = (await handle.stat()).size;
        const buffer = Buffer.alloc(Math.min(size, HEAD_BYTES));
        const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0);
        head = buffer.toString('utf8', 0, bytesRead);
      } finally {
        await handle.close();
      }
    } catch {
      return undefined;
    }
    let first: Record<string, unknown> | undefined;
    for (const event of eventsOf(head.split('\n'))) {
      if (event.type !== 'user') continue;
      first = event;
      break;
    }
    // A first message too long to read whole still names its prompt in what was read, or stands alone.
    if (!first && size <= HEAD_BYTES) return undefined;
    const text = (key: string): string | undefined =>
      typeof first?.[key] === 'string' ? (first[key] as string) : new RegExp(`"${key}":"([^"]+)"`).exec(first ? '' : head)?.[1];
    const origin = { promptId: text('promptId') ?? id, startedAt: Date.parse(text('timestamp') ?? '') || (await this.stamp(file)) };
    this.origins.set(file, origin);
    return origin;
  }
}
