import { describe, expect, it } from 'vitest';
import { baseName, insideWorktree, isAbsolutePath, joinPath, outsideWorktree, relativeTo, shortenPaths, splitPath } from '../src/shared/paths';
import { linkPaths } from '../src/webview/ui/format';

describe('paths from either platform', () => {
  it('knows absolute paths', () => {
    expect(isAbsolutePath('/home/me/app')).toBe(true);
    expect(isAbsolutePath('C:\\Users\\me\\app')).toBe(true);
    expect(isAbsolutePath('c:/Users/me/app')).toBe(true);
    expect(isAbsolutePath('~/app')).toBe(true);
    expect(isAbsolutePath('src/app.ts')).toBe(false);
    expect(isAbsolutePath('.\\src\\app.ts')).toBe(false);
  });

  it('joins with the folder’s own separator', () => {
    expect(joinPath('/home/me/app/', './src/a.ts')).toBe('/home/me/app/src/a.ts');
    expect(joinPath('C:\\Users\\me\\app', 'src\\a.ts')).toBe('C:\\Users\\me\\app\\src\\a.ts');
    expect(joinPath('C:\\Users\\me\\app', './src/a.ts')).toBe('C:\\Users\\me\\app\\src\\a.ts');
    expect(joinPath('C:\\Users\\me\\app', 'D:\\other\\b.ts')).toBe('D:\\other\\b.ts');
    expect(joinPath(undefined, 'src/a.ts')).toBe('src/a.ts');
  });

  it('splits off the file name', () => {
    expect(baseName('C:\\Users\\me\\app\\a.ts')).toBe('a.ts');
    expect(baseName('/home/me/app/')).toBe('app');
    expect(splitPath('C:\\Users\\me\\a.ts')).toEqual(['C:\\Users\\me\\', 'a.ts']);
    expect(splitPath('a.ts')).toEqual(['', 'a.ts']);
  });

  it('makes paths relative to a folder only when inside it', () => {
    expect(relativeTo('C:\\Users\\me\\app\\src\\a.ts', 'C:\\Users\\me\\app')).toBe('src\\a.ts');
    expect(relativeTo('/home/me/app/src/a.ts', '/home/me/app/')).toBe('src/a.ts');
    expect(relativeTo('/home/me/apple/a.ts', '/home/me/app')).toBe('/home/me/apple/a.ts');
  });

  it('sees through agent worktrees', () => {
    expect(outsideWorktree('C:\\code\\shop\\.claude\\worktrees\\wf_1-2')).toBe('C:\\code\\shop');
    expect(insideWorktree('C:\\code\\shop\\.claude\\worktrees\\wf_1-2\\src\\a.ts')).toBe('src\\a.ts');
    expect(insideWorktree('/code/shop/.claude/worktrees/wf_1-2/src/a.ts')).toBe('src/a.ts');
  });

  it('shortens long paths in prose', () => {
    expect(shortenPaths('see C:\\Users\\me\\code\\app\\a.ts for details')).toBe('see …\\a.ts for details');
    expect(shortenPaths('see /Users/me/code/app/a.ts for details')).toBe('see …/a.ts for details');
    expect(shortenPaths('cat C:\\Users\\me\\code\\a.ts', true)).toBe('cat …\\a.ts');
  });

  it('links Windows paths in tool output', () => {
    const parts = linkPaths('error in C:\\Users\\me\\app\\src\\a.ts:12 and src/b.ts', 'C:\\Users\\me\\app');
    expect(parts).toEqual([
      'error in ',
      { text: 'C:\\Users\\me\\app\\src\\a.ts:12', path: 'C:\\Users\\me\\app\\src\\a.ts', line: 12 },
      ' and ',
      { text: 'src/b.ts', path: 'C:\\Users\\me\\app\\src\\b.ts', line: undefined },
    ]);
  });
});
