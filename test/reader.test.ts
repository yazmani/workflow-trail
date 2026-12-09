import { beforeEach, describe, expect, it } from 'vitest';
import { appendFileSync, utimesSync } from 'node:fs';
import * as path from 'node:path';
import { agentStatus, outcomeLine, runStatusOf, verdictOf } from '../src/core/outcome';
import { Reader } from '../src/core/reader';
import { parseScriptMeta } from '../src/core/script';
import type { AgentSummary, RunView, StepItem } from '../src/shared/types';
import { lines, registerSession, T0, tempDir, toolCall, toolResult, userPrompt, writeRun } from './fixture';

const DEAD_PID = 2 ** 22 + 12345;
const agentsOf = (run: RunView): AgentSummary[] => run.phases.flatMap((p) => p.agents);
const SCRIPT = `export const meta = {
  name: 'ship-it',
  description: 'Ship the thing, don\\'t break it',
  phases: [{ title: 'Build', detail: 'one per part' }, { title: "Review" }],
}
agent('never run this')`;

describe('Reader', () => {
  let dir: string;
  beforeEach(() => {
    dir = tempDir();
  });

  it('reads a finished run from its final state', async () => {
    writeRun(dir, {
      id: 'wf_done',
      journal: [
        { type: 'launched' },
        { type: 'started', key: 'k1', agentId: 'a1', label: 'build:one', phase: 'Build' },
        { type: 'started', key: 'k2', agentId: 'a2', label: 'build:two', phase: 'Build' },
        { type: 'result', key: 'k1', agentId: 'a1', result: { ready: false, fixed: 'Fixed the login bug\nand more' } },
        { type: 'failed', key: 'k2', agentId: 'a2' },
      ],
      transcripts: { a1: lines(userPrompt('Build one'), toolCall('t1', 'Bash', { command: 'make' }, 5), toolResult('t1', 'ok', 9)) },
      state: {
        workflowName: 'ship-it',
        summary: 'Ship the thing',
        status: 'completed',
        startTime: T0,
        durationMs: 60_000,
        timestamp: new Date(T0 + 60_000).toISOString(),
        logs: ['[build:two] failed: limit reached'],
        result: [{ id: 'one' }],
        phases: [{ title: 'Build', detail: 'one per part' }, { title: 'Review' }],
        workflowProgress: [
          { type: 'workflow_agent', agentId: 'a1', state: 'done', startedAt: T0, lastProgressAt: T0 + 10_000, model: 'm' },
          { type: 'workflow_agent', agentId: 'a2', state: 'error', startedAt: T0, lastProgressAt: T0 + 20_000, error: 'limit reached' },
        ],
      },
    });
    const reader = new Reader(dir);
    const [item] = await reader.list();
    expect(item).toMatchObject({ id: 'wf_done', name: 'ship-it', status: 'completed', project: 'my-project' });
    expect(item?.agents).toMatchObject({ total: 2, finished: 1, failed: 1, running: 0 });

    const run = (await reader.view('wf_done'))!;
    expect(run.phases.map((p) => [p.title, p.agents.length])).toEqual([['Build', 2], ['Review', 0]]);
    const [one, two] = agentsOf(run);
    expect(one).toMatchObject({ label: 'build:one', status: 'done', toolCalls: 1, line: 'Fixed the login bug', verdict: { ok: false, label: 'Not ready' } });
    expect(two).toMatchObject({ status: 'failed', line: 'limit reached', error: 'limit reached' });
    expect(run.endedAt).toBe(T0 + 60_000);
    expect(run.tally).toEqual({ command: 1 });
    expect(run.logs).toHaveLength(1);
  });

  it('treats a run with no final state as running while its session is open, using the script for names and phases', async () => {
    registerSession(dir, process.pid);
    writeRun(dir, {
      id: 'wf_live',
      script: SCRIPT,
      journal: [
        { type: 'started', key: 'k1', agentId: 'a1', label: 'build:one', phase: 'Build' },
        { type: 'started', key: 'k2', agentId: 'a2', label: 'build:two', phase: 'Build' },
        { type: 'result', key: 'k2', agentId: 'a2', result: 'Finished cleanly' },
      ],
      transcripts: {
        a1: lines(userPrompt('Build one'), toolCall('t1', 'Bash', { command: 'make', description: 'Compile it' }, 1)),
        a2: lines(userPrompt('Build two')),
      },
    });
    const reader = new Reader(dir);
    const run = (await reader.view('wf_live'))!;
    expect(run).toMatchObject({ status: 'running', name: 'ship-it', summary: "Ship the thing, don't break it", scanning: false });
    expect(run.phases.map((p) => p.title)).toEqual(['Build', 'Review']);
    expect(run.phases[0]?.detail).toBe('one per part');
    const [one, two] = agentsOf(run);
    expect(one).toMatchObject({ status: 'running', line: 'Compile it', lineKind: 'command' });
    expect(two).toMatchObject({ status: 'done', line: 'Finished cleanly' });
    expect(run.endedAt).toBeUndefined();
    expect((await reader.list())[0]?.agents).toMatchObject({ running: 1 });
  });

  it('names a run started from a reused script by its launch record, and takes phases from that script', async () => {
    registerSession(dir, process.pid);
    writeRun(dir, { id: 'wf_old', script: SCRIPT, journal: [], state: { status: 'completed', workflowName: 'ship-it' } });
    writeRun(dir, { id: 'wf_new', journal: [{ type: 'started', key: 'k1', agentId: 'a1', label: 'build:one', phase: 'Build' }], transcripts: { a1: lines(userPrompt('Build one')) } });
    const scriptPath = path.join(dir, 'projects', '-repo', 'session-1', 'workflows', 'scripts', 'name-wf_old.js');
    const launch = JSON.stringify({ type: 'user', toolUseResult: { status: 'async_launched', workflowName: 'ship-it-again', runId: 'wf_new', summary: 'Second go', scriptPath } });
    appendFileSync(path.join(dir, 'projects', '-repo', 'session-1.jsonl'), `${'x'.repeat(100)}\n${launch}\n`);
    const reader = new Reader(dir);
    const run = (await reader.view('wf_new'))!;
    expect(run).toMatchObject({ name: 'ship-it-again', summary: 'Second go', status: 'running', scriptPath });
    expect(run.phases.map((p) => p.title)).toEqual(['Build', 'Review']);
  });

  it('marks a run interrupted when its session has gone, and its unfinished agents stopped', async () => {
    registerSession(dir, DEAD_PID);
    writeRun(dir, {
      id: 'wf_gone',
      journal: [{ type: 'started', key: 'k1', agentId: 'a1', label: 'x', phase: 'P' }],
      transcripts: { a1: lines(userPrompt('x'), toolCall('t1', 'Bash', { command: 'make', description: 'Compile' }, 1)) },
    });
    const run = (await new Reader(dir).view('wf_gone'))!;
    expect(run.status).toBe('interrupted');
    expect(agentsOf(run)[0]).toMatchObject({ status: 'stopped', line: 'Stopped after: Compile' });
  });

  it('shows a replaced attempt as retried and keeps only the latest in the counts', async () => {
    registerSession(dir, DEAD_PID);
    writeRun(dir, {
      id: 'wf_retry',
      journal: [
        { type: 'started', key: 'k', agentId: 'old', label: 'x', phase: 'P' },
        { type: 'failed', key: 'k', agentId: 'old' },
        { type: 'started', key: 'k', agentId: 'new', label: 'x', phase: 'P' },
        { type: 'result', key: 'k', agentId: 'new', result: 'Worked' },
      ],
    });
    const reader = new Reader(dir);
    expect(agentsOf((await reader.view('wf_retry'))!).map((a) => a.status)).toEqual(['retried', 'done']);
    expect((await reader.list())[0]?.agents).toMatchObject({ total: 1, finished: 1, failed: 0 });
  });

  it('lists what the sidebar shows: phases, crew, live calls and totals', async () => {
    registerSession(dir, process.pid);
    writeRun(dir, {
      id: 'wf_side',
      script: SCRIPT,
      journal: [
        { type: 'started', key: 'k1', agentId: 'a1', label: 'build:one', phase: 'Build' },
        { type: 'started', key: 'k2', agentId: 'old', label: 'build:two', phase: 'Build' },
        { type: 'started', key: 'k2', agentId: 'a2', label: 'build:two', phase: 'Build' },
        { type: 'result', key: 'k2', agentId: 'a2', result: 'Done' },
      ],
      transcripts: {
        a1: lines(userPrompt('Build one'), toolCall('t1', 'Bash', { command: 'make', description: 'Compile it' }, 1)),
        a2: lines(userPrompt('Build two')),
      },
    });
    const [item] = await new Reader(dir).list();
    expect(item).toMatchObject({ status: 'running', retries: 1, resumed: false });
    expect(item?.phaseCounts).toEqual([
      { title: 'Build', total: 2, done: 1, failed: 0, running: 1 },
      { title: 'Review', total: 0, done: 0, failed: 0, running: 0 },
    ]);
    expect(item?.crew?.map((c) => [c.id, c.status])).toEqual([['a1', 'running'], ['old', 'retried'], ['a2', 'done']]);
    expect(item?.live).toEqual([{ agentId: 'a1', agent: 'build:one', kind: 'command', title: 'Compile it', since: T0 + 1000, thinking: false }]);
    expect(item?.scriptPath).toMatch(/name-wf_side\.js$/);
  });

  it('gives each finished agent one line on how it ended, from its result or its error', async () => {
    writeRun(dir, {
      id: 'wf_lines',
      journal: [
        { type: 'started', key: 'k1', agentId: 'a1', label: 'build:one', phase: 'Build' },
        { type: 'result', key: 'k1', agentId: 'a1', result: { verdict: 'Added the parser\nand its tests' } },
        { type: 'started', key: 'k2', agentId: 'a2', label: 'build:two', phase: 'Build' },
      ],
      state: {
        workflowName: 'lines',
        status: 'completed',
        startTime: T0,
        workflowProgress: [{ type: 'workflow_agent', agentId: 'a2', state: 'error', startedAt: T0, lastProgressAt: T0 + 1000, error: 'Tool crashed\nstack…' }],
      },
    });
    const [item] = await new Reader(dir).list();
    expect(item?.crew?.map((c) => [c.id, c.line])).toEqual([['a1', 'Added the parser'], ['a2', 'Tool crashed']]);
  });

  it('lists a run cut off by a usage limit, with its saved totals', async () => {
    writeRun(dir, {
      id: 'wf_limit',
      journal: [{ type: 'started', key: 'k1', agentId: 'a1', label: 'x', phase: 'P' }],
      state: {
        workflowName: 'cut',
        status: 'completed',
        startTime: T0,
        durationMs: 90_000,
        timestamp: new Date(T0 + 90_000).toISOString(),
        totalTokens: 1234,
        totalToolCalls: 56,
        defaultModel: 'claude-opus-5-5',
        workflowProgress: [
          { type: 'workflow_agent', agentId: 'a1', state: 'error', startedAt: T0, lastProgressAt: T0 + 80_000, durationMs: 80_000,
            error: "You've hit your 5-hour limit · resets 2:30am (Europe/Paris) · out of usage credits" },
        ],
      },
    });
    const [item] = await new Reader(dir).list();
    expect(item).toMatchObject({
      tokens: 1234, toolCalls: 56, agentMs: 80_000, model: 'claude-opus-5-5', endedAt: T0 + 90_000,
      limit: '5-hour limit · resets 2:30am (Europe/Paris)',
    });
    expect(item?.crew?.[0]).toMatchObject({ status: 'failed', startedAt: T0, endedAt: T0 + 80_000 });
  });

  it('links each attempt to the one that replaced it', async () => {
    registerSession(dir, DEAD_PID);
    writeRun(dir, {
      id: 'wf_attempts',
      journal: [
        { type: 'started', key: 'k', agentId: 'old', label: 'x', phase: 'P' },
        { type: 'started', key: 'k', agentId: 'new', label: 'x', phase: 'P' },
        { type: 'result', key: 'k', agentId: 'new', result: 'Worked' },
      ],
    });
    const [old, latest] = agentsOf((await new Reader(dir).view('wf_attempts'))!);
    expect(old).toMatchObject({ attempt: 1, replacedBy: 'new' });
    expect(latest).toMatchObject({ attempt: 2, replacedBy: undefined });
  });

  it('reads a grown journal once when two reads overlap', async () => {
    registerSession(dir, process.pid);
    writeRun(dir, {
      id: 'wf_overlap',
      journal: [{ type: 'started', key: 'k1', agentId: 'a1', label: 'one', phase: 'P' }],
      transcripts: { a1: lines(userPrompt('Go'), toolCall('t1', 'Read', { file_path: '/repo/a' }, 1), toolResult('t1', 'contents', 2)) },
    });
    const runDir = path.join(dir, 'projects', '-repo', 'session-1', 'subagents', 'workflows', 'wf_overlap');
    const reader = new Reader(dir);
    await reader.view('wf_overlap');
    await reader.trace('wf_overlap', 'a1');

    appendFileSync(path.join(runDir, 'journal.jsonl'), `${JSON.stringify({ type: 'started', key: 'k2', agentId: 'a2', label: 'two', phase: 'P' })}\n`);
    appendFileSync(path.join(runDir, 'agent-a1.jsonl'), lines(toolCall('t2', 'Read', { file_path: '/repo/b' }, 3), toolResult('t2', 'more', 4)));
    // A panel tick, a report copy and a click on the agent, all in flight at once.
    await Promise.all([reader.view('wf_overlap'), reader.view('wf_overlap'), reader.list(), reader.trace('wf_overlap', 'a1')]);

    const agents = agentsOf((await reader.view('wf_overlap'))!);
    expect(agents.map((a) => [a.id, a.status, a.attempt, a.replacedBy])).toEqual([
      ['a1', 'running', 1, undefined],
      ['a2', 'running', 1, undefined],
    ]);
    expect((await reader.list())[0]?.retries).toBe(0);
    const steps = (await reader.trace('wf_overlap', 'a1'))?.items.filter((i): i is StepItem => i.t === 'step') ?? [];
    expect(steps.map((s) => s.id)).toEqual(['t1', 't2']);
  });

  it('stops trusting a saved final state once agents start again after it: the run was resumed', async () => {
    registerSession(dir, process.pid);
    const saved = Date.now() - 3 * 60 * 60_000;
    writeRun(dir, {
      id: 'wf_resumed',
      journal: [
        { type: 'started', key: 'k1', agentId: 'a1', label: 'build:one', phase: 'Build' },
        { type: 'started', key: 'k2', agentId: 'a2', label: 'build:two', phase: 'Build' },
      ],
      transcripts: { a2: lines(JSON.stringify({ type: 'user', timestamp: new Date().toISOString(), message: { content: 'Again' } })) },
      state: { status: 'completed', startTime: saved - 60_000, durationMs: 60_000, timestamp: new Date(saved).toISOString(), workflowProgress: [] },
    });
    const session = path.join(dir, 'projects', '-repo', 'session-1');
    const stateFile = path.join(session, 'workflows', 'wf_resumed.json');
    const journal = path.join(session, 'subagents', 'workflows', 'wf_resumed', 'journal.jsonl');
    utimesSync(stateFile, saved / 1000, saved / 1000);
    const reader = new Reader(dir);
    const run = (await reader.view('wf_resumed'))!;
    expect(run.status).toBe('running');
    expect(run.resumedAt).toBeGreaterThan(saved);

    utimesSync(journal, saved / 1000 - 60, saved / 1000 - 60);
    expect((await reader.list())[0]?.status).toBe('completed');
  });

  it('finds where a run spent its time and what kept failing', async () => {
    registerSession(dir, DEAD_PID);
    writeRun(dir, {
      id: 'wf_insights',
      journal: [
        { type: 'started', key: 'k1', agentId: 'a1', label: 'one', phase: 'P' },
        { type: 'started', key: 'k2', agentId: 'a2', label: 'two', phase: 'P' },
      ],
      transcripts: {
        a1: lines(
          userPrompt('Go'),
          toolCall('t1', 'Bash', { command: 'cargo test', description: 'Run tests' }, 1),
          toolResult('t1', 'Exit code 101\nerror: test failed in /repo/a.rs', 61, true),
          toolCall('t2', 'Edit', { file_path: '/repo/src/a.ts', old_string: 'a', new_string: 'b' }, 62),
          toolResult('t2', 'ok', 63),
        ),
        a2: lines(
          userPrompt('Go', 30),
          toolCall('u1', 'Bash', { command: 'cargo test' }, 31),
          toolResult('u1', 'Exit code 101\nerror: test failed in /other/b.rs', 41, true),
          toolCall('u2', 'Edit', { file_path: '/repo/src/a.ts', old_string: 'b', new_string: 'c' }, 90),
          toolResult('u2', 'ok', 91),
        ),
      },
    });
    const { insights } = (await new Reader(dir).view('wf_insights'))!;
    expect(insights.slowest[0]).toMatchObject({ agentId: 'a1', stepId: 't1', ms: 60_000 });
    expect(insights.failures).toEqual([expect.objectContaining({ count: 2, agents: ['one', 'two'], message: 'error: test failed in /repo/a.rs' })]);
    expect(insights.files).toEqual([expect.objectContaining({ name: 'src/a.ts', edits: 2 })]);
    expect(insights.toolMs.command).toBe(70_000);
    expect(insights.peakParallel).toBe(2);
    expect(insights.activeMs).toBe(91_000);
  });

  it('reports progress during a first scan and reads a trace and step', async () => {
    registerSession(dir, process.pid);
    writeRun(dir, {
      id: 'wf_trace',
      journal: [{ type: 'started', key: 'k', agentId: 'a1', label: 'x', phase: 'P' }],
      transcripts: { a1: lines(userPrompt('Hello'), toolCall('t1', 'Read', { file_path: '/repo/a' }, 1), toolResult('t1', 'contents', 2)) },
    });
    const reader = new Reader(dir);
    const seen: boolean[] = [];
    await reader.view('wf_trace', (run) => seen.push(run.scanning));
    expect(seen[0]).toBe(true);
    const trace = await reader.trace('wf_trace', 'a1');
    expect(trace?.prompt).toBe('Hello');
    expect((await reader.step('wf_trace', 'a1', 't1'))?.output).toBe('contents');
  });

  it('returns nothing for runs and agents it does not know, including path-like ids', async () => {
    const reader = new Reader(dir);
    expect(await reader.list()).toEqual([]);
    expect(await reader.view('../../etc')).toBeUndefined();
    expect(await reader.trace('wf_x', '../../secret')).toBeUndefined();
    expect(await reader.step('wf_x', 'a', 't')).toBeUndefined();
  });
});

