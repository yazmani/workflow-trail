import { describe, expect, it } from 'vitest';
import { commandReads } from '../src/core/tools';
import { highlightLines, langFor, langForFence, parseGrep, parseNumbered, readsLang, splitDiffs, splitReads, stripAnsi, wordChange } from '../src/webview/ui/code';

const GIT_DIFF = [
  'Some text before',
  'diff --git a/src/a.ts b/src/a.ts',
  'index 1111111..2222222 100644',
  '--- a/src/a.ts',
  '+++ b/src/a.ts',
  '@@ -10,4 +10,4 @@ export function main() {',
  ' const a = 1;',
  '-const b = 2;',
  '+const b = 3;',
  ' const c = 4;',
  'diff --git a/new.md b/new.md',
  'new file mode 100644',
  'index 0000000..3333333',
  '--- /dev/null',
  '+++ b/new.md',
  '@@ -0,0 +1,2 @@',
  '+# Title',
  '+body',
  '',
  'Done.',
].join('\n');

describe('splitDiffs', () => {
  it('finds git diffs in output, numbers both sides and keeps the text around them', () => {
    const segments = splitDiffs(GIT_DIFF);
    expect(segments.map((s) => s.type)).toEqual(['text', 'diff', 'text']);
    const files = segments[1]!.type === 'diff' ? segments[1]!.files : [];
    expect(files.map((f) => [f.path, f.added, f.removed, f.note])).toEqual([['src/a.ts', 1, 1, undefined], ['new.md', 2, 0, 'new']]);
    expect(files[0]!.hunks[0]!.context).toBe('export function main() {');
    expect(files[0]!.hunks[0]!.rows).toEqual([
      { op: ' ', text: 'const a = 1;', old: 10, new: 10 },
      { op: '-', text: 'const b = 2;', old: 11 },
      { op: '+', text: 'const b = 3;', new: 11 },
      { op: ' ', text: 'const c = 4;', old: 12, new: 12 },
    ]);
    expect(segments[2]).toEqual({ type: 'text', text: 'Done.' });
  });
  it('reads plain unified diffs without a git header', () => {
    const segments = splitDiffs('--- a.txt\n+++ b.txt\n@@ -1 +1 @@\n-x\n+y');
    expect(segments).toHaveLength(1);
    expect(segments[0]!.type === 'diff' && segments[0]!.files[0]!.path).toBe('b.txt');
  });
  it('leaves output without hunks alone', () => {
    expect(splitDiffs('--- not a diff\nhello')).toEqual([{ type: 'text', text: '--- not a diff\nhello' }]);
  });
});

describe('parseNumbered', () => {
  it('reads cat -n output with tabs or arrows and keeps what follows', () => {
    expect(parseNumbered('    41\tfn a() {\n    42\t}\n\n<system-reminder>x</system-reminder>')).toEqual({ numbers: [41, 42], lines: ['fn a() {', '}'], rest: '<system-reminder>x</system-reminder>' });
    expect(parseNumbered('  1→one\n  2→two')?.lines).toEqual(['one', 'two']);
  });
  it('rejects text that is not numbered', () => {
    expect(parseNumbered('hello\nworld')).toBeUndefined();
    expect(parseNumbered('1\tonly one line\nthen prose')).toBeUndefined();
  });
});

describe('wordChange', () => {
  it('marks the changed middle of a line', () => {
    expect(wordChange('const timeout = 30;', 'const timeout = 60;')).toEqual({ del: [16, 18], add: [16, 18] });
  });
  it('gives nothing when the line changed almost entirely or not at all', () => {
    expect(wordChange('abc', 'xyz')).toBeUndefined();
    expect(wordChange('same', 'same')).toBeUndefined();
  });
});

describe('parseGrep', () => {
  it('groups path:line:text hits by file', () => {
    expect(parseGrep('src/a.ts:3:foo()\nsrc/a.ts:9:foo(1)\nsrc/b.ts:1:import foo')).toEqual([
      { path: 'src/a.ts', hits: [{ line: 3, text: 'foo()' }, { line: 9, text: 'foo(1)' }] },
      { path: 'src/b.ts', hits: [{ line: 1, text: 'import foo' }] },
    ]);
  });
  it('ignores ordinary output', () => {
    expect(parseGrep('Compiling x v0.1.0\nFinished in 2s\nok')).toBeUndefined();
  });
});

