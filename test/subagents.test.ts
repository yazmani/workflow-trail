/** Subagents a session starts itself: grouped by the message that started them, and judged from the files Claude Code leaves. */
import { appendFileSync, mkdirSync, utimesSync, writeFileSync } from 'node:fs';
import * as path from 'node:path';
import { beforeEach, describe, expect, it } from 'vitest';
import { Reader } from '../src/core/reader';
import { launchMessage } from '../src/core/sessionScan';
import { endingOf } from '../src/core/subagents';
import type { AgentStatus, RunListItem, RunView } from '../src/shared/types';
import { lines, registerSession, tempDir, toolCall, toolResult, writeRun } from './fixture';

const DEAD_PID = 2 ** 22 + 12345;
const ago = (seconds: number): string => new Date(Date.now() - seconds * 1000).toISOString();
const json = (value: unknown): string => JSON.stringify(value);
const says = (text: string, stop_reason: string | null = 'end_turn'): string =>
  json({ type: 'assistant', timestamp: ago(1), message: { id: `m-${text}`, role: 'assistant', stop_reason, content: [{ type: 'text', text }] } });
const handsBack = (message: string): string => lines(toolCall('h1', 'SubagentHandback', { message }, 9), toolResult('h1', 'Received', 10)).trimEnd();
const interrupted = json({ type: 'user', timestamp: ago(1), message: { role: 'user', content: [{ type: 'text', text: '[Request interrupted by user]' }] } });

