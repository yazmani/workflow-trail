import { appendFileSync, writeFileSync } from 'node:fs';
import * as path from 'node:path';
import { describe, expect, it } from 'vitest';
import { editCounts, errorSummary, TranscriptFollower, unframePrompt } from '../src/core/transcript';
import type { StepItem } from '../src/shared/types';
import { lines, narration, noise, tempDir, toolCall, toolResult, userPrompt } from './fixture';

const fileWith = (text: string): string => {
  const file = path.join(tempDir(), 'agent-a.jsonl');
  writeFileSync(file, text);
  return file;
};
const steps = (f: TranscriptFollower): StepItem[] => f.trace('r', 'a', undefined).items.filter((i): i is StepItem => i.t === 'step');

describe('TranscriptFollower', () => {
  it('pairs each tool call with its result, in order, and ignores request and attachment noise', async () => {
    const f = new TranscriptFollower(fileWith(lines(
      ...noise(),
      userPrompt('Do the thing'),
      narration('Starting now.', 1),
      toolCall('t1', 'Bash', { command: 'pnpm test', description: 'Run the tests' }, 2),
      toolResult('t1', 'all good', 5),
      toolCall('t2', 'Read', { file_path: '/repo/src/a.ts' }, 6),
      toolResult('t2', 'nope', 7, true),
      toolCall('t3', 'Edit', { file_path: '/repo/src/a.ts', old_string: 'a', new_string: 'b' }, 8),
    )));
    await f.pull();
    const trace = f.trace('r', 'a', undefined);
    expect(trace.prompt).toBe('Do the thing');
    expect(trace.items.map((i) => i.t)).toEqual(['text', 'step', 'step', 'step']);
    const [bash, read, edit] = steps(f);
    expect(bash).toMatchObject({ title: 'Run the tests', sub: 'pnpm test', kind: 'command', state: 'ok', ms: 3000 });
    expect(read).toMatchObject({ title: 'Read a.ts', sub: 'src/a.ts', path: '/repo/src/a.ts', state: 'error', error: 'nope' });
    expect(edit).toMatchObject({ kind: 'edit', state: 'open' });
    expect(f.openStep?.id).toBe('t3');
    expect(f.tally()).toEqual({ command: 1, read: 1, edit: 1 });
  });

  it('counts a message split across several lines once', async () => {
    const f = new TranscriptFollower(fileWith(lines(
      toolCall('t1', 'Bash', { command: 'a' }, 1, 'same', 40),
      toolCall('t2', 'Bash', { command: 'b' }, 1, 'same', 40),
      toolCall('t3', 'Bash', { command: 'c' }, 2, 'other', 5),
    )));
    await f.pull();
    expect(f.outTokens).toBe(45);
    expect(f.contextTokens).toBe(112);
  });

  it('folds appended lines once when two pulls overlap', async () => {
    const file = fileWith(lines(userPrompt('Go'), toolCall('t1', 'Bash', { command: 'a' }, 1), toolResult('t1', 'done', 2)));
    const f = new TranscriptFollower(file);
    await f.pull();
    appendFileSync(file, lines(toolCall('t2', 'Bash', { command: 'b' }, 3), toolResult('t2', 'done', 4)));
    const pulled = await Promise.all([f.pull(), f.pull()]);
    expect(pulled).toContain(true);
    expect(steps(f).map((s) => s.id)).toEqual(['t1', 't2']);
    expect(f.tally()).toEqual({ command: 2 });
  });

  it('ends up the same when read in pieces, including a half-written last line', async () => {
    const all = [
      userPrompt('Go'),
      toolCall('t1', 'Bash', { command: 'a' }, 1),
      toolResult('t1', 'done', 2),
      toolCall('t2', 'Write', { file_path: '/repo/b.ts', content: 'x' }, 3),
      toolResult('t2', 'ok', 4),
    ];
    const whole = new TranscriptFollower(fileWith(lines(...all)));
    await whole.pull();

    const text = lines(...all);
    const cut = text.indexOf('"t2"') + 3;
    const file = fileWith(text.slice(0, cut));
    const pieces = new TranscriptFollower(file);
    await pieces.pull();
    expect(steps(pieces).map((s) => s.id)).toEqual(['t1']);
    appendFileSync(file, text.slice(cut));
    expect(await pieces.pull()).toBe(true);
    expect(await pieces.pull()).toBe(false);

    const strip = (f: TranscriptFollower) => ({ ...f.trace('r', 'a', undefined), version: 0 });
    expect(strip(pieces)).toEqual(strip(whole));
    expect(pieces.outTokens).toBe(whole.outTokens);
  });

  it('starts over when the file is replaced by a shorter one', async () => {
    const file = fileWith(lines(userPrompt('Old'), toolCall('t1', 'Bash', { command: 'a' }, 1)));
    const f = new TranscriptFollower(file);
    await f.pull();
    writeFileSync(file, lines(userPrompt('New')));
    await f.pull();
    expect(f.prompt).toBe('New');
    expect(steps(f)).toEqual([]);
  });

  it('reads a step back from disk, keeping safe images and dropping others', async () => {
    const f = new TranscriptFollower(fileWith(lines(
      toolCall('t1', 'mcp__chrome-devtools__take_screenshot', { pageId: 1 }, 1),
      toolResult('t1', [
        { type: 'text', text: 'captured' },
        { type: 'image', source: { media_type: 'image/png', data: 'QUJD' } },
        { type: 'image', source: { media_type: 'image/svg+xml', data: 'PHN2Zz4=' } },
      ], 2),
    )));
    await f.pull();
    const detail = await f.detail('t1');
    expect(detail.input).toEqual({ pageId: 1 });
    expect(detail.output).toBe('captured');
    expect(detail.images).toEqual([{ mime: 'image/png', data: 'QUJD' }]);
    expect((await f.detail('unknown')).missing).toBe(true);
  });

  it('gives each call on the lane its duration and state, and counts failures', async () => {
    const f = new TranscriptFollower(fileWith(lines(
      toolCall('t1', 'Bash', { command: 'a', description: 'Build it' }, 1),
      toolResult('t1', 'boom', 4, true),
      toolCall('t2', 'Edit', { file_path: '/repo/a.ts', old_string: 'x\ny\nz', new_string: 'x\nQ\nR\nz' }, 5),
    )));
    await f.pull();
    expect(f.marks()).toEqual([
      expect.objectContaining({ id: 't1', kind: 'command', state: 'error', ms: 3000, label: 'Build it' }),
      expect.objectContaining({ id: 't2', kind: 'edit', state: 'open', ms: undefined }),
    ]);
    expect(f.failedCalls).toBe(1);
    expect(steps(f)[1]).toMatchObject({ added: 2, removed: 1 });
  });

  it('keeps open, failed and long calls when thinning a very long agent', async () => {
    const events: string[] = [];
    for (let i = 0; i < 2000; i++) {
      events.push(toolCall(`t${i}`, 'Read', { file_path: '/a' }, i));
      if (i === 700) events.push(toolResult(`t${i}`, 'nope', i, true));
      else if (i === 900) events.push(toolResult(`t${i}`, 'ok', i + 0.9));
      else if (i < 1999) events.push(toolResult(`t${i}`, 'ok', i));
    }
    const f = new TranscriptFollower(fileWith(lines(...events)));
    await f.pull();
    const marks = f.marks();
    expect(marks.length).toBeLessThanOrEqual(400);
    const ids = marks.map((m) => m.id);
    expect(ids).toEqual(expect.arrayContaining(['t700', 't900', 't1999']));
  });

  it('survives lines that are not JSON or a missing file', async () => {
    const f = new TranscriptFollower(fileWith('not json\n{"type":"user"}\n[1,2]\n'));
    await f.pull();
    expect(steps(f)).toEqual([]);
    expect(await new TranscriptFollower('/no/such/file').pull()).toBe(false);
  });
});