describe('deciding status', () => {
  const now = T0 + 10 * 60 * 60 * 1000;
  it('takes the final state first', () => {
    expect(runStatusOf('completed', true, now, now)).toBe('completed');
    expect(runStatusOf('failed', undefined, 0, now)).toBe('failed');
    expect(runStatusOf('killed', true, now, now)).toBe('stopped');
  });
  it('otherwise goes by the session, with a limit on silence', () => {
    expect(runStatusOf(undefined, true, now - 30 * 60_000, now)).toBe('running');
    expect(runStatusOf(undefined, true, now - 3 * 60 * 60_000, now)).toBe('interrupted');
    expect(runStatusOf(undefined, false, now, now)).toBe('interrupted');
  });
  it('falls back to recent writes when there is no session registry', () => {
    expect(runStatusOf(undefined, undefined, now - 60_000, now)).toBe('running');
    expect(runStatusOf(undefined, undefined, now - 10 * 60_000, now)).toBe('interrupted');
  });
  it('ranks an agent result above everything, and a retry above a failure', () => {
    const base = { started: true, supersededByRetry: false, journalResult: false, journalFailed: false };
    expect(agentStatus({ ...base, journalResult: true, cached: true }, 'running')).toBe('reused');
    expect(agentStatus({ ...base, supersededByRetry: true, journalFailed: true }, 'running')).toBe('retried');
    expect(agentStatus({ ...base, journalFailed: true }, 'running')).toBe('failed');
    expect(agentStatus(base, 'running')).toBe('running');
    expect(agentStatus(base, 'stopped')).toBe('stopped');
  });
});

