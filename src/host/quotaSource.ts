import { execFile } from 'node:child_process';
import { promises as fs } from 'node:fs';
import * as path from 'node:path';
import type { QuotaProblem } from '../core/quota';

/**
 * Asks Anthropic for the plan usage Claude Code shows in /usage, with the sign-in Claude Code already has.
 * The token is read fresh each time and never stored, logged or refreshed here: Claude Code renews it itself.
 */

const USAGE_URL = 'https://api.anthropic.com/api/oauth/usage';
const KEYCHAIN_SERVICE = 'Claude Code-credentials';
const TIMEOUT_MS = 12_000;

export type UsageResult = { ok: true; payload: unknown } | { ok: false; problem: QuotaProblem };

interface Credentials {
  token: string;
  expiresAt?: number;
}

function run(file: string, args: string[], input?: string): Promise<{ code: number; out: string }> {
  return new Promise((resolve) => {
    const child = execFile(file, args, { timeout: TIMEOUT_MS, maxBuffer: 4 * 1024 * 1024, encoding: 'utf8' }, (error, stdout) => {
      const code = error ? (typeof (error as { code?: unknown }).code === 'number' ? ((error as { code: number }).code) : 1) : 0;
      resolve({ code, out: stdout ?? '' });
    });
    if (input !== undefined) child.stdin?.end(input);
  });
}

function parseCredentials(text: string): Credentials | undefined {
  try {
    const oauth = (JSON.parse(text) as { claudeAiOauth?: { accessToken?: unknown; expiresAt?: unknown } }).claudeAiOauth;
    if (typeof oauth?.accessToken !== 'string' || !oauth.accessToken) return undefined;
    return { token: oauth.accessToken, expiresAt: typeof oauth.expiresAt === 'number' ? oauth.expiresAt : undefined };
  } catch {
    return undefined;
  }
}

async function readCredentials(claudeDir: string): Promise<Credentials | undefined> {
  // Claude Code keeps the sign-in in a file on Linux and Windows, and in the login Keychain on macOS.
  try {
    const fromFile = parseCredentials(await fs.readFile(path.join(claudeDir, '.credentials.json'), 'utf8'));
    if (fromFile) return fromFile;
  } catch {
    // No file: normal on macOS.
  }
  if (process.platform !== 'darwin') return undefined;
  const { code, out } = await run('/usr/bin/security', ['find-generic-password', '-s', KEYCHAIN_SERVICE, '-w']);
  return code === 0 ? parseCredentials(out.trim()) : undefined;
}

interface Answer {
  status: number;
  body: string;
}

async function viaFetch(token: string): Promise<Answer> {
  const response = await fetch(USAGE_URL, {
    headers: { Authorization: `Bearer ${token}`, 'anthropic-beta': 'oauth-2025-04-20', 'Content-Type': 'application/json' },
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  return { status: response.status, body: await response.text() };
}

/** Some networks turn away Node's TLS handshake; curl gets through. Headers go through stdin, so the token never shows in a process list. */
async function viaCurl(token: string): Promise<Answer> {
  const headers = [`Authorization: Bearer ${token}`, 'anthropic-beta: oauth-2025-04-20', 'Content-Type: application/json'].join('\n');
  const { code, out } = await run('curl', ['-sS', '--max-time', String(TIMEOUT_MS / 1000), '-H', '@-', '-w', '\n%{http_code}', USAGE_URL], `${headers}\n`);
  if (code !== 0) throw new Error('curl failed');
  const at = out.lastIndexOf('\n');
  return { status: Number(out.slice(at + 1)) || 0, body: out.slice(0, at) };
}

let preferCurl = false;

export async function fetchUsage(claudeDir: string): Promise<UsageResult> {
  const credentials = await readCredentials(claudeDir);
  if (!credentials) return { ok: false, problem: 'signed-out' };
  if (credentials.expiresAt && credentials.expiresAt < Date.now()) return { ok: false, problem: 'expired' };
  let answer: Answer;
  try {
    answer = preferCurl ? await viaCurl(credentials.token) : await viaFetch(credentials.token);
    if (!preferCurl && answer.status === 403 && answer.body.includes('Request not allowed')) {
      preferCurl = true;
      answer = await viaCurl(credentials.token);
    }
  } catch {
    if (preferCurl) return { ok: false, problem: 'network' };
    try {
      answer = await viaCurl(credentials.token);
      preferCurl = true;
    } catch {
      return { ok: false, problem: 'network' };
    }
  }
  if (answer.status === 401) return { ok: false, problem: 'expired' };
  if (answer.status === 403) return { ok: false, problem: 'denied' };
  if (answer.status === 429) return { ok: false, problem: 'rate-limited' };
  if (answer.status !== 200) return { ok: false, problem: answer.status >= 500 || answer.status === 0 ? 'network' : 'unexpected' };
  try {
    return { ok: true, payload: JSON.parse(answer.body) };
  } catch {
    return { ok: false, problem: 'unexpected' };
  }
}
