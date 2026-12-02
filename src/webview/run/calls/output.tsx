/** Tool output: plain text, search results and file reads. */
import type { ComponentChildren } from 'preact';
import { useContext, useMemo, useState } from 'preact/hooks';
import { commandReads } from '../../../core/tools';
import { highlightLines, langFor, parseGrep, parseNumbered, type ReadPiece, readsLang, splitDiffs, splitReads, stripAnsi } from '../../ui/code';
import { linkPaths } from '../../ui/format';
import { CodeBlock, FIRST_LINES, MoreLines, type OpenFile, resolve, shown, Tokens, WrapContext } from './code';
import { DiffFiles, FileHead } from './diff';

const STAT = /(\| +\d+ )(\+*)(-*)$|\b(\d+ insertions?\(\+\))|\b(\d+ deletions?\(-\))/gm;

/** Colours the plus and minus bars of a git diffstat, the one picture plain output often carries. */
function decorate(text: string): ComponentChildren {
  if (!text.includes('|') && !text.includes('(+)') && !text.includes('(-)')) return text;
  const out: ComponentChildren[] = [];
  let last = 0;
  for (const m of text.matchAll(STAT)) {
    if (m.index > last) out.push(text.slice(last, m.index));
    if (m[1] !== undefined) out.push(m[1], <span class="add-count">{m[2]}</span>, <span class="del-count">{m[3]}</span>);
    else if (m[4]) out.push(<span class="add-count">{m[4]}</span>);
    else out.push(<span class="del-count">{m[5]}</span>);
    last = m.index + m[0].length;
  }
  if (last < text.length) out.push(text.slice(last));
  return <>{out}</>;
}

/** Plain output with file paths that open in the editor. */
function PlainOutput({ text, failed, cwd, openFile }: { text: string; failed: boolean; cwd?: string; openFile: OpenFile }) {
  const wrap = useContext(WrapContext);
  const [all, setAll] = useState(false);
  const lines = text.split('\n');
  const shown = all || lines.length <= FIRST_LINES * 2 ? text : lines.slice(0, FIRST_LINES * 2).join('\n');
  const parts = useMemo(() => linkPaths(shown, cwd), [shown, cwd]);
  return (
    <div class={`cv output-cv${wrap ? ' wrap' : ''}${failed ? ' failed' : ''}`}>
      <pre class="cv-pre">
        {parts.map((part) => (typeof part === 'string'
          ? decorate(part)
          : <button class="path-link" title={`Open ${part.path}`} onClick={() => openFile(part.path, part.line)}>{part.text}</button>))}
      </pre>
      {shown !== text && <MoreLines hidden={lines.length - FIRST_LINES * 2} onShow={() => setAll(true)} />}
    </div>
  );
}

function GrepView({ text, cwd, openFile }: { text: string; cwd?: string; openFile: OpenFile }) {
  const wrap = useContext(WrapContext);
  const files = useMemo(() => parseGrep(text), [text]);
  if (!files) return null;
  return (
    <div class="diff-files">
      {files.map((file) => {
        const lang = langFor(file.path);
        const full = resolve(file.path, cwd);
        return (
          <div class="file-card">
            <FileHead path={file.path} range={`${file.hits.length} ${file.hits.length === 1 ? 'hit' : 'hits'}`} open onOpen={() => openFile(full)} />
            <div class={`cv${wrap ? ' wrap' : ''}`}>
              <div class="cv-body">
                {file.hits.map((hit) => (
                  <div class="cv-row">
                    <button class="cv-no" onClick={() => openFile(full, hit.line)} title={`Open at line ${hit.line}`}>{hit.line}</button>
                    <span class="cv-text"><Tokens tokens={highlightLines(hit.text, lang)[0] ?? []} /></span>
                  </div>
                ))}
              </div>
            </div>
          </div>
        );
      })}
    </div>
  );
}

/** A file a command printed, shown as that file: its name, its line numbers when the command says them, its colours. */
function ReadCard({ piece, cwd, openFile }: { piece: ReadPiece; cwd?: string; openFile: OpenFile }) {
  const { read, text } = piece;
  const full = resolve(read.path, cwd);
  const lang = langFor(read.path);
  const numbered = useMemo(() => (read.numbered ? parseNumbered(text) : undefined), [read, text]);
  const from = read.filtered ? undefined : read.from;
  const count = text ? text.split('\n').length : 0;
  const first = numbered?.numbers[0] ?? from;
  const lastNo = numbered ? numbered.numbers[numbered.numbers.length - 1] : from !== undefined ? from + count - 1 : undefined;
  const range = first !== undefined && lastNo !== undefined && !(first === 1 && read.lines === undefined && !numbered) ? `lines ${first}–${lastNo}` : undefined;
  const onLine = (line: number) => openFile(full, line);
  return (
    <div class="file-card">
      <FileHead path={shown(read.path, cwd)} range={range ?? (read.filtered ? 'filtered' : undefined)} open onOpen={() => openFile(full, first)} />
      {!text
        ? <p class="muted output-empty file-empty">Empty.</p>
        : numbered
          ? <CodeBlock code={numbered.lines.join('\n')} numbers={numbered.numbers} lang={lang} onLine={onLine} />
          : <CodeBlock code={text} lang={lang} start={from} numbered={from !== undefined} onLine={from !== undefined ? onLine : undefined} />}
    </div>
  );
}

/** Any tool output, shown as what it is: diffs as diffs, search hits by file, the rest as text with live paths. */
export function OutputView({ text, failed, cwd, openFile, command }: { text?: string; failed: boolean; cwd?: string; openFile: OpenFile; command?: string }) {
  const clean = useMemo(() => stripAnsi(text ?? ''), [text]);
  const segments = useMemo(() => splitDiffs(clean), [clean]);
  const reads = useMemo(() => (command ? commandReads(command) : undefined), [command]);
  if (!clean.trim()) return <p class="muted output-empty">No output.</p>;
  const plainText = segments.length === 1 && segments[0]!.type === 'text';
  if (!failed && plainText && reads?.reads.length) {
    // A command that printed files: show each file as code, with its own line numbers when they are known.
    const pieces = splitReads(clean.replace(/^\n+|\n+$/g, ''), reads);
    if (pieces) return <div class="diff-files">{pieces.map((piece) => <ReadCard piece={piece} cwd={cwd} openFile={openFile} />)}</div>;
    const lang = readsLang(reads.reads);
    if (lang) return <CodeBlock code={clean.replace(/^\n+|\n+$/g, '')} lang={lang} numbered={false} />;
  }
  if (!failed && plainText && parseGrep(clean)) return <GrepView text={clean} cwd={cwd} openFile={openFile} />;
  return (
    <>
      {segments.map((segment) => (segment.type === 'diff'
        ? <DiffFiles files={segment.files} cwd={cwd} openFile={openFile} />
        : <PlainOutput text={segment.text.replace(/^\n+|\n+$/g, '')} failed={failed} cwd={cwd} openFile={openFile} />))}
    </>
  );
}