describe('reading results', () => {
  it('parses the script meta block as text', () => {
    expect(parseScriptMeta(SCRIPT)).toEqual({
      name: 'ship-it',
      description: "Ship the thing, don't break it",
      phases: [{ title: 'Build', detail: 'one per part' }, { title: 'Review', detail: undefined }],
    });
    expect(parseScriptMeta('nothing here')).toEqual({ phases: [], name: undefined, description: undefined });
  });
  it('finds a verdict only in a real boolean', () => {
    expect(verdictOf({ ready: true })).toEqual({ ok: true, label: 'Ready' });
    expect(verdictOf({ merged: false })).toEqual({ ok: false, label: 'Not merged' });
    expect(verdictOf({ ready: 'yes' })).toBeUndefined();
    expect(verdictOf('text')).toBeUndefined();
  });
  it('picks a telling line', () => {
    expect(outcomeLine({ sha: 'abc123', checks: 'All ran:\n- pnpm test', fixed: 'Fixed two bugs' })).toBe('Fixed two bugs');
    expect(outcomeLine({ checks: 'All ran:\n- pnpm test' })).toBe('pnpm test');
    expect(outcomeLine({ findings: [] })).toBe('No findings');
    expect(outcomeLine({ open_issues: [1, 2] })).toBe('2 open issues');
    expect(outcomeLine(null)).toBeUndefined();
  });
});
