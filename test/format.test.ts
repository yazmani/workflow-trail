import { describe, expect, it } from 'vitest';
import { breakCommand, commandTitle, describeTool, sentenceFromTally } from '../src/core/tools';
import { axisTicks, clusterMessages, diffLines, duration, invertScale, linkPaths, money, preciseDuration, shortPaths, timeScale, tokens, viewWindow } from '../src/webview/ui/format';


describe('describeTool', () => {
  it('prefers the description an agent wrote for a command', () => {
    expect(describeTool('Bash', { command: 'pnpm test\nmore', description: 'Run tests' })).toEqual({ kind: 'command', title: 'Run tests', sub: 'pnpm test' });
    expect(describeTool('Bash', { command: 'ls -la' }).title).toBe('ls -la');
  });
  it('names files relative to the working folder and keeps the full path to open', () => {
    expect(describeTool('Edit', { file_path: '/repo/src/a.ts' }, '/repo')).toEqual({ kind: 'edit', title: 'Edited a.ts', sub: 'src/a.ts', path: '/repo/src/a.ts' });
  });
  it('recognises browser tools from any MCP server name and keeps other servers apart', () => {
    expect(describeTool('mcp__chrome-devtools__take_screenshot', { filePath: '/x/a.png' })).toEqual({ kind: 'browser', title: 'Take screenshot', sub: '/x/a.png' });
    expect(describeTool('mcp__claude_ai_Figma__get_metadata', {})).toEqual({ kind: 'other', title: 'Get metadata', sub: 'Figma' });
  });
  it('never fails on missing input or unknown tools', () => {
    expect(describeTool('WebFetch', { url: 'not a url' }).title).toBe('Fetched not a url');
    expect(describeTool('BrandNewTool', { thing: 'value' })).toEqual({ kind: 'other', title: 'Brand new tool', sub: 'value' });
    expect(describeTool('Read', {}).kind).toBe('read');
  });
});

describe('sentenceFromTally', () => {
  it('reads as a sentence and leaves out returned results', () => {
    expect(sentenceFromTally({ command: 12, read: 1, output: 1 })).toBe('Ran 12 commands and read 1 file');
    expect(sentenceFromTally({ command: 1200, read: 2, edit: 3 })).toBe('Ran 1,200 commands, read 2 files and made 3 file changes');
    expect(sentenceFromTally({ output: 1 })).toBe('');
  });
});

describe('formatting', () => {
  it('formats durations and tokens', () => {
    expect(duration(4000)).toBe('4s');
    expect(duration(4 * 60_000 + 42_000)).toBe('4m 42s');
    expect(duration(26 * 60_000 + 10_000)).toBe('26m');
    expect(duration(75 * 60_000)).toBe('1h 15m');
    expect(tokens(950)).toBe('950');
    expect(tokens(1500)).toBe('1.5k');
    expect(tokens(84_000)).toBe('84k');
    expect(tokens(2_500_000)).toBe('2.5M');
    expect(money(0.42)).toBe('$0.42');
    expect(money(3.14159)).toBe('$3.14');
    expect(money(27.5)).toBe('$27.5');
    expect(money(1234.5)).toBe('$1,235');
  });
});

describe('diffLines', () => {
  it('marks only what changed', () => {
    expect(diffLines('a\nb\nc', 'a\nX\nc')).toEqual([
      { op: ' ', text: 'a' },
      { op: '-', text: 'b' },
      { op: '+', text: 'X' },
      { op: ' ', text: 'c' },
    ]);
  });
  it('handles pure additions and removals', () => {
    expect(diffLines('a', 'a\nb').filter((l) => l.op !== ' ')).toEqual([{ op: '+', text: 'b' }]);
    expect(diffLines('a\nb', 'a').filter((l) => l.op !== ' ')).toEqual([{ op: '-', text: 'b' }]);
  });
  it('rebuilds both sides on an interleaved change and stays fast on huge ones', () => {
    const before = 'x\none\ny\ntwo\nz';
    const after = 'one\nx\ntwo\ny\nz\nw';
    const diff = diffLines(before, after);
    expect(diff.filter((l) => l.op !== '+').map((l) => l.text).join('\n')).toBe(before);
    expect(diff.filter((l) => l.op !== '-').map((l) => l.text).join('\n')).toBe(after);
    const huge = diffLines(Array.from({ length: 5000 }, (_, i) => `a${i}`).join('\n'), Array.from({ length: 5000 }, (_, i) => `b${i}`).join('\n'));
    expect(huge).toHaveLength(10_000);
  });
});

