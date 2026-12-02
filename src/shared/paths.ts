/** Path helpers that accept both POSIX and Windows paths, as transcripts carry the paths of the machine that wrote them. */

const SEPARATOR = /[\\/]/;

export const isAbsolutePath = (p: string): boolean => /^(?:[\\/~]|[A-Za-z]:[\\/])/.test(p);

const separatorOf = (p: string): '/' | '\\' => (/^[A-Za-z]:\\|^\\\\/.test(p) || (p.includes('\\') && !p.includes('/')) ? '\\' : '/');

const trimEnd = (p: string): string => p.replace(/[\\/]+$/, '');

export function joinPath(dir: string | undefined, p: string): string {
  if (!dir || isAbsolutePath(p)) return p;
  const separator = separatorOf(dir);
  const rest = p.replace(/^\.[\\/]/, '');
  return `${trimEnd(dir)}${separator}${separator === '\\' ? rest.replaceAll('/', '\\') : rest}`;
}

export const baseName = (p: string): string => p.split(SEPARATOR).filter(Boolean).pop() ?? p;

export const splitPath = (p: string): [string, string] => {
  const at = Math.max(p.lastIndexOf('/'), p.lastIndexOf('\\'));
  return at < 0 ? ['', p] : [p.slice(0, at + 1), p.slice(at + 1)];
};

/** The part of `p` inside `dir`, or `p` itself when it is outside. */
export const relativeTo = (p: string, dir: string | undefined): string => {
  if (!dir) return p;
  const root = trimEnd(dir);
  return p.startsWith(root) && SEPARATOR.test(p.charAt(root.length)) ? p.slice(root.length + 1) : p;
};

/** The repository folder an agent worktree belongs to. */
export const outsideWorktree = (p: string): string => p.replace(/[\\/]\.claude[\\/]worktrees[\\/].*$/, '');

/** The part of `p` inside its agent worktree, or `p` itself when it is not in one. */
export const insideWorktree = (p: string): string => p.replace(/^.*[\\/]\.claude[\\/]worktrees[\\/][^\\/]+[\\/]/, '');

const LONG_PATH = String.raw`(?:[A-Za-z]:(?=\\))?([\\/])(?:[\w@.+-]+[\\/]){2,}([\w@.+-]+)`;

/** Cuts long absolute paths in prose to their last part, such as `…/file.ts`. */
export function shortenPaths(text: string, onlyAfterSpace = false): string {
  const pattern = new RegExp(onlyAfterSpace ? String.raw`(^|\s)${LONG_PATH}` : String.raw`(?<![\w.])()${LONG_PATH}`, 'g');
  return text.replace(pattern, (_match, lead: string, separator: string, last: string) => `${lead}…${separator}${last}`);
}
