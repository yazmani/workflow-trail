import { writeFileSync } from 'node:fs';
import * as path from 'node:path';
import { describe, expect, it } from 'vitest';
import { messageCost, normalizeModel, priceFor } from '../src/core/cost';
import { Reader } from '../src/core/reader';
import { reportMarkdown } from '../src/core/report';
import { TranscriptFollower } from '../src/core/transcript';
import type { RunView } from '../src/shared/types';
import { T0, iso, lines, tempDir, writeRun } from './fixture';

const M = 1_000_000;

describe('pricing', () => {
  it('strips dated ids and context suffixes', () => {
    expect(normalizeModel('claude-sonnet-4-5-20250929')).toBe('claude-sonnet-4-5');
    expect(normalizeModel('claude-opus-5[1m]')).toBe('claude-opus-5');
    expect(normalizeModel('Claude-Opus-4-5')).toBe('claude-opus-4-5');
  });

  it('prices dated ids through their family', () => {
    expect(priceFor('claude-sonnet-4-5-20250929')).toEqual({ input: 3, output: 15 });
    // Retired models normalize to keys without the trailing zero or reordered family.
    expect(priceFor('claude-sonnet-4-20250514')).toEqual({ input: 3, output: 15 });
    expect(priceFor('claude-opus-4-20250514')).toEqual({ input: 15, output: 75 });
    expect(priceFor('claude-3-7-sonnet-20250219')).toEqual({ input: 3, output: 15 });
    expect(priceFor('claude-3-sonnet-20240229')).toEqual({ input: 3, output: 15 });
    expect(priceFor('gpt-4')).toBeUndefined();
    expect(priceFor(undefined)).toBeUndefined();
  });

  it('prices input, output and cache tokens per million', () => {
    // Sonnet 5.5: $2 in, $10 out, $0.10 cache reads, writes at 1.25× input = $2.50.
    expect(messageCost('claude-sonnet-5-5', { input: M, cacheRead: M, cacheCreation5m: M, cacheCreation1h: 0, output: M })).toBeCloseTo(14.6, 10);
  });

  it('falls back to 0.1× input for reads and 1.25× for writes when a model has no listed price', () => {
    // Haiku 4.5: $1 in, $5 out; reads 0.1, writes 1.25.
    expect(messageCost('claude-haiku-4-5', { input: M, cacheRead: M, cacheCreation5m: 0, cacheCreation1h: 0, output: 100_000 })).toBeCloseTo(1.6, 10);
  });

  it('prices cache reads at the rate a model lists, not the default fraction', () => {
    // Fable 5.1: $10 in, reads $0.25 — the 0.1× default would charge $1, four times too much.
    expect(messageCost('claude-fable-5-1', { input: M, cacheRead: M, cacheCreation5m: 0, cacheCreation1h: 0, output: 0 })).toBeCloseTo(10.25, 10);
    // Fable 5 and Mythos 5 list reads at $1, the full 0.1× of their input rate.
    expect(messageCost('claude-mythos-5', { input: M, cacheRead: M, cacheCreation5m: 0, cacheCreation1h: 0, output: 0 })).toBeCloseTo(11, 10);
  });

  it('prices cache writes at the rate their duration lists', () => {
    // Haiku 4.5: $1 in — 5-minute writes cost 1.25×, 1-hour writes 2×.
    expect(messageCost('claude-haiku-4-5', { input: 0, cacheRead: 0, cacheCreation5m: M, cacheCreation1h: 0, output: 0 })).toBeCloseTo(1.25, 10);
    expect(messageCost('claude-haiku-4-5', { input: 0, cacheRead: 0, cacheCreation5m: 0, cacheCreation1h: M, output: 0 })).toBeCloseTo(2, 10);
  });

  it('prices haiku 5.5 prompts above its threshold at the long-prompt rate', () => {
    // Haiku 5.5: $0.10 in / $0.50 out at 100K prompt tokens or fewer, $0.50 / $2.50 above.
    const short = { input: 100_000, cacheRead: 0, cacheCreation5m: 0, cacheCreation1h: 0, output: 0 };
    const long = { input: 200_000, cacheRead: 0, cacheCreation5m: 0, cacheCreation1h: 0, output: 0 };
    expect(messageCost('claude-haiku-5-5', short)).toBeCloseTo(0.01, 10);
    expect(messageCost('claude-haiku-5-5', long)).toBeCloseTo(0.1, 10);
  });

  it('prices nothing for a model it does not know', () => {
    expect(messageCost('gpt-4', { input: M, cacheRead: 0, cacheCreation5m: 0, cacheCreation1h: 0, output: M })).toBeUndefined();
    expect(messageCost(undefined, { input: M, cacheRead: 0, cacheCreation5m: 0, cacheCreation1h: 0, output: M })).toBeUndefined();
  });
});