describe('highlightLines', () => {
  it('splits highlighted code into lines, keeping a token class across the lines it spans', () => {
    const lines = highlightLines('const a = `x\ny`;\n// done', 'typescript');
    expect(lines).toHaveLength(3);
    expect(lines[0]!.find((t) => t.text === 'const')?.cls).toContain('hljs-keyword');
    expect(lines[1]![0]).toEqual({ text: 'y`', cls: 'hljs-string' });
    expect(lines[2]![0]!.cls).toContain('hljs-comment');
    expect(lines.map((l) => l.map((t) => t.text).join('')).join('\n')).toBe('const a = `x\ny`;\n// done');
  });
  it('falls back to plain lines without a grammar', () => {
    expect(highlightLines('a\n\nb', undefined)).toEqual([[{ text: 'a' }], [], [{ text: 'b' }]]);
  });
});

describe('languages', () => {
  it('picks a grammar from a file name or a fence', () => {
    expect(langFor('/x/src/main.rs')).toBe('rust');
    expect(langFor('Dockerfile.dev')).toBe('dockerfile');
    expect(langFor('Cargo.toml')).toBe('ini');
    expect(langFor('notes.unknown')).toBeUndefined();
    expect(langForFence('ts title="a"')).toBe('typescript');
    expect(langForFence('nonsense')).toBeUndefined();
  });
});

describe('stripAnsi', () => {
  it('removes terminal colour codes', () => {
    expect(stripAnsi('\x1b[32mok\x1b[0m done')).toBe('ok done');
  });
});

describe('wordChange words', () => {
  it('widens a change inside a word to the whole word', () => {
    expect(wordChange('let retries = maxRetry;', 'let retries = maxRetries;')).toEqual({ del: [14, 22], add: [14, 24] });
  });
});

describe('parseGrep and timestamps', () => {
  it('does not take log lines that start with a time for search hits', () => {
    expect(parseGrep('2026-12-02T03:08:06 started\n2026-12-02T03:08:09 done')).toBeUndefined();
    expect(parseGrep('03:08:06 started\n03:08:09 done')).toBeUndefined();
    expect(parseGrep('Makefile:3:build:\nMakefile:9:test:')?.[0]?.path).toBe('Makefile');
  });
});

describe('commands that print files', () => {
  const wt = 'cd /repo/.claude/worktrees/wf_1 && ';
  it('finds the files and line ranges a command prints, relative to where it moved', () => {
    expect(commandReads(`${wt}sed -n 130,215p crates/server/src/main.rs && cat crates/runtime/src/seal/mod.rs`)).toEqual({
      reads: [
        { path: '/repo/.claude/worktrees/wf_1/crates/server/src/main.rs', from: 130, lines: 86 },
        { path: '/repo/.claude/worktrees/wf_1/crates/runtime/src/seal/mod.rs', from: 1, numbered: false },
      ],
      onlyReads: true,
    });
    expect(commandReads('head -n 40 src/a.ts 2>/dev/null').reads).toEqual([{ path: 'src/a.ts', from: 1, lines: 40 }]);
    expect(commandReads('cat src/a.ts | head -20').reads[0]).toMatchObject({ from: 1, lines: 20 });
  });
  it('knows when other output is mixed in or a filter changed the lines', () => {
    expect(commandReads(`${wt}git branch --show-current && cat a.rs`).onlyReads).toBe(false);
    expect(commandReads('cat a.rs | grep fn')).toMatchObject({ onlyReads: false, reads: [{ filtered: true }] });
    expect(commandReads("cat > a.rs <<'EOF'\nfn main() {}\nEOF").reads).toEqual([]);
  });
  it('cuts the output into one piece per file when the lengths are known', () => {
    const reads = commandReads('sed -n 10,11p a.rs && cat b.rs');
    expect(splitReads('x\ny\nfn b() {}\n', reads)?.map((p) => [p.read.path, p.text])).toEqual([['a.rs', 'x\ny'], ['b.rs', 'fn b() {}']]);
    expect(splitReads('only one line', reads)).toBeUndefined();
    expect(splitReads('a\nb', commandReads('cat a.rs b.rs'))).toBeUndefined();
    expect(readsLang(commandReads('cat a.rs b.rs').reads)).toBe('rust');
  });
});