describe('timeScale', () => {
  it('is linear when agents kept working', () => {
    const scale = timeScale([[0, 500], [400, 1000]], 0, 1000);
    expect(scale.breaks).toEqual([]);
    expect(scale.place(500)).toBeCloseTo(0.5);
  });
  it('shrinks a long idle stretch and stays in order', () => {
    const hour = 3_600_000;
    const scale = timeScale([[0, hour], [4 * hour, 5 * hour]], 0, 5 * hour);
    expect(scale.breaks).toHaveLength(1);
    expect(scale.breaks[0]?.idleMs).toBe(3 * hour);
    expect(scale.place(hour)).toBeGreaterThan(0.45);
    expect(scale.place(4 * hour)).toBeLessThan(0.55);
    const points = [0, hour, 2 * hour, 4 * hour, 5 * hour].map(scale.place);
    expect([...points].sort((a, b) => a - b)).toEqual(points);
    expect(points[4]).toBeCloseTo(1);
  });
});

describe('preciseDuration', () => {
  it('keeps a decimal for short calls', () => {
    expect(preciseDuration(300)).toBe('0.3s');
    expect(preciseDuration(4200)).toBe('4.2s');
    expect(preciseDuration(182_000)).toBe('3m 2s');
  });
});

describe('viewWindow', () => {
  it('shows the whole run when not zoomed or when the window is wider than the run', () => {
    expect(viewWindow(0, 1000, null, null)).toEqual({ from: 0, to: 1000 });
    expect(viewWindow(0, 1000, 5000, 200)).toEqual({ from: 0, to: 1000 });
  });
  it('follows the end without an anchor and stays inside the run with one', () => {
    expect(viewWindow(0, 1000, 100, null)).toEqual({ from: 900, to: 1000 });
    expect(viewWindow(0, 1000, 100, 500)).toEqual({ from: 400, to: 500 });
    expect(viewWindow(0, 1000, 100, 10)).toEqual({ from: 0, to: 100 });
    expect(viewWindow(0, 1000, 100, 5000)).toEqual({ from: 900, to: 1000 });
  });
});

describe('invertScale', () => {
  it('finds the time at a position, across a shrunk idle stretch too', () => {
    const hour = 3_600_000;
    const scale = timeScale([[0, hour], [4 * hour, 5 * hour]], 0, 5 * hour);
    const t = 4.5 * hour;
    expect(invertScale(scale.place, 0, 5 * hour, scale.place(t))).toBeCloseTo(t, -2);
  });
});

describe('axisTicks', () => {
  it('lands on round times with room between labels', () => {
    const start = 600_000 * 100 + 30_000;
    const ticks = axisTicks(start, start + 17 * 60_000, 700);
    expect(ticks.every((t) => t % 120_000 === 0)).toBe(true);
    expect(ticks.length).toBeGreaterThan(5);
    expect(ticks.length).toBeLessThanOrEqual(9);
  });
});