describe('TranscriptFollower cost', () => {
  const assistant = (id: string, usage: Record<string, number>, model?: string, at = 0): string =>
    JSON.stringify({
      type: 'assistant',
      timestamp: iso(at),
      message: { id, role: 'assistant', content: [{ type: 'text', text: 'hi' }], ...(model ? { model } : {}), usage },
    });

  const fileWith = (text: string): string => {
    const file = path.join(tempDir(), 'agent-a.jsonl');
    writeFileSync(file, text);
    return file;
  };

  const haikuUsage = { input_tokens: M, output_tokens: 100_000, cache_read_input_tokens: M, cache_creation_input_tokens: 0 };

  it('estimates cost from the usage breakdown of each priced message', async () => {
    const f = new TranscriptFollower(fileWith(lines(assistant('m1', haikuUsage, 'claude-haiku-4-5'))));
    await f.pull();
    expect(f.costUsd).toBeCloseTo(1.6, 10);
  });

  it('counts a message split across several lines once', async () => {
    const f = new TranscriptFollower(fileWith(lines(
      assistant('m1', haikuUsage, 'claude-haiku-4-5', 0),
      assistant('m1', haikuUsage, 'claude-haiku-4-5', 1),
    )));
    await f.pull();
    expect(f.costUsd).toBeCloseTo(1.6, 10);
  });

  it('prices a message without its own model at the last one seen', async () => {
    const f = new TranscriptFollower(fileWith(lines(
      assistant('m1', haikuUsage, 'claude-haiku-4-5', 0),
      assistant('m2', haikuUsage, undefined, 1),
    )));
    await f.pull();
    expect(f.costUsd).toBeCloseTo(3.2, 10);
  });

  it('says nothing when no message names a priced model', async () => {
    const f = new TranscriptFollower(fileWith(lines(
      assistant('m1', haikuUsage, 'gpt-4', 0),
      assistant('m2', haikuUsage, undefined, 1),
    )));
    await f.pull();
    expect(f.costUsd).toBeUndefined();
  });

  it('marks the estimate partial when some usage is not priced', async () => {
    const f = new TranscriptFollower(fileWith(lines(
      assistant('m1', haikuUsage, 'claude-haiku-4-5', 0),
      assistant('m2', haikuUsage, 'gpt-4', 1),
    )));
    await f.pull();
    expect(f.costUsd).toBeCloseTo(1.6, 10);
    expect(f.costPartial).toBe(true);
  });

  it('says the estimate is whole when every message is priced', async () => {
    const f = new TranscriptFollower(fileWith(lines(assistant('m1', haikuUsage, 'claude-haiku-4-5'))));
    await f.pull();
    expect(f.costPartial).toBe(false);
  });

  const synthetic = (at: number): string =>
    JSON.stringify({
      type: 'assistant',
      timestamp: iso(at),
      message: {
        id: `syn-${at}`, role: 'assistant', model: '<synthetic>',
        content: [{ type: 'text', text: 'API Error: Your computer went to sleep mid-response.' }],
        usage: { input_tokens: 0, output_tokens: 0, cache_creation_input_tokens: 0, cache_read_input_tokens: 0, cache_creation: { ephemeral_5m_input_tokens: 0, ephemeral_1h_input_tokens: 0 } },
      },
    });

  it('skips harness-side synthetic notices: not usage, not partial, not the context', async () => {
    const f = new TranscriptFollower(fileWith(lines(
      assistant('m1', haikuUsage, 'claude-haiku-4-5', 0),
      synthetic(1),
    )));
    await f.pull();
    expect(f.costUsd).toBeCloseTo(1.6, 10);
    expect(f.costPartial).toBe(false);
    expect(f.outTokens).toBe(100_000);
    // A synthetic message's zero usage must not zero the agent's context.
    expect(f.contextTokens).toBe(2 * M + 100_000);
  });

  it('keeps pricing model-less messages after a synthetic notice', async () => {
    const f = new TranscriptFollower(fileWith(lines(
      assistant('m1', haikuUsage, 'claude-haiku-4-5', 0),
      synthetic(1),
      assistant('m2', haikuUsage, undefined, 2),
    )));
    await f.pull();
    expect(f.costUsd).toBeCloseTo(3.2, 10);
    expect(f.costPartial).toBe(false);
  });

  it('prices cache writes by the duration transcripts split them into', async () => {
    const f = new TranscriptFollower(fileWith(lines(JSON.stringify({
      type: 'assistant',
      timestamp: iso(0),
      message: {
        id: 'm1', role: 'assistant', model: 'claude-haiku-4-5', content: [],
        usage: { input_tokens: 0, output_tokens: 0, cache_read_input_tokens: 0, cache_creation_input_tokens: 300_000, cache_creation: { ephemeral_5m_input_tokens: 100_000, ephemeral_1h_input_tokens: 200_000 } },
      },
    }))));
    await f.pull();
    // 100k at 1.25× and 200k at 2× of the $1 input rate.
    expect(f.costUsd).toBeCloseTo(0.525, 10);
  });

  it('starts over when the file is replaced', async () => {
    const file = fileWith(lines(assistant('m1', haikuUsage, 'claude-haiku-4-5')));
    const f = new TranscriptFollower(file);
    await f.pull();
    writeFileSync(file, lines(assistant('m2', haikuUsage, 'claude-haiku-4-5')));
    await f.pull();
    expect(f.costUsd).toBeCloseTo(1.6, 10);
  });
});

