/** Code and command views for a call: highlighted, wrapped on request, long ones clipped. */
import { type ComponentChildren, createContext } from 'preact';
import { useContext, useMemo, useState } from 'preact/hooks';
import { breakCommand } from '../../../core/tools';
import { highlightLines, langFor, parseNumbered, type Token } from '../../ui/code';

export type OpenFile = (path: string, line?: number) => void;

/** Whether long lines wrap; one switch for every code view in the inspector. */
export const WrapContext = createContext(false);

/** Long views start with this many lines, so a huge output cannot freeze the panel. */
export const FIRST_LINES = 400;
/** Unchanged lines inside an edit beyond this are folded, keeping a few around each change. */
export const KEEP_CONTEXT = 3;

export const resolve = (path: string, cwd?: string): string => (path.startsWith('/') || !cwd ? path : `${cwd.replace(/\/$/, '')}/${path}`);
/** A path as a person would say it: inside the working folder or the agent's worktree, the part after it. */
export const shown = (path: string, cwd?: string): string => {
  const inWorktree = path.replace(/^.*\/\.claude\/worktrees\/[^/]+\//, '');
  if (inWorktree !== path) return inWorktree;
  const root = cwd?.replace(/\/$/, '');
  return root && path.startsWith(`${root}/`) ? path.slice(root.length + 1) : path;
};
export const splitPath = (path: string): [string, string] => {
  const at = path.lastIndexOf('/');
  return at < 0 ? ['', path] : [path.slice(0, at + 1), path.slice(at + 1)];
};

export function Tokens({ tokens, mark }: { tokens: Token[]; mark?: { range: [number, number]; cls: string } }) {
  if (!tokens.length) return <>{' '}</>;
  if (!mark) return <>{tokens.map((t) => (t.cls ? <span class={t.cls}>{t.text}</span> : t.text))}</>;
  // Split tokens where the changed words start and end, and mark what lies between.
  const out: ComponentChildren[] = [];
  let at = 0;
  const [a, b] = mark.range;
  for (const t of tokens) {
    const end = at + t.text.length;
    const cuts = [at, Math.min(Math.max(a, at), end), Math.min(Math.max(b, at), end), end];
    for (let i = 0; i < 3; i++) {
      const piece = t.text.slice(cuts[i]! - at, cuts[i + 1]! - at);
      if (!piece) continue;
      const span = t.cls ? <span class={t.cls}>{piece}</span> : piece;
      out.push(i === 1 ? <mark class={mark.cls}>{span}</mark> : span);
    }
    at = end;
  }
  return <>{out}</>;
}

export function MoreLines({ hidden, onShow }: { hidden: number; onShow: () => void }) {
  return <button class="cv-more" onClick={onShow}>Show {hidden.toLocaleString('en-US')} more lines</button>;
}

/** Highlighted code with line numbers, the way an editor shows it. */
export function CodeBlock({ code, lang, numbers, start = 1, numbered = true, onLine }: {
  code: string;
  lang?: string;
  numbers?: number[];
  start?: number;
  numbered?: boolean;
  onLine?: (line: number) => void;
}) {
  const wrap = useContext(WrapContext);
  const [all, setAll] = useState(false);
  const lines = useMemo(() => highlightLines(code.replace(/\n$/, ''), lang), [code, lang]);
  const shown = all ? lines : lines.slice(0, FIRST_LINES);
  return (
    <div class={`cv${wrap ? ' wrap' : ''}${numbered ? '' : ' bare'}`}>
      <div class="cv-body">
        {shown.map((tokens, i) => {
          const no = numbers?.[i] ?? start + i;
          return (
            <div class="cv-row">
              {numbered && (onLine
                ? <button class="cv-no" onClick={() => onLine(no)} title={`Open at line ${no}`}>{no}</button>
                : <span class="cv-no">{no}</span>)}
              <span class="cv-text"><Tokens tokens={tokens} /></span>
            </div>
          );
        })}
      </div>
      {!all && lines.length > FIRST_LINES && <MoreLines hidden={lines.length - FIRST_LINES} onShow={() => setAll(true)} />}
    </div>
  );
}

/** The command as typed, one step per line, highlighted as shell. */
export function CommandBlock({ command }: { command: string }) {
  const wrap = useContext(WrapContext);
  const lines = useMemo(() => highlightLines(breakCommand(command), 'bash'), [command]);
  return (
    <div class={`cv command-cv${wrap ? ' wrap' : ''}`}>
      <div class="cv-body">
        {lines.map((tokens, i) => (
          <div class="cv-row">
            <span class="cv-prompt" aria-hidden="true">{i === 0 ? '$' : ''}</span>
            <span class="cv-text"><Tokens tokens={tokens} /></span>
          </div>
        ))}
      </div>
    </div>
  );
}

/** A Read result: the file's own line numbers, coloured for its language. */
export function FileContent({ text, path, cwd, openFile }: { text: string; path?: string; cwd?: string; openFile: OpenFile }) {
  const parsed = useMemo(() => parseNumbered(text), [text]);
  if (!parsed) return null;
  return (
    <>
      <CodeBlock code={parsed.lines.join('\n')} numbers={parsed.numbers} lang={langFor(path)} onLine={path ? (line) => openFile(resolve(path, cwd), line) : undefined} />
      {parsed.rest && <p class="muted output-note">{parsed.rest.replace(/<\/?system-reminder>/g, '').trim()}</p>}
    </>
  );
}
