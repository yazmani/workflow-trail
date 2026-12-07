/**
 * A run big enough that the old per-tick work shows up: 30 agents, 4,500 tool calls, a 61-entry journal.
 * These guard the two things that keep a live panel cheap: the journal is read only as it grows, and a
 * view whose inputs have not moved is handed back untouched so the panel sends nothing.
 */
import { appendFileSync } from 'node:fs';
import * as path from 'node:path';
import { describe, expect, it } from 'vitest';
import { Reader } from '../src/core/reader';
import type { RunView } from '../src/shared/types';
import { lines, T0, tempDir, toolCall, toolResult, userPrompt, writeRun } from './fixture';

const AGENTS = 30;
const CALLS_PER_AGENT = 150;

/** Generous ceilings so the test measures regressions in shape, not in machine speed. */
const FIRST_VIEW_MS = 15_000;
const STEADY_VIEW_MS = 2_000;

const millis = (start: bigint): number => Number(process.hrtime.bigint() - start) / 1_000_000;

function agentTranscript(id: string): string {
  const out = [userPrompt(`Work on ${id}`)];
  for (let i = 0; i < CALLS_PER_AGENT; i++) {
    out.push(toolCall(`${id}-t${i}`, 'Bash', { command: `step ${i}` }, i * 2));
    out.push(toolResult(`${id}-t${i}`, `output ${i}`, i * 2 + 1));
  }
  return lines(...out);
}

function writeBigRun(dir: string): void {
  writeRun(dir, {
    id: 'wf_big',
    journal: [
      { type: 'launched' },
      ...Array.from({ length: AGENTS }, (_, i) => ({ type: 'started', key: `k${i}`, agentId: `a${i}`, label: `agent ${i}`, phase: 'Build' })),
      ...Array.from({ length: AGENTS }, (_, i) => ({ type: 'result', key: `k${i}`, agentId: `a${i}`, result: 'Done cleanly' })),
    ],
    transcripts: Object.fromEntries(Array.from({ length: AGENTS }, (_, i) => [`a${i}`, agentTranscript(`a${i}`)])),
    state: {
      workflowName: 'big',
      status: 'completed',
      startTime: T0,
      durationMs: AGENTS * CALLS_PER_AGENT * 2_000,
      timestamp: new Date(T0 + AGENTS * CALLS_PER_AGENT * 2_000).toISOString(),
      phases: [{ title: 'Build' }],
      workflowProgress: Array.from({ length: AGENTS }, (_, i) => ({
        type: 'workflow_agent',
        agentId: `a${i}`,
        state: 'done',
        startedAt: T0 + i * 1_000,
        lastProgressAt: T0 + i * 1_000 + 5_000,
      })),
    },
  });
}

describe('a big run stays cheap to re-read', () => {
  const runDir = (dir: string): string => path.join(dir, 'projects', '-repo', 'session-1', 'subagents', 'workflows', 'wf_big');

  it('builds the first view, then hands back the same one until something moves', async () => {
    const dir = tempDir();
    writeBigRun(dir);
    const reader = new Reader(dir);

    const first = await reader.view('wf_big');
    expect(first?.phases[0]?.agents).toHaveLength(AGENTS);
    expect(first?.toolCalls).toBe(AGENTS * CALLS_PER_AGENT);
    expect(first?.rev).toBe(1);

    // Nothing has changed: the same object comes back, with the same revision, and no progress is emitted.
    let emitted = 0;
    const start = process.hrtime.bigint();
    const steady = await reader.view('wf_big', () => emitted++);
    const steadyMs = millis(start);
    expect(steady).toBe(first);
    expect(emitted).toBe(0);
    expect(steadyMs).toBeLessThan(STEADY_VIEW_MS);

    // A call appended to one transcript moves the view; the journal is untouched.
    appendFileSync(path.join(runDir(dir), 'agent-a3.jsonl'), lines(toolCall('a3-x', 'Bash', { command: 'more' }, 1_000), toolResult('a3-x', 'ok', 1_001)));
    const grown = await reader.view('wf_big');
    expect(grown?.rev).toBe(2);
    expect(grown).not.toBe(first);
    expect(grown?.toolCalls).toBe(AGENTS * CALLS_PER_AGENT + 1);

    // A journal entry alone also moves it.
    appendFileSync(path.join(runDir(dir), 'journal.jsonl'), `${JSON.stringify({ type: 'started', key: 'k99', agentId: 'a99', label: 'agent 99', phase: 'Build' })}\n`);
    const journaled = await reader.view('wf_big');
    expect(journaled?.rev).toBe(3);
    expect(journaled?.phases[0]?.agents.map((a) => a.id)).toContain('a99');
  });

  it('reads the journal incrementally: a late append is parsed on its own', async () => {
    const dir = tempDir();
    writeBigRun(dir);
    const reader = new Reader(dir);
    const before = await reader.view('wf_big');
    expect(before?.rev).toBe(1);
    // A half-written line is picked up whole on the next read.
    appendFileSync(path.join(runDir(dir), 'journal.jsonl'), `${JSON.stringify({ type: 'started', key: 'k98', agentId: 'a98', phase: 'Build' })}\n{"type":"started","ke`);
    const partial = await reader.view('wf_big');
    expect(partial?.rev).toBe(2);
    appendFileSync(path.join(runDir(dir), 'journal.jsonl'), `y":"k98","agentId":"a98","phase":"Build"}\n`);
    const whole = await reader.view('wf_big');
    expect(whole?.rev).toBe(3);
    expect(whole?.phases[0]?.agents.map((a) => a.id)).toContain('a98');
  });

  it('builds a big first view within a generous budget', async () => {
    const dir = tempDir();
    writeBigRun(dir);
    const reader = new Reader(dir);
    const start = process.hrtime.bigint();
    const run: RunView | undefined = await reader.view('wf_big');
    const ms = millis(start);
    console.info(`first view of a ${AGENTS * CALLS_PER_AGENT}-call run took ${ms.toFixed(0)}ms`);
    expect(run?.toolCalls).toBe(AGENTS * CALLS_PER_AGENT);
    expect(ms).toBeLessThan(FIRST_VIEW_MS);
  });
});