describe('subagents', () => {
  let dir: string;
  let sessionDir: string;
  let session: string;
  let reader: Reader;

  const start = (id: string, promptId: string, startedAgo: number, rest: string[], meta: object = {}): void => {
    const first = json({ type: 'user', promptId, timestamp: ago(startedAgo), cwd: '/repo', message: { role: 'user', content: `Task for ${id}` } });
    writeFileSync(path.join(sessionDir, 'subagents', `agent-${id}.jsonl`), lines(first, ...rest));
    writeFileSync(path.join(sessionDir, 'subagents', `agent-${id}.meta.json`), json({ agentType: 'general-purpose', description: `Do ${id}`, toolUseId: `tu-${id}`, ...meta }));
  };
  const tell = (...events: object[]): void => appendFileSync(session, lines(...events.map(json)));
  const typed = (promptId: string, content: unknown): object => ({ type: 'user', promptId, uuid: promptId, timestamp: ago(100), origin: { kind: 'human' }, message: { role: 'user', content } });
  const notice = (id: string, status: string, secondsAgo = 0): object => ({
    type: 'queue-operation', operation: 'enqueue', timestamp: ago(secondsAgo),
    content: `<task-notification>\n<task-id>${id}</task-id>\n<status>${status}</status>\n<summary>Agent "Do ${id}" ${status}: it broke</summary>\n</task-notification>`,
  });
  const groups = async (): Promise<RunListItem[]> => (await reader.list()).filter((r) => r.kind === 'subagents');
  const statuses = (run: RunListItem | undefined): Record<string, AgentStatus> => Object.fromEntries((run?.crew ?? []).map((c) => [c.id, c.status]));
  const agentIds = (run: RunView | undefined): string[] => run?.phases.flatMap((p) => p.agents.map((a) => a.id)) ?? [];
  const WORKING = toolCall('w1', 'Bash', { command: 'sleep 60', description: 'Run the tests' }, 5);

  beforeEach(() => {
    dir = tempDir();
    sessionDir = path.join(dir, 'projects', '-repo', 'session-1');
    session = `${sessionDir}.jsonl`;
    mkdirSync(path.join(sessionDir, 'subagents'), { recursive: true });
    writeFileSync(session, `${json({ type: 'user', cwd: '/home/me/my-project' })}\n`);
    registerSession(dir, process.pid);
    reader = new Reader(dir);
  });

  it('puts agents one message started into one group, apart from workflow runs', async () => {
    writeRun(dir, { id: 'wf_one', journal: [{ type: 'started', key: 'k', agentId: 'w' }] });
    tell(typed('p1', [{ type: 'text', text: '<ide_selection>secret line</ide_selection>Check the fields\nand the totals' }]), typed('p2', 'Now the docs'));
    start('a1', 'p1', 90, [handsBack('Fields are fine\nDetails follow')], { finished: true });
    start('a2', 'p1', 80, [says('Totals add up')], { finished: true });
    start('b1', 'p2', 20, [says('Docs written')], { finished: true });

    expect((await reader.list()).filter((r) => !r.kind).map((r) => r.id)).toEqual(['wf_one']);
    const [docs, checks] = (await groups()).sort((a, b) => b.startedAt - a.startedAt);
    expect(docs).toMatchObject({ name: 'Do b1', status: 'completed', project: 'my-project', agents: { total: 1, finished: 1 } });
    expect(checks).toMatchObject({ name: 'Do a1 + 1 more', status: 'completed', agents: { total: 2, finished: 2, failed: 0, running: 0 } });
    expect(checks!.crew!.map((c) => c.line)).toEqual(['Fields are fine', 'Totals add up']);

    const view = await reader.view(checks!.id);
    expect(view).toMatchObject({ kind: 'subagents', summary: 'Check the fields and the totals', status: 'completed' });
    expect(agentIds(view)).toEqual(['a1', 'a2']);
    const trace = await reader.trace(checks!.id, 'a1');
    expect(trace).toMatchObject({ prompt: 'Task for a1', result: 'Fields are fine\nDetails follow' });
    expect(await reader.view(checks!.id)).toBe(view);
  });

  it('files work started by a background task under the last message someone typed', async () => {
    tell(typed('p1', 'Fix the totals'), { type: 'user', promptId: 'p2', timestamp: ago(50), origin: { kind: 'task-notification' }, message: { role: 'user', content: '<task-notification>done</task-notification>' } });
    start('a1', 'p2', 30, [WORKING]);
    expect((await groups())[0]?.summary).toBe('Fix the totals');
  });

  it('shows what a working agent last wrote, even long after it wrote it', async () => {
    start('a1', 'p1', 30, [says('Checking the totals', 'tool_use'), ...Array.from({ length: 60 }, (_, i) => toolResult(`x${i}`, 'y'.repeat(4_000), 3)), WORKING]);
    const [group] = await groups();
    expect(group!.live).toEqual([expect.objectContaining({ title: 'Run the tests', said: 'Checking the totals' })]);
    expect((await reader.view(group!.id))?.phases[0]?.agents[0]).toMatchObject({ line: 'Run the tests', said: 'Checking the totals' });
  });

  it('says what each working agent is doing now', async () => {
    tell(typed('p1', 'Go'));
    start('a1', 'p1', 30, [WORKING]);
    start('a2', 'p1', 29, [says('Done')], { finished: true });
    const [group] = await groups();
    expect(group).toMatchObject({ status: 'running', summary: 'Go', agents: { total: 2, finished: 1, running: 1 } });
    expect(group!.live).toEqual([expect.objectContaining({ agentId: 'a1', title: 'Run the tests', kind: 'command', thinking: false })]);
  });

  it('learns from the session that an agent failed or was killed, and that one went back to work after', async () => {
    start('a1', 'p1', 60, [WORKING]);
    start('a2', 'p1', 60, [WORKING]);
    start('a3', 'p1', 60, [WORKING]);
    tell(notice('a1', 'failed'), notice('a2', 'killed'), notice('a3', 'failed', 3_600));
    const [group] = await groups();
    expect(group?.status).toBe('running');
    expect(statuses(group)).toEqual({ a1: 'failed', a2: 'stopped', a3: 'running' });
    expect(group?.agents).toEqual({ total: 3, finished: 0, failed: 1, running: 1 });
    expect(group?.crew?.[0]?.line).toBe('Agent "Do a1" failed: it broke');
    const view = await reader.view(group!.id);
    expect(view?.phases[0]?.agents.map((a) => [a.id, a.status, a.error])).toEqual([
      ['a1', 'failed', 'Agent "Do a1" failed: it broke'], ['a2', 'stopped', undefined], ['a3', 'running', undefined],
    ]);
  });

  it('does not take a notice quoted in a tool result for a real one', async () => {
    start('a1', 'p1', 60, [WORKING]);
    const quoted = (notice('a1', 'failed') as { content: string }).content;
    tell({ type: 'user', promptId: 'p1', timestamp: ago(0), message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'x', content: quoted }] } });
    expect(statuses((await groups())[0])).toEqual({ a1: 'running' });
  });

  it('reports every agent failing as a failed group, and says why', async () => {
    start('a1', 'p1', 60, [WORKING]);
    tell(notice('a1', 'failed'));
    expect((await groups())[0]).toMatchObject({ status: 'failed', error: 'Agent "Do a1" failed: it broke' });
  });

  it('counts an agent whose session closed under it as never finished', async () => {
    dir = tempDir();
    sessionDir = path.join(dir, 'projects', '-repo', 'session-1');
    mkdirSync(path.join(sessionDir, 'subagents'), { recursive: true });
    registerSession(dir, DEAD_PID);
    start('a1', 'p1', 60, [WORKING]);
    reader = new Reader(dir);
    const [group] = await groups();
    expect(group?.status).toBe('interrupted');
    expect(statuses(group)).toEqual({ a1: 'stopped' });
  });

  it('shows an agent sent back to work after it finished as working again', async () => {
    start('a1', 'p1', 600, [says('First answer'), json({ type: 'user', timestamp: ago(2), message: { role: 'user', content: 'One more thing' } }), WORKING], { finished: true });
    const meta = path.join(sessionDir, 'subagents', 'agent-a1.meta.json');
    expect(statuses((await groups())[0])).toEqual({ a1: 'done' });
    utimesSync(meta, Date.now() / 1000 - 300, Date.now() / 1000 - 300);
    expect(statuses((await groups())[0])).toEqual({ a1: 'running' });
  });

  it('shows an agent that joins, and then its result, in an open panel', async () => {
    tell(typed('p1', 'Go'));
    start('a1', 'p1', 30, [WORKING]);
    const [group] = await groups();
    expect(agentIds(await reader.view(group!.id))).toEqual(['a1']);
    start('a2', 'p1', 5, [WORKING]);
    const joined = await reader.view(group!.id);
    expect(agentIds(joined)).toEqual(['a1', 'a2']);
    appendFileSync(path.join(sessionDir, 'subagents', 'agent-a2.jsonl'), lines(toolResult('w1', 'ok', 6), handsBack('All green')));
    const done = await reader.view(group!.id);
    expect(done?.rev).not.toBe(joined?.rev);
    expect(done?.phases[0]?.agents[1]).toMatchObject({ status: 'done', line: 'All green' });
  });

  it('leaves out files that are not a launched agent', async () => {
    writeFileSync(path.join(sessionDir, 'subagents', 'agent-acompact-1.jsonl'), lines(json({ type: 'user', promptId: 'p1', timestamp: ago(5), message: { content: 'x' } })));
    writeFileSync(path.join(sessionDir, 'subagents', 'agent-new.jsonl'), '');
    writeFileSync(path.join(sessionDir, 'subagents', 'agent-new.meta.json'), json({ description: 'Not begun' }));
    expect(await groups()).toEqual([]);
  });
});

