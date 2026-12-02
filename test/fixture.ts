import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import * as path from 'node:path';

export const T0 = Date.parse('2026-11-01T10:00:00.000Z');
export const iso = (offsetSeconds: number): string => new Date(T0 + offsetSeconds * 1000).toISOString();

export const userPrompt = (text: string, at = 0): string =>
  JSON.stringify({ type: 'user', timestamp: iso(at), cwd: '/repo', message: { role: 'user', content: text } });

export const toolCall = (id: string, name: string, input: unknown, at: number, messageId = `msg-${id}`, outputTokens = 10): string =>
  JSON.stringify({
    type: 'assistant',
    timestamp: iso(at),
    message: {
      id: messageId,
      role: 'assistant',
      content: [{ type: 'tool_use', id, name, input }],
      usage: { input_tokens: 2, output_tokens: outputTokens, cache_read_input_tokens: 100, cache_creation_input_tokens: 5 },
    },
  });

export const toolResult = (id: string, content: unknown, at: number, isError = false): string =>
  JSON.stringify({
    type: 'user',
    timestamp: iso(at),
    message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content, is_error: isError }] },
  });

export const narration = (text: string, at: number): string =>
  JSON.stringify({ type: 'assistant', timestamp: iso(at), message: { id: `msg-t${at}`, role: 'assistant', content: [{ type: 'text', text }] } });

export const noise = (): string[] => [
  JSON.stringify({ type: 'api-request-blob', hash: 'x', message: { content: 'ignored' } }),
  JSON.stringify({ parentUuid: null, isSidechain: true, attachment: { type: 'hook' }, type: 'attachment', timestamp: iso(0) }),
];

export const lines = (...items: string[]): string => `${items.join('\n')}\n`;

export function tempDir(): string {
  return mkdtempSync(path.join(tmpdir(), 'workflow-trail-'));
}

export interface FixtureRun {
  id: string;
  session?: string;
  journal: unknown[];
  transcripts?: Record<string, string>;
  metas?: Record<string, unknown>;
  state?: unknown;
  script?: string;
}

export function writeRun(claudeDir: string, run: FixtureRun): void {
  const session = run.session ?? 'session-1';
  const sessionDir = path.join(claudeDir, 'projects', '-repo', session);
  const dir = path.join(sessionDir, 'subagents', 'workflows', run.id);
  mkdirSync(dir, { recursive: true });
  mkdirSync(path.join(sessionDir, 'workflows', 'scripts'), { recursive: true });
  writeFileSync(path.join(claudeDir, 'projects', '-repo', `${session}.jsonl`), `${JSON.stringify({ type: 'user', cwd: '/home/me/my-project' })}\n`);
  writeFileSync(path.join(dir, 'journal.jsonl'), lines(...run.journal.map((j) => JSON.stringify(j))));
  for (const [id, text] of Object.entries(run.transcripts ?? {})) writeFileSync(path.join(dir, `agent-${id}.jsonl`), text);
  for (const [id, meta] of Object.entries(run.metas ?? {})) writeFileSync(path.join(dir, `agent-${id}.meta.json`), JSON.stringify(meta));
  if (run.state) writeFileSync(path.join(sessionDir, 'workflows', `${run.id}.json`), JSON.stringify(run.state));
  if (run.script) writeFileSync(path.join(sessionDir, 'workflows', 'scripts', `name-${run.id}.js`), run.script);
}

export function registerSession(claudeDir: string, pid: number, sessionId = 'session-1'): void {
  mkdirSync(path.join(claudeDir, 'sessions'), { recursive: true });
  writeFileSync(path.join(claudeDir, 'sessions', `${pid}.json`), JSON.stringify({ pid, sessionId }));
}
