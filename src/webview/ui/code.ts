import { baseName } from '../../shared/paths';
import { createLowlight } from 'lowlight';
import type { CommandReads, FileRead } from '../../core/tools';
import bash from 'highlight.js/lib/languages/bash';
import c from 'highlight.js/lib/languages/c';
import cpp from 'highlight.js/lib/languages/cpp';
import csharp from 'highlight.js/lib/languages/csharp';
import css from 'highlight.js/lib/languages/css';
import dockerfile from 'highlight.js/lib/languages/dockerfile';
import go from 'highlight.js/lib/languages/go';
import ini from 'highlight.js/lib/languages/ini';
import java from 'highlight.js/lib/languages/java';
import javascript from 'highlight.js/lib/languages/javascript';
import json from 'highlight.js/lib/languages/json';
import kotlin from 'highlight.js/lib/languages/kotlin';
import makefile from 'highlight.js/lib/languages/makefile';
import markdown from 'highlight.js/lib/languages/markdown';
import php from 'highlight.js/lib/languages/php';
import python from 'highlight.js/lib/languages/python';
import ruby from 'highlight.js/lib/languages/ruby';
import rust from 'highlight.js/lib/languages/rust';
import scss from 'highlight.js/lib/languages/scss';
import sql from 'highlight.js/lib/languages/sql';
import swift from 'highlight.js/lib/languages/swift';
import typescript from 'highlight.js/lib/languages/typescript';
import xml from 'highlight.js/lib/languages/xml';
import yaml from 'highlight.js/lib/languages/yaml';

const lowlight = createLowlight({
  bash, c, cpp, csharp, css, dockerfile, go, ini, java, javascript, json, kotlin, makefile, markdown, php, python, ruby, rust, scss, sql, swift, typescript, xml, yaml,
});

const BY_EXTENSION: Record<string, string> = {
  ts: 'typescript', tsx: 'typescript', mts: 'typescript', cts: 'typescript',
  js: 'javascript', jsx: 'javascript', mjs: 'javascript', cjs: 'javascript',
  rs: 'rust', py: 'python', go: 'go', rb: 'ruby', php: 'php', java: 'java', kt: 'kotlin', kts: 'kotlin', swift: 'swift',
  c: 'c', h: 'c', cc: 'cpp', cpp: 'cpp', hpp: 'cpp', cs: 'csharp',
  json: 'json', jsonc: 'json', yml: 'yaml', yaml: 'yaml', toml: 'ini', ini: 'ini', cfg: 'ini', env: 'bash',
  sh: 'bash', bash: 'bash', zsh: 'bash', css: 'css', scss: 'scss', html: 'xml', xml: 'xml', svg: 'xml', vue: 'xml',
  md: 'markdown', mdx: 'markdown', sql: 'sql',
};
const BY_NAME: Record<string, string> = { dockerfile: 'dockerfile', makefile: 'makefile', '.env': 'bash', 'cargo.lock': 'ini' };
const BY_FENCE: Record<string, string> = { sh: 'bash', shell: 'bash', zsh: 'bash', console: 'bash', ts: 'typescript', js: 'javascript', py: 'python', rs: 'rust', yml: 'yaml', toml: 'ini', html: 'xml', md: 'markdown' };

/** The grammar for a file, from its name; undefined when there is none worth using. */
export function langFor(path: string | undefined): string | undefined {
  if (!path) return undefined;
  const name = baseName(path).toLowerCase();
  if (BY_NAME[name]) return BY_NAME[name];
  if (name.startsWith('dockerfile')) return 'dockerfile';
  if (name.startsWith('.env')) return 'bash';
  const ext = name.includes('.') ? name.split('.').pop()! : '';
  return BY_EXTENSION[ext];
}

export function langForFence(info: string): string | undefined {
  const name = info.trim().split(/\s+/)[0]?.toLowerCase() ?? '';
  const lang = BY_FENCE[name] ?? name;
  return lang && lowlight.registered(lang) ? lang : undefined;
}

/** A run of text with the highlight classes it sits inside, such as "hljs-string". */
export interface Token {
  text: string;
  cls?: string;
}

/** Past this, highlighting costs more than it gives; the text is shown plain. */
const MAX_HIGHLIGHT_CHARS = 300_000;

interface HastNode {
  type: string;
  value?: string;
  properties?: { className?: string[] };
  children?: HastNode[];
}