describe('errorSummary', () => {
  it('skips the exit code line to the message, and keeps the code', () => {
    expect(errorSummary('Exit code 101\n\nerror[E0433]: failed to resolve\nmore')).toEqual({ error: 'error[E0433]: failed to resolve', exit: 101 });
    expect(errorSummary('File does not exist.')).toEqual({ error: 'File does not exist.', exit: undefined });
    expect(errorSummary('Exit code 1')).toEqual({ error: 'Exit code 1', exit: 1 });
  });
});

describe('editCounts', () => {
  it('counts only the lines that differ', () => {
    expect(editCounts('a\nb\nc', 'a\nX\nc')).toEqual({ added: 1, removed: 1 });
    expect(editCounts('a', 'a\nb')).toEqual({ added: 1, removed: 0 });
    expect(editCounts('a\na', 'a')).toEqual({ added: 0, removed: 1 });
  });
});

describe('unframePrompt', () => {
  it('removes the harness framing and its indent', () => {
    const framed = '[Workflow harness — computed task] Words. The computed task text follows:\n  Line one\n    Line two';
    expect(unframePrompt(framed)).toBe('Line one\n  Line two');
  });
  it('leaves ordinary prompts alone', () => {
    expect(unframePrompt('Just do it\n  indented')).toBe('Just do it\n  indented');
  });
});