describe('endingOf', () => {
  it('tells a finished agent from one still at work', () => {
    expect(endingOf(lines(handsBack('Report')))).toEqual({ state: 'done', report: 'Report' });
    expect(endingOf(lines(says('Answer')))).toEqual({ state: 'done', report: 'Answer' });
    expect(endingOf(lines(says('Let me look', null)))).toEqual({ state: 'open' });
    expect(endingOf(lines(toolCall('t', 'Read', {}, 1), toolResult('t', 'x', 2)))).toEqual({ state: 'open' });
    expect(endingOf(lines(toolCall('t', 'Read', {}, 1), interrupted))).toEqual({ state: 'stopped' });
    expect(endingOf('half a line')).toBeUndefined();
  });
});

describe('launchMessage', () => {
  it('keeps the words someone typed', () => {
    expect(launchMessage({ message: { content: '<system-reminder>noise</system-reminder>Fix <b>this</b>' } })).toBe('Fix <b>this</b>');
    expect(launchMessage({ message: { content: '<command-message>review</command-message><command-name>/review</command-name><command-args>42</command-args>' } })).toBe('/review 42');
    expect(launchMessage({ origin: { kind: 'task-notification' }, message: { content: '<task-notification>…' } })).toBe('Started after a background task reported back.');
    expect(launchMessage({ message: { content: [{ type: 'image' }] } })).toBeUndefined();
  });
});