describe('report cost', () => {
  const run = (over: Partial<RunView>): RunView => ({
    id: 'wf_r', name: 'ship-it', summary: '', project: 'app', status: 'completed', startedAt: T0, updatedAt: T0 + 120_000,
    agents: { total: 1, finished: 1, failed: 0, running: 0 },
    phases: [], logs: [], tally: {}, toolCalls: 3, failedCalls: 0, outTokens: 4200, scanning: false,
    insights: { toolMs: {}, agentMs: 0, activeMs: 0, peakParallel: 1, retriedAgents: 0, retriedMs: 0, slowest: [], files: [], failures: [] },
    ...over,
  });

  it('leaves the facts line alone when the model is not priced', () => {
    expect(reportMarkdown(run({}))).not.toContain('at API prices');
  });

  it('adds the estimate to the facts line when the run has a cost', () => {
    expect(reportMarkdown(run({ costUsd: 0.42 }))).toContain('≈ $0.42 at API prices');
  });

  it('marks the estimate as a floor when some usage is not priced', () => {
    expect(reportMarkdown(run({ costUsd: 0.42, costPartial: true }))).toContain('≈ $0.42+ at API prices');
  });
});

describe('run cost coverage', () => {
  const assistant = (id: string, model?: string): string =>
    JSON.stringify({
      type: 'assistant',
      timestamp: iso(0),
      message: { id, role: 'assistant', content: [{ type: 'text', text: 'hi' }], ...(model ? { model } : {}), usage: { input_tokens: M, output_tokens: 100_000, cache_read_input_tokens: M, cache_creation_input_tokens: 0 } },
    });

  it('sums the priced agents and says the run is partial', async () => {
    const dir = tempDir();
    writeRun(dir, {
      id: 'wf_cost',
      journal: [
        { type: 'started', key: 'k1', agentId: 'known', label: 'Known', phase: 'Build' },
        { type: 'started', key: 'k2', agentId: 'unknown', label: 'Unknown', phase: 'Build' },
        { type: 'result', key: 'k1', agentId: 'known', result: 'Done' },
        { type: 'result', key: 'k2', agentId: 'unknown', result: 'Done' },
      ],
      transcripts: { known: lines(assistant('m1', 'claude-haiku-4-5')), unknown: lines(assistant('m2', 'gpt-4')) },
      state: { workflowName: 'cost', status: 'completed', startTime: T0, durationMs: 1000, timestamp: new Date(T0 + 1000).toISOString(), phases: [{ title: 'Build' }] },
    });
    const run = await new Reader(dir).view('wf_cost');
    expect(run?.costUsd).toBeCloseTo(1.6, 10);
    expect(run?.costPartial).toBe(true);
    const agents = Object.fromEntries((run?.phases[0]?.agents ?? []).map((a) => [a.id, a]));
    expect(agents['known']?.costPartial).toBeUndefined();
    expect(agents['unknown']?.costUsd).toBeUndefined();
    expect(agents['unknown']?.costPartial).toBe(true);
  });
});