/** Highlights code and splits it into lines of tokens, carrying a token's classes across the lines it spans. */
export function highlightLines(code: string, lang: string | undefined): Token[][] {
  const plain = (): Token[][] => code.split('\n').map((text) => (text ? [{ text }] : []));
  if (!lang || code.length > MAX_HIGHLIGHT_CHARS || !lowlight.registered(lang)) return plain();
  let tree: HastNode;
  try {
    tree = lowlight.highlight(lang, code) as unknown as HastNode;
  } catch {
    return plain();
  }
  const lines: Token[][] = [[]];
  const walk = (node: HastNode, classes: string[]): void => {
    if (node.type === 'text') {
      const parts = (node.value ?? '').split('\n');
      parts.forEach((text, i) => {
        if (i > 0) lines.push([]);
        if (text) lines[lines.length - 1]!.push({ text, cls: classes.length ? classes.join(' ') : undefined });
      });
      return;
    }
    const own = node.properties?.className ?? [];
    for (const child of node.children ?? []) walk(child, own.length ? [...classes, ...own] : classes);
  };
  walk(tree, []);
  return lines;
}

/** Output in `cat -n` form, as the Read tool returns it: each line led by its number. */
export interface Numbered {
  numbers: number[];
  lines: string[];
  /** Text after the numbered lines, such as a note the harness added. */
  rest: string;
}

const NUMBERED = /^\s*(\d+)(?:\t|→)(.*)$/;

export function parseNumbered(text: string): Numbered | undefined {
  const all = text.replace(/\n$/, '').split('\n');
  const numbers: number[] = [];
  const lines: string[] = [];
  let i = 0;
  for (; i < all.length; i++) {
    const m = NUMBERED.exec(all[i]!);
    if (!m) break;
    numbers.push(Number(m[1]));
    lines.push(m[2]!);
  }
  if (lines.length < 2 && !(lines.length === 1 && i === all.length)) return undefined;
  return { numbers, lines, rest: all.slice(i).join('\n').trim() };
}

export type DiffOp = '+' | '-' | ' ';

export interface DiffRow {
  op: DiffOp;
  text: string;
  old?: number;
  new?: number;
}

export interface DiffHunk {
  /** What git printed after the line ranges, usually the enclosing function. */
  context: string;
  rows: DiffRow[];
}

export interface DiffFile {
  path: string;
  oldPath?: string;
  hunks: DiffHunk[];
  added: number;
  removed: number;
  /** "new", "deleted", "renamed" or "binary", when git said so. */
  note?: string;
}

export type OutputSegment = { type: 'text'; text: string } | { type: 'diff'; files: DiffFile[] };

const HUNK = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@ ?(.*)$/;
const stripPrefix = (p: string): string => p.replace(/^[ab]\//, '').replace(/\t.*$/, '');

/** Finds unified diffs inside command output, leaving the text around them as it is. */
export function splitDiffs(text: string): OutputSegment[] {
  const lines = text.split('\n');
  if (!lines.some((l) => HUNK.test(l))) return [{ type: 'text', text }];
  const segments: OutputSegment[] = [];
  let plain: string[] = [];
  let files: DiffFile[] = [];
  let file: DiffFile | undefined;
  let hunk: DiffHunk | undefined;
  let oldNo = 0;
  let newNo = 0;
  const flushPlain = (): void => {
    if (plain.join('').trim()) segments.push({ type: 'text', text: plain.join('\n') });
    plain = [];
  };
  const flushFiles = (): void => {
    if (files.length) segments.push({ type: 'diff', files });
    files = [];
    file = undefined;
    hunk = undefined;
  };
  const startFile = (path: string): DiffFile => {
    if (!files.length) flushPlain();
    file = { path, hunks: [], added: 0, removed: 0 };
    files.push(file);
    hunk = undefined;
    return file;
  };
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    const git = /^diff --git a\/(.+?) b\/(.+)$/.exec(line);
    if (git) {
      startFile(git[2]!).oldPath = git[1] !== git[2] ? git[1] : undefined;
      continue;
    }
    if (line.startsWith('--- ') && lines[i + 1]?.startsWith('+++ ') && HUNK.test(lines[i + 2] ?? '')) {
      const from = stripPrefix(line.slice(4));
      const to = stripPrefix(lines[i + 1]!.slice(4));
      const target = file && !file.hunks.length ? file : startFile(to === '/dev/null' ? from : to);
      if (from === '/dev/null') target.note = 'new';
      else if (to === '/dev/null') target.note = 'deleted';
      i++;
      continue;
    }
    const range = HUNK.exec(line);
    if (range && file) {
      oldNo = Number(range[1]);
      newNo = Number(range[2]);
      hunk = { context: range[3]!.trim(), rows: [] };
      file.hunks.push(hunk);
      continue;
    }
    if (file && !hunk) {
      // Header lines between "diff --git" and the first hunk.
      if (/^new file mode/.test(line)) file.note = 'new';
      else if (/^deleted file mode/.test(line)) file.note = 'deleted';
      else if (/^rename from /.test(line)) file.note = 'renamed';
      else if (/^Binary files /.test(line)) file.note = 'binary';
      if (/^(index |new file|deleted file|old mode|new mode|similarity|rename |copy |Binary files )/.test(line)) continue;
    }
    if (file && hunk) {
      const op = line[0];
      if (op === '+' || op === '-' || op === ' ' || (line === '' && i < lines.length - 1 && /^[ +-]/.test(lines[i + 1] ?? ''))) {
        if (op === '+') {
          hunk.rows.push({ op: '+', text: line.slice(1), new: newNo++ });
          file.added++;
        } else if (op === '-') {
          hunk.rows.push({ op: '-', text: line.slice(1), old: oldNo++ });
          file.removed++;
        } else hunk.rows.push({ op: ' ', text: line.slice(1), old: oldNo++, new: newNo++ });
        continue;
      }
      if (line.startsWith('\\ No newline')) continue;
    }
    if (files.length && line.trim()) flushFiles();
    if (!files.length) plain.push(line);
  }
  flushFiles();
  flushPlain();
  return segments;
}

