/** A view or trace the panel skips as unchanged really must be unchanged: every input that moves has to show. */
import { appendFileSync, writeFileSync } from 'node:fs';
import * as path from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { Reader } from '../src/core/reader';
import { TranscriptFollower } from '../src/core/transcript';
import { agentTime } from '../src/shared/agentTime';
import type { AgentSummary, RunView } from '../src/shared/types';
import { lines, registerSession, T0, tempDir, toolCall, toolResult, userPrompt, writeRun } from './fixture';

const agentOf = (run: RunView | undefined, id: string): AgentSummary | undefined => run?.phases.flatMap((p) => p.agents).find((a) => a.id === id);

describe('refreshing a live run', () => {
  let dir: string;
  let runDir: string;
  let reader: Reader;

  beforeEach(() => {
    dir = tempDir();
    registerSession(dir, process.pid);
    writeRun(dir, {
      id: 'wf_live',
      journal: [{ type: 'started', key: 'k1', agentId: 'a1', phase: 'Build' }],
      transcripts: { a1: lines(userPrompt('Go'), toolCall('t1', 'Bash', { command: 'one' }, 1), toolResult('t1', 'ok', 2)) },
    });
    runDir = path.join(dir, 'projects', '-repo', 'session-1', 'subagents', 'workflows', 'wf_live');
    reader = new Reader(dir);
  });

  it('shows a call that a trace request read first', async () => {
    const first = await reader.view('wf_live');
    appendFileSync(path.join(runDir, 'agent-a1.jsonl'), lines(toolCall('t2', 'Bash', { command: 'two' }, 3)));
    await reader.trace('wf_live', 'a1');
    const second = await reader.view('wf_live');
    expect(second?.toolCalls).toBe(2);
    expect(second?.rev).not.toBe(first?.rev);
    expect(await reader.view('wf_live')).toBe(second);
  });

  it('shows agent details and a run name that arrive after the view was built', async () => {
    await reader.view('wf_live');
    writeFileSync(path.join(runDir, 'agent-a1.meta.json'), JSON.stringify({ description: 'Build the thing' }));
    expect(agentOf(await reader.view('wf_live'), 'a1')?.label).toBe('Build the thing');
    appendFileSync(
      path.join(dir, 'projects', '-repo', 'session-1.jsonl'),
      `${JSON.stringify({ toolUseResult: { runId: 'wf_live', workflowName: 'ship-it' } })}\n`,
    );
    expect((await reader.view('wf_live'))?.name).toBe('ship-it');
  });

  it('never gives two different views the same revision', async () => {
    await reader.view('wf_live');
    appendFileSync(path.join(runDir, 'agent-a1.jsonl'), lines(toolCall('t2', 'Bash', { command: 'two' }, 3)));
    // A panel tick and a report copy overlap: the copy waits while the tick finishes, and the run grows in between.
    let release: () => void = () => undefined;
    const held = new Promise<void>((resolve) => (release = resolve));
    const pull = TranscriptFollower.prototype.pull;
    let pulls = 0;
    const spy = vi.spyOn(TranscriptFollower.prototype, 'pull').mockImplementation(async function (this: TranscriptFollower) {
      if (++pulls === 2) await held;
      return pull.call(this);
    });
    try {
      const both = [reader.view('wf_live'), reader.view('wf_live')];
      const first = (await Promise.race(both))!;
      appendFileSync(path.join(runDir, 'agent-a1.jsonl'), lines(toolCall('t3', 'Bash', { command: 'three' }, 4)));
      release();
      const second = (await Promise.all(both)).find((run) => run !== first)!;
      expect([first.toolCalls, second.toolCalls]).toEqual([2, 3]);
      expect(second.rev).not.toBe(first.rev);
    } finally {
      spy.mockRestore();
    }
  });

  it('does not reuse a revision after a view was dropped to make room', async () => {
    const first = await reader.view('wf_live');
    for (let i = 0; i < 8; i++) {
      writeRun(dir, { id: `wf_other${i}`, journal: [{ type: 'started', key: 'k', agentId: 'b' }] });
      await reader.view(`wf_other${i}`);
    }
    appendFileSync(path.join(runDir, 'agent-a1.jsonl'), lines(toolCall('t2', 'Bash', { command: 'two' }, 3)));
    expect((await reader.view('wf_live'))?.rev).not.toBe(first?.rev);
  });

  it('gives a trace a new version when its result arrives after its last transcript line', async () => {
    await reader.view('wf_live');
    const before = await reader.trace('wf_live', 'a1');
    appendFileSync(path.join(runDir, 'journal.jsonl'), `${JSON.stringify({ type: 'result', key: 'k1', agentId: 'a1', result: 'Done' })}\n`);
    const after = await reader.trace('wf_live', 'a1');
    expect(after?.result).toBe('Done');
    expect(after?.version).not.toBe(before?.version);
    expect((await reader.trace('wf_live', 'a1'))?.version).toBe(after?.version);
  });
});

describe('agentTime', () => {
  const agent = (over: Partial<AgentSummary>): AgentSummary => ({ id: 'a', status: 'done', startedAt: T0, endedAt: T0 + 10_000, ...over }) as AgentSummary;

  it('keeps counting a working agent as time passes, though its view has not changed', () => {
    const agents = [agent({}), agent({ id: 'b', status: 'running', startedAt: T0 + 5_000, endedAt: undefined })];
    expect(agentTime(agents, T0 + 20_000)).toEqual({ agentMs: 25_000, activeMs: 20_000, peakParallel: 2, retriedMs: 0 });
    expect(agentTime(agents, T0 + 80_000)).toEqual({ agentMs: 85_000, activeMs: 80_000, peakParallel: 2, retriedMs: 0 });
  });
});