describe('linkPaths', () => {
  const links = (text: string, cwd?: string) => linkPaths(text, cwd).filter((p) => typeof p !== 'string');
  it('finds paths with a line number and resolves them against the folder', () => {
    expect(links('  --> ffi/src/lib.rs:14:5', '/repo')).toEqual([{ text: 'ffi/src/lib.rs:14:5', path: '/repo/ffi/src/lib.rs', line: 14 }]);
    expect(links('see /abs/a.ts.')).toEqual([{ text: '/abs/a.ts', path: '/abs/a.ts', line: undefined }]);
  });
  it('leaves URLs, versions and relative paths with no folder alone', () => {
    expect(links('https://example.com/docs/a.html v0.4.0 crate-1.2.3', '/repo')).toEqual([]);
    expect(links('src/a.ts')).toEqual([]);
  });
  it('rebuilds the original text', () => {
    const text = 'error in src/a.ts:3 and ./b/c.py here';
    expect(linkPaths(text, '/r').map((p) => (typeof p === 'string' ? p : p.text)).join('')).toBe(text);
  });
});

describe('shortPaths and clusterMessages', () => {
  it('cuts long absolute paths to their last part', () => {
    expect(shortPaths('isolated in /Users/me/code/app/.claude/worktrees/wf_1-2, but no')).toBe('isolated in …/wf_1-2, but no');
    expect(shortPaths('see src/a.ts and /tmp/x')).toBe('see src/a.ts and /tmp/x');
  });

  it('shows messages with the same long opening under it once', () => {
    const list = [
      'This agent is isolated in the worktree /a/b/c/wf-1, but this command is too complex to verify',
      'This agent is isolated in the worktree /a/b/c/wf-2, but this command runs a string through trap',
      'no matches found: --include=*.rs',
    ];
    const clusters = clusterMessages(list, (m) => m);
    expect(clusters).toHaveLength(2);
    expect(clusters[0]!.shared).toBe('This agent is isolated in the worktree …/wf-1, but this command');
    expect(clusters[0]!.items.map((i) => i.rest)).toEqual(['is too complex to verify', 'runs a string through trap']);
    expect(clusters[1]).toEqual({ shared: '', items: [{ rest: list[2], item: list[2] }] });
  });
});

describe('axisTicks with folded stretches', () => {
  it('spaces ticks by the time actually drawn and keeps them out of folds', () => {
    const h = 3_600_000;
    const start = Date.UTC(2026, 0, 1, 10);
    const ticks = axisTicks(start, start + 5 * h, 600, 68, [[start + h, start + 4 * h]]);
    expect(ticks.every((t) => t <= start + h || t >= start + 4 * h)).toBe(true);
    expect(ticks.length).toBeGreaterThan(4);
  });
});

describe('commandTitle', () => {
  const wt = 'cd /Users/me/code/app/.claude/worktrees/wf_1-6 && ';
  it('drops setup and says what each step does', () => {
    expect(commandTitle(`${wt}git branch --show-current && cat crates/runtime/src/seal/envelope.rs`)).toBe('git branch --show-current · Read envelope.rs');
    expect(commandTitle(`${wt}sed -n 130,215p crates/server/src/main.rs && cat a/mod.rs`)).toBe('Read main.rs lines 130–215 · Read mod.rs');
    expect(commandTitle(`${wt}git status --short | head && git log --oneline -5`)).toBe('git status --short · git log --oneline -5');
    expect(commandTitle(`${wt}grep -rn "pub async fn reseal\\|put" crates/runtime/src | head -3`)).toBe('Search for “pub async fn reseal\\|put”');
    expect(commandTitle('. "$HOME/.cargo/env" && export RUST_LOG=1; cargo clippy --workspace -- -D warnings')).toBe('cargo clippy --workspace -- -D warnings');
  });

  it('keeps a plain command as it is, and an all-setup line too', () => {
    expect(commandTitle('make')).toBe('make');
    expect(commandTitle('cd /tmp')).toBe('cd /tmp');
    expect(describeTool('Bash', { command: `${wt}cargo test -p acme-runtime` }).title).toBe('cargo test -p acme-runtime');
  });
});