/** The changed middle of a removed line and the added line that replaced it, as character ranges widened to whole words. */
export function wordChange(before: string, after: string): { del: [number, number]; add: [number, number] } | undefined {
  let start = 0;
  while (start < before.length && start < after.length && before[start] === after[start]) start++;
  let end = 0;
  while (end < before.length - start && end < after.length - start && before[before.length - 1 - end] === after[after.length - 1 - end]) end++;
  // Widen to whole words, so 30 → 60 marks both numbers rather than one digit each.
  while (start > 0 && /\w/.test(before[start - 1]!) && /\w/.test(before[start] ?? after[start] ?? '')) start--;
  while (end > 0 && /\w/.test(before[before.length - end]!) && /\w/.test(before[before.length - end - 1] ?? '')) end--;
  const del: [number, number] = [start, before.length - end];
  const add: [number, number] = [start, after.length - end];
  // When almost the whole line changed, marking it says nothing the line colour does not.
  const changed = Math.max(del[1] - del[0], add[1] - add[0]);
  if (changed === 0 || changed > 0.7 * Math.max(before.length, after.length)) return undefined;
  return { del, add };
}

/** Grep output in `path:line:text` form, grouped by file. */
export interface GrepFile {
  path: string;
  hits: { line: number; text: string }[];
}

const GREP = /^([^\s:]+):(\d+)[:-](.*)$/;
/** A path has a dot or slash in it, or is a bare name such as Makefile; this keeps timestamps out. */
const looksLikePath = (p: string): boolean => /[./]/.test(p) ? !/^\d/.test(p) || p.includes('/') : /^[A-Za-z][\w-]*$/.test(p);

export function parseGrep(text: string): GrepFile[] | undefined {
  const lines = text.split('\n').filter((l) => l.trim() && l !== '--');
  if (lines.length < 2) return undefined;
  const hits = lines.map((l) => {
    const m = GREP.exec(l);
    return m && looksLikePath(m[1]!) ? m : null;
  });
  if (hits.filter(Boolean).length < lines.length * 0.8) return undefined;
  const files: GrepFile[] = [];
  for (const m of hits) {
    if (!m) continue;
    let file = files[files.length - 1];
    if (!file || file.path !== m[1]) {
      file = { path: m[1]!, hits: [] };
      files.push(file);
    }
    file.hits.push({ line: Number(m[2]), text: m[3]! });
  }
  return files;
}

// eslint-disable-next-line no-control-regex
const ANSI = /\x1b\[[0-9;?]*[ -/]*[@-~]|\x1b\][^\x07]*\x07/g;
export const stripAnsi = (text: string): string => text.replace(ANSI, '');

/** A stretch of command output, and the file it is, when the command printed files. */
export interface ReadPiece {
  read: FileRead;
  text: string;
}

/**
 * Cuts the output of a command that only printed files into one piece per file. Every file but the
 * last must have a known length (sed -n 10,40p, head -50), or there is no telling where one ends.
 */
export function splitReads(text: string, { reads, onlyReads }: CommandReads): ReadPiece[] | undefined {
  if (!onlyReads || !reads.length) return undefined;
  const lines = text.replace(/\n$/, '').split('\n');
  const pieces: ReadPiece[] = [];
  let at = 0;
  for (let i = 0; i < reads.length; i++) {
    const read = reads[i]!;
    const last = i === reads.length - 1;
    if (!last && (read.lines === undefined || read.filtered || at + read.lines > lines.length)) return undefined;
    const end = last ? lines.length : at + read.lines!;
    pieces.push({ read, text: lines.slice(at, end).join('\n') });
    at = end;
  }
  return pieces;
}

/** The one language every printed file shares, if they share one. */
export function readsLang(reads: FileRead[]): string | undefined {
  const langs = new Set(reads.map((r) => langFor(r.path)));
  return langs.size === 1 ? [...langs][0] : undefined;
}
