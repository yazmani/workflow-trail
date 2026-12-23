import { baseName, joinPath, relativeTo, shortenPaths } from '../shared/paths';
import type { Kind } from '../shared/types';

export interface StepDescription {
  kind: Kind;
  title: string;
  sub?: string;
  path?: string;
}

const str = (v: unknown): string => (typeof v === 'string' ? v : '');
const firstLine = (s: string, max = 200): string => {
  const line = s.trim().split('\n', 1)[0] ?? '';
  return line.length > max ? `${line.slice(0, max - 1)}…` : line;
};
const humanize = (s: string): string => {
  const spaced = s.replace(/[_-]+/g, ' ').replace(/([a-z])([A-Z])/g, '$1 $2').trim().toLowerCase();
  return spaced.charAt(0).toUpperCase() + spaced.slice(1);
};
const host = (url: string): string => {
  try {
    return new URL(url).host;
  } catch {
    return url;
  }
};

/** Splits a shell line on `&&`, `||`, `;` and `|` outside quotes and `$(...)`, keeping which operator came before each part. */
function shellParts(command: string): { op: string; text: string }[] {
  const parts: { op: string; text: string }[] = [];
  let quote = '';
  let depth = 0;
  let start = 0;
  let op = '';
  for (let i = 0; i < command.length; i++) {
    const c = command[i]!;
    // A here-doc's body is input to the command, not more commands: skip to its closing word.
    if (!quote && c === '<' && command[i + 1] === '<') {
      const doc = /^<<-?\s*(['"]?)([\w-]+)\1/.exec(command.slice(i));
      if (doc) {
        const close = new RegExp(`\\n\\s*${doc[2]}\\s*(\\n|$)`).exec(command.slice(i));
        if (!close) {
          i = command.length;
          continue;
        }
        // Land just before the newline that ends the here-doc, so it still separates the next command.
        const end = i + close.index + close[0].length;
        i = close[1] === '\n' ? end - 2 : end - 1;
        continue;
      }
    }
    if (quote) {
      if (c === '\\' && quote === '"') i++;
      else if (c === quote) quote = '';
      continue;
    }
    // An apostrophe in a comment opens no quote.
    if (c === '#' && /^$|\s/.test(command[i - 1] ?? '')) {
      const newline = command.indexOf('\n', i);
      i = (newline < 0 ? command.length : newline) - 1;
      continue;
    }
    if (c === '"' || c === "'") quote = c;
    else if (c === '\\') i++;
    else if (c === '$' && command[i + 1] === '(') {
      depth++;
      i++;
    } else if (c === ')' && depth) depth--;
    else if (!depth && (c === ';' || c === '\n' || c === '|' || (c === '&' && command[i + 1] === '&'))) {
      parts.push({ op, text: command.slice(start, i).trim() });
      const two = command.slice(i, i + 2);
      op = two === '&&' || two === '||' ? two : c === '\n' ? ';' : c;
      if (op.length === 2) i++;
      start = i + 1;
    }
  }
  parts.push({ op, text: command.slice(start).trim() });
  return parts.filter((p) => p.text);
}

/** Moving into a folder or loading the toolchain sets up the work; it is not the work. */
const SETUP = /^(cd|pushd|popd|export|source|\.|eval|set|setopt|unsetopt|shopt|trap|ulimit|unset|true|:)(\s|$)|^[A-Z_][A-Z0-9_]*=\S*$/;
/** Variables set for one command, as in `PATH="$HOME/.cargo/bin:$PATH" cargo test`: setup, not the command. */
const ENV_PREFIX = /^(?:[A-Za-z_][A-Za-z0-9_]*=(?:"(?:[^"\\]|\\.)*"|'[^']*'|(?!["'])\S*)\s+)+/;
/** A value kept for later steps, with the value itself when it is plain. */
const ASSIGNMENT = /^(?:export\s+)?([A-Za-z_]\w*)=(?:"((?:[^"\\]|\\.)*)"|'([^']*)'|(\S*))$/;
const unquote = (s: string): string => s.replace(/^(['"])(.*)\1$/, '$2');
const words = (s: string): string[] => s.match(/"(?:[^"\\]|\\.)*"|'[^']*'|\S+/g) ?? [];

/** Output sent to a file, or thrown away. `2>&1` alone stays: it names no file. */
const TO_FILE = /\s*(?:\d|&)?>>?\s*(?!&)(?:"[^"]*"|'[^']*'|[^\s;|&)]+)/g;
/** A script or launcher that only starts the build tool named after it, as in `bash run.sh cargo test`. */
const WRAPPER = /^(?:(?:(?:ba|z)?sh|python3?|node)\s+\S+|[\w.$~{}-]*\/\S+|nice(?:\s+-n\s*\d+)?|time|nohup|timeout\s+\S+)\s+(?=(?:cargo|pnpm|npm|npx|yarn|go|pytest|make|vitest|nice|time|timeout|nohup)\s)/;

const fileNames = (list: string[]): string => {
  const names = [...new Set(list.map(baseName))];
  return names.length > 3 ? `${names.slice(0, 3).join(', ')} +${names.length - 3}` : names.join(', ');
};

function commitTitle(text: string): string {
  if (/\s--amend\b/.test(text)) return 'Amend the last commit';
  const message = /\s-\w*m\s*(?:"\$\(cat <<-?\s*['"]?\w+['"]?\n([^\n]+)|"((?:[^"\\]|\\.)*)|'([^']*))/.exec(text);
  const subject = firstLine(message?.[1] ?? message?.[2] ?? message?.[3] ?? '', 80);
  return subject ? `Commit “${subject}”` : 'Commit';
}

/** One shell command in plain words where its shape is common: reading, searching, writing, committing. */
function describeCommand(command: string): string {
  let text = command;
  while (WRAPPER.test(text)) text = text.replace(WRAPPER, '');
  // Only a redirect outside quotes writes a file: `echo "a > b"` just prints.
  const unquoted = text.replace(/(>\s*)?(?:"(?:[^"\\]|\\.)*"|'[^']*')/g, (whole, redirect?: string) => (redirect ? whole : '""'));
  const written = /^(?:cat|echo|printf)\b[^\n]*?(?<![\d&])>>?\s*("[^"]+"|'[^']+'|[^\s;|&<>]+)/.exec(unquoted)?.[1];
  if (written && unquote(written) !== '/dev/null') return `Write ${baseName(unquote(written))}`;
  // A redirect inside quotes is part of a script or a pattern, not a redirect.
  const shown = /<<|["'][^"']*>[^"']*["']/.test(text) ? text : text.replace(TO_FILE, '').trim();
  if (shown && shown !== text) text = shown.replace(/\s*\d>&\d/g, '');
  // A file list worked out by another command has no names to show.
  const [name = '', ...all] = words(text.replace(/\$\([\s\S]*\)/g, ' '));
  const pipe = all.indexOf('|');
  const args = pipe < 0 ? all : all.slice(0, pipe);
  const operands = args.filter((a) => !a.startsWith('-') && !/^\d>&\d$/.test(a)).map(unquote);
  const files = fileNames;
  if (/^git\s+(?:-C\s+\S+\s+)?commit\b/.test(text)) return commitTitle(text);
  if (/^git\s+(?:-C\s+\S+\s+)?add\b/.test(text)) return 'Stage changes';
  if (name === 'sed' && /^-i|^-E?i/.test(args.find((a) => a.startsWith('-')) ?? '') && operands.length) return `Edit ${baseName(operands.at(-1)!)}`;
  if (name === 'sleep' && /^[\d.]+[smh]?$/.test(args[0] ?? '')) return `Wait ${/\d$/.test(args[0]!) ? `${args[0]}s` : args[0]}`;
  if (name === 'pgrep' || name === 'ps') return 'Check what is running';
  if (name === 'kill' || name === 'pkill') return 'Stop a process';
  if (name === 'cut' && operands.length) return `Read ${files(operands.slice(-1))}`;
  if (name === 'grep' && operands[0] === '' && operands[1]) return `Read ${files(operands.slice(1))}`;
  if (/^(?:ba|z)?sh$/.test(name) && args[0] && !args[0].startsWith('-') && !args[0].includes('<')) return `Run ${baseName(unquote(args[0]))}`;
  if (/^python3?$/.test(name) && /\.py["']?$/.test(args[0] ?? '')) return `Run ${baseName(unquote(args[0]!))}`;
  if (name === 'cat' && operands.length && operands.every((o) => !o.includes('<'))) return `Read ${files(operands)}`;
  if (name === 'sed' && args[0] === '-n') {
    const range = /^(\d+),(\d+)p$/.exec(operands[0] ?? '');
    if (range && operands[1]) return `Read ${baseName(operands[1])} lines ${range[1]}–${range[2]}`;
    if (operands[1]) return `Read ${baseName(operands[1])}`;
  }
  if ((name === 'head' || name === 'tail') && operands.length) return `Read ${files(operands.filter((o) => !/^\+?\d+$/.test(o)))}`;
  if ((name === 'grep' || name === 'rg') && operands[0]) return `Search for “${firstLine(operands[0], 60)}”`;
  if (name === 'wc' && operands.length) return `Count lines in ${files(operands)}`;
  if (/^python3?$/.test(name) && (args[0] === '-' || args[0] === '-c' || text.includes('<<'))) return 'Run a Python script';
  if (name === 'node' && (args[0] === '-e' || args[0] === '-' || text.includes('<<'))) return 'Run a Node script';
  if (name === 'ls' && operands.length) return `List ${files(operands)}`;
  return firstLine(shortenPaths(text.replace(/\s+--format[\s=]+(?:"[^"]*"|'[^']*')/g, ''), true), 120);
}

/** A file a shell command printed: where it starts and how many lines, when the command says. */
export interface FileRead {
  path: string;
  /** The first line printed, when known. */
  from?: number;
  /** How many lines were printed at most, when known. */
  lines?: number;
  /** Printed with its own line numbers, as `cat -n` does. */
  numbered?: boolean;
  /** Something after it in a pipe filtered the lines, so their numbers are unknown. */
  filtered?: boolean;
}

export interface CommandReads {
  reads: FileRead[];
  /** Every step that prints is one of the reads, so the output is just those files, in order. */
  onlyReads: boolean;
}

const REDIRECT = /(^|\s)\d*(>>?|<)&?\s*\S+/g;

function readStep(text: string, dir: string | undefined): FileRead[] | undefined {
  if (/<</.test(text)) return undefined;
  const [name = '', ...args] = words(text.replace(REDIRECT, ' '));
  const flags = args.filter((a) => a.startsWith('-'));
  const operands = args.filter((a) => !a.startsWith('-')).map(unquote);
  if (name === 'cat' && operands.length) {
    return operands.map((p) => ({ path: joinPath(dir, p), from: 1, numbered: flags.some((f) => /^-\w*n/.test(f)) }));
  }
  if (name === 'nl' && operands.length === 1) return [{ path: joinPath(dir, operands[0]!), numbered: true }];
  if (name === 'sed' && flags[0] === '-n' && operands.length === 2) {
    const range = /^(\d+)(?:,(\d+))?p$/.exec(operands[0]!);
    if (range) {
      const from = Number(range[1]);
      return [{ path: joinPath(dir, operands[1]!), from, lines: Number(range[2] ?? from) - from + 1 }];
    }
  }
  if (name === 'head') {
    const files = operands.filter((o) => !/^\d+$/.test(o));
    const count = /^-(\d+)$/.exec(flags[0] ?? '')?.[1] ?? (flags.includes('-n') ? operands.find((o) => /^\d+$/.test(o)) : undefined) ?? '10';
    if (files.length === 1) return [{ path: joinPath(dir, files[0]!), from: 1, lines: Number(count) }];
  }
  if (name === 'tail') {
    const files = operands.filter((o) => !/^\d+$/.test(o));
    if (files.length === 1) return [{ path: joinPath(dir, files[0]!) }];
  }
  return undefined;
}

/** The files a command prints with cat, sed -n, head or tail, so its output can be shown as those files. */
export function commandReads(command: string): CommandReads {
  const reads: FileRead[] = [];
  let onlyReads = true;
  let dir: string | undefined;
  let last: FileRead[] | undefined;
  for (const part of shellParts(command)) {
    if (part.op === '|') {
      // A pipe after a read trims or filters it; after anything else it changes nothing here.
      if (!last) continue;
      const head = /^head\s+(?:-n\s*)?-?(\d+)\s*$/.exec(part.text);
      for (const read of last) {
        if (head) read.lines = Math.min(read.lines ?? Infinity, Number(head[1]));
        else {
          read.filtered = true;
          onlyReads = false;
        }
      }
      continue;
    }
    const cd = /^cd\s+(\S+)$/.exec(part.text);
    if (cd) {
      dir = joinPath(dir, unquote(cd[1]!));
      last = undefined;
      continue;
    }
    if (SETUP.test(part.text)) {
      last = undefined;
      continue;
    }
    last = readStep(part.text, dir);
    if (last) reads.push(...last);
    else onlyReads = false;
  }
  return { reads, onlyReads };
}

/** A long one-line command with each step on its own line, for reading; anything already multi-line is left alone. */
export function breakCommand(command: string): string {
  if (command.includes('\n') || command.length < 90) return command;
  const parts = shellParts(command);
  if (parts.length < 2) return command;
  return parts.map((p, i) => (i === 0 ? p.text : p.op === '|' ? ` | ${p.text}` : `\n  ${p.op} ${p.text}`)).join('');
}

/** The words that hold a loop or a condition together, in front of the command they introduce. */
const GLUE = /^(?:\w+\s*\(\)\s*\{|(?:do|then|else|if|elif|while|until|!|\{|\()\s*(?=\s|\(|\{)|\(+)\s*/;
const GLUE_ONLY = /^(?:do|then|else|fi|esac|break|continue|exit(?:\s+\S+)?|wait|[{}()]+)$/;
/** Steps that say nothing about the work when anything else does. */
const NOISE = /^(?:echo|printf|date|mkdir|touch|chmod|test|\[\[?|git\s+add)(?:\s|$)/;
const MAX_STEPS = 3;

/** What a loop that sleeps between looks is waiting for: the file it keeps reading, when it names one. */
function waitTitle(steps: string[]): string {
  for (const step of steps) {
    const [name = '', ...args] = words(step.replace(/\s*\d>&\d/g, '').replace(TO_FILE, ''));
    const operands = args.filter((a) => !a.startsWith('-') && a !== ']' && a !== ']]').map(unquote);
    if (/^e?grep$|^rg$/.test(name) && operands.length > 1) return `Wait for ${baseName(operands.at(-1)!)}`;
    if (/^(?:test|\[\[?)$/.test(name) && args.some((a) => /^-[efs]$/.test(a)) && operands.length) return `Wait for ${baseName(operands.at(-1)!)}`;
    if (/^(?:pgrep|kill|ps)$/.test(name)) return 'Wait for a process to end';
  }
  return 'Wait for something to finish';
}

/** Which steps to name first when there is no room for all: builds, tests and commits, then other work, then looking around. */
const weight = (step: string): number =>
  /^(?:Commit|Amend|Wait for|cargo|pnpm|npm|npx|yarn|go|pytest|make|vitest)\b/.test(step) ? 0
  : /^(?:Run a (?:Python|Node) script|List|Count|Check what|Read|Search|uptime|df|du|which|ls|git (?:status|log|branch|diff))\b/.test(step) ? 2 : 1;

/** Past a few steps, files read are named together and so are searches, after what was done; then only the main ones stay. */
function foldSteps(steps: string[]): string {
  if (steps.length <= MAX_STEPS) return steps.join(' · ');
  const reads: string[] = [];
  const searches: string[] = [];
  let rest: string[] = [];
  for (const step of steps) {
    if (step.startsWith('Read ')) reads.push(...step.slice(5).replace(/ lines \d+–\d+$/, '').split(', '));
    else if (step.startsWith('Search for ')) searches.push(step.slice(11));
    else rest.push(step);
  }
  if (searches.length) rest.push(`Search for ${searches[0]}${searches.length > 1 ? ` +${searches.length - 1}` : ''}`);
  if (reads.length) rest.push(`Read ${fileNames(reads)}`);
  const more = rest.length - MAX_STEPS;
  if (more <= 0) return rest.join(' · ');
  const kept = new Set([...rest.keys()].sort((a, b) => weight(rest[a]!) - weight(rest[b]!) || a - b).slice(0, MAX_STEPS));
  rest = rest.filter((_, i) => kept.has(i));
  return `${rest.join(' · ')} · +${more} more`;
}

/** A title for a command its agent did not describe: setup dropped, each step in a few words. */
export function commandTitle(command: string): string {
  const steps: string[] = [];
  const noise: string[] = [];
  const values = new Map<string, string>();
  /** The commands of each loop still open, outermost first. */
  const loops: string[][] = [];
  const add = (step: string, to = steps): void => {
    if (!to.includes(step)) to.push(step);
  };
  const place = (text: string): void => {
    if (SETUP.test(text)) return;
    const step = describeCommand(text);
    add(step, NOISE.test(text) && !step.startsWith('Write ') ? noise : steps);
  };
  for (const part of shellParts(command)) {
    // Only the head of a pipeline says what it does; `| head` or `| grep x` just trims its output.
    if (part.op === '|' || part.text.startsWith('#')) continue;
    const kept = ASSIGNMENT.exec(part.text);
    const value = kept?.[2] ?? kept?.[3] ?? kept?.[4];
    if (kept && !value?.includes('$(')) {
      values.set(kept[1]!, value!);
      continue;
    }
    if (SETUP.test(part.text)) continue;
    if (/^done\b/.test(part.text)) {
      const body = loops.pop() ?? [];
      const outer = loops.at(-1);
      if (outer) outer.push(...body);
      else if (body.some((s) => /^sleep\s/.test(s))) add(waitTitle(body));
      else body.forEach(place);
      continue;
    }
    // `x=$(command)` is about the command.
    let text = part.text.replace(/^[A-Za-z_]\w*="?\$\(([\s\S]*)\)"?$/, '$1').replace(/\s*&$/, '').replace(/^[({]\s*(?=(?:for|while|until)\s)/, '');
    text = text.replace(/\$(?:\{(\w+)\}|(\w+))/g, (whole, a?: string, b?: string) => values.get(a ?? b ?? '') || whole);
    const opens = /^(?:do\s+)?(?:for|while|until)\s/.test(text);
    if (opens) loops.push([]);
    if (/^(?:do\s+)?for\s/.test(text)) continue;
    while (GLUE.test(text)) text = text.replace(GLUE, '');
    text = text.replace(ENV_PREFIX, '').trim();
    if (!text || GLUE_ONLY.test(text)) continue;
    const loop = loops.at(-1);
    if (loop) loop.push(text);
    else place(text);
  }
  // A loop cut off before its end still says what it does.
  loops.flat().forEach(place);
  const shown = steps.length ? steps : noise;
  return shown.length ? firstLine(foldSteps(shown), 200) : firstLine(command);
}

function fileStep(kind: Kind, verb: string, input: Record<string, unknown>, cwd?: string): StepDescription {
  const path = str(input.file_path) || str(input.notebook_path);
  return { kind, title: `${verb} ${baseName(path)}`, sub: relativeTo(path, cwd), path };
}

export function describeTool(name: string, input: Record<string, unknown>, cwd?: string): StepDescription {
  switch (name) {
    case 'Bash':
    case 'Monitor': {
      const command = str(input.command);
      return { kind: 'command', title: str(input.description) || commandTitle(command), sub: firstLine(command) };
    }
    case 'TaskStop':
      return { kind: 'command', title: 'Stopped a background task' };
    case 'TaskOutput':
      return { kind: 'command', title: 'Checked a background task' };
    case 'Read':
      return fileStep('read', 'Read', input, cwd);
    case 'Write':
      return fileStep('edit', 'Wrote', input, cwd);
    case 'Edit':
    case 'NotebookEdit':
      return fileStep('edit', 'Edited', input, cwd);
    case 'Grep':
      return { kind: 'search', title: `Searched for “${firstLine(str(input.pattern), 80)}”`, sub: str(input.path) || undefined };
    case 'Glob':
      return { kind: 'search', title: `Listed ${firstLine(str(input.pattern), 80)}` };
    case 'LSP':
      return { kind: 'search', title: `Asked the language server: ${str(input.operation)}` };
    case 'ToolSearch':
      return { kind: 'other', title: `Loaded tools: ${firstLine(str(input.query).replace(/^select:/, ''), 80)}` };
    case 'WebFetch':
      return { kind: 'web', title: `Fetched ${host(str(input.url))}`, sub: str(input.url) };
    case 'WebSearch':
      return { kind: 'web', title: `Searched the web for “${firstLine(str(input.query), 80)}”` };
    case 'Agent':
    case 'Task':
      return { kind: 'agent', title: str(input.description) || 'Started a helper agent', sub: str(input.subagent_type) || undefined };
    case 'SendMessage':
      return { kind: 'agent', title: 'Messaged another agent', sub: str(input.to) || undefined };
    case 'StructuredOutput':
    case 'SubagentHandback':
      return { kind: 'output', title: 'Returned its result' };
    case 'TodoWrite':
      return { kind: 'other', title: 'Updated its task list' };
    case 'Skill':
      return { kind: 'other', title: `Used the ${str(input.skill)} skill` };
  }
  const mcp = /^mcp__(.+?)__(.+)$/.exec(name);
  if (mcp) {
    const server = mcp[1] ?? '';
    const tool = mcp[2] ?? '';
    const detail = str(input.url) || str(input.filePath) || str(input.path) || str(input.query);
    return {
      kind: /browser|chrome|playwright|devtools/i.test(server) ? 'browser' : 'other',
      title: humanize(tool),
      sub: detail ? firstLine(detail) : server.replace(/^(plugin|claude_ai)_/, '').replace(/_/g, ' '),
    };
  }
  const firstValue = Object.values(input).find((v) => typeof v === 'string') as string | undefined;
  return { kind: 'other', title: humanize(name), sub: firstValue ? firstLine(firstValue) : undefined };
}

const COUNT_WORDS: Record<Kind, [one: string, many: string]> = {
  command: ['ran 1 command', 'ran # commands'],
  read: ['read 1 file', 'read # files'],
  edit: ['changed 1 file', 'made # file changes'],
  search: ['searched once', 'searched # times'],
  web: ['made 1 web request', 'made # web requests'],
  browser: ['took 1 browser action', 'took # browser actions'],
  agent: ['called 1 helper', 'called # helpers'],
  output: ['returned a result', 'returned # results'],
  other: ['used 1 other tool', 'used # other tools'],
};

/** "Ran 12 commands, read 4 files and made 2 file changes" */
export function sentenceFromTally(tally: Partial<Record<Kind, number>>): string {
  const parts = (Object.keys(COUNT_WORDS) as Kind[])
    .filter((k) => k !== 'output' && (tally[k] ?? 0) > 0)
    .map((k) => {
      const n = tally[k] ?? 0;
      const [one, many] = COUNT_WORDS[k];
      return n === 1 ? one : many.replace('#', n.toLocaleString('en-US'));
    });
  if (parts.length === 0) return '';
  const joined = parts.length === 1 ? parts[0]! : `${parts.slice(0, -1).join(', ')} and ${parts[parts.length - 1]}`;
  return joined.charAt(0).toUpperCase() + joined.slice(1);
}