describe('commandTitle for commands agents do not describe', () => {
  it('says a loop that sleeps between looks is waiting, and for what', () => {
    expect(commandTitle('for i in {1..22}; do grep -q "^done" $T/m7.log && break; sleep 5; done; cat $T/m7.log')).toBe('Wait for m7.log · Read m7.log');
    expect(commandTitle('O=/tmp/run/build.log; until grep -q "^real" $O; do sleep 3; done')).toBe('Wait for build.log');
    expect(commandTitle('while pgrep -f cargo >/dev/null; do sleep 2; done')).toBe('Wait for a process to end');
    expect(commandTitle('while true; do sleep 2; done')).toBe('Wait for something to finish');
    expect(commandTitle('for f in a b; do cargo test -p $f; done')).toBe('cargo test -p $f');
  });

  it('names waiting, writing, editing and committing', () => {
    expect(commandTitle('sleep 115; wc -l $T/m7.log; date')).toBe('Wait 115s · Count lines in m7.log');
    expect(commandTitle("mkdir -p $H; cat > $H/t.sh <<'E'\nit's one\nE\n")).toBe('Write t.sh');
    expect(commandTitle("sed -i '' '/^use x;$/d' crates/store/src/parts.rs")).toBe('Edit parts.rs');
    expect(commandTitle('git add -A && git commit -qm "Name whole flows"')).toBe('Commit “Name whole flows”');
    expect(commandTitle('git commit -m "$(cat <<\'EOF\'\nName whole flows\n\nWhy\nEOF\n)"')).toBe('Commit “Name whole flows”');
  });

  it('drops launchers, file redirects and comments', () => {
    expect(commandTitle('bash $S/hv cargo test -p api > /tmp/x.log 2>&1')).toBe('cargo test -p api');
    expect(commandTitle('$H/k cargo test --profile quick')).toBe('cargo test --profile quick');
    expect(commandTitle('cat geo.rs 2>/dev/null')).toBe('Read geo.rs');
    expect(commandTitle("# don't stop here\ngit push")).toBe('git push');
  });

  it('does not take a quoted arrow for a file being written', () => {
    expect(commandTitle('echo "a > b"')).toBe('echo "a > b"');
  });

  it('keeps the main steps of a long chain and counts the rest', () => {
    expect(commandTitle('cat a.rs; cat b.rs; grep -n x a.rs; grep -n y b.rs; cargo check')).toBe('cargo check · Search for “x” +1 · Read a.rs, b.rs');
    expect(commandTitle('ls src; df -h; cp a b; mv c d; cargo test; git commit -m "Done"')).toBe('cp a b · cargo test · Commit “Done” · +3 more');
  });

  it('still says something when every step is housekeeping', () => {
    expect(commandTitle('mkdir -p out')).toBe('mkdir -p out');
  });
});

describe('commands with here-docs and long chains', () => {
  it('treats a here-doc as part of its command, not as commands of its own', () => {
    const cmd = "cd /a/b/c/wf && python3 - <<'EOF'\nimport os\nprint(os.getcwd())\nEOF\ncargo test -p x 2>&1 | tail -3";
    expect(commandTitle(cmd)).toBe('Run a Python script · cargo test -p x 2>&1');
  });
  it('puts each step of a long chain on its own line and leaves short ones alone', () => {
    expect(breakCommand('git status')).toBe('git status');
    expect(breakCommand('cd /Users/someone/projects/repo/.claude/worktrees/wf_fe3ac508-07d-6 && git status --short | head && git log --oneline -5'))
      .toBe('cd /Users/someone/projects/repo/.claude/worktrees/wf_fe3ac508-07d-6\n  && git status --short | head\n  && git log --oneline -5');
  });
});

describe('commands with variables set in front', () => {
  it('leaves out variables set for one command', () => {
    expect(commandTitle('PATH="$HOME/.cargo/bin:$PATH" cargo test -p acme-fault')).toBe('cargo test -p acme-fault');
    expect(commandTitle("RUST_LOG=debug FOO='a b' cargo run")).toBe('cargo run');
  });
});
