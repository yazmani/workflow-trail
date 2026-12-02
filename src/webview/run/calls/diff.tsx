/** Edits shown as diffs. */
import { useContext, useMemo, useState } from 'preact/hooks';
import { type DiffFile, type DiffRow, highlightLines, langFor, parseNumbered, type Token, wordChange } from '../../ui/code';
import { diffLines } from '../../ui/format';
import { splitPath } from '../../../shared/paths';
import { KEEP_CONTEXT, type OpenFile, resolve, shown, Tokens, WrapContext } from './code';

interface ShownRow extends DiffRow {
  tokens: Token[];
  mark?: [number, number];
}

type Item = { kind: 'row'; row: ShownRow } | { kind: 'fold'; rows: ShownRow[] };

/** Highlights each side of a hunk as a whole, so strings and comments that span lines stay coloured right. */
function shade(rows: DiffRow[], lang: string | undefined): ShownRow[] {
  const oldSide = rows.filter((r) => r.op !== '+');
  const newSide = rows.filter((r) => r.op !== '-');
  const oldTokens = highlightLines(oldSide.map((r) => r.text).join('\n'), lang);
  const newTokens = highlightLines(newSide.map((r) => r.text).join('\n'), lang);
  let o = 0;
  let n = 0;
  const shown: ShownRow[] = rows.map((r) => {
    const tokens = r.op === '+' ? newTokens[n++] : r.op === '-' ? oldTokens[o++] : (o++, newTokens[n++]);
    return { ...r, tokens: tokens ?? [{ text: r.text }] };
  });
  // A block of removed lines followed by as many added ones: mark the words that changed in each pair.
  for (let i = 0; i < shown.length; ) {
    if (shown[i]!.op !== '-') {
      i++;
      continue;
    }
    let del = i;
    while (del < shown.length && shown[del]!.op === '-') del++;
    let add = del;
    while (add < shown.length && shown[add]!.op === '+') add++;
    if (add - del === del - i) {
      for (let k = 0; k < del - i; k++) {
        const change = wordChange(shown[i + k]!.text, shown[del + k]!.text);
        if (change) {
          shown[i + k]!.mark = change.del;
          shown[del + k]!.mark = change.add;
        }
      }
    }
    i = add;
  }
  return shown;
}

function foldUnchanged(rows: ShownRow[]): Item[] {
  const items: Item[] = [];
  let i = 0;
  while (i < rows.length) {
    if (rows[i]!.op !== ' ') {
      items.push({ kind: 'row', row: rows[i++]! });
      continue;
    }
    let j = i;
    while (j < rows.length && rows[j]!.op === ' ') j++;
    const run = rows.slice(i, j);
    const head = i === 0 ? 0 : KEEP_CONTEXT;
    const tail = j === rows.length ? 0 : KEEP_CONTEXT;
    if (run.length > head + tail + 2) {
      run.slice(0, head).forEach((row) => items.push({ kind: 'row', row }));
      items.push({ kind: 'fold', rows: run.slice(head, run.length - tail) });
      run.slice(run.length - tail).forEach((row) => items.push({ kind: 'row', row }));
    } else run.forEach((row) => items.push({ kind: 'row', row }));
    i = j;
  }
  return items;
}

function DiffRows({ rows, fold, onLine }: { rows: ShownRow[]; fold: boolean; onLine?: (line: number) => void }) {
  const [opened, setOpened] = useState<Set<number>>(new Set());
  const items = fold ? foldUnchanged(rows) : rows.map((row): Item => ({ kind: 'row', row }));
  return (
    <>
      {items.map((item, i) => {
        if (item.kind === 'fold' && !opened.has(i)) {
          return (
            <button class="cv-fold" onClick={() => setOpened(new Set(opened).add(i))}>
              ⋯ {item.rows.length} unchanged {item.rows.length === 1 ? 'line' : 'lines'}
            </button>
          );
        }
        const list = item.kind === 'fold' ? item.rows : [item.row];
        return list.map((row) => (
          <div class={`cv-row d-${row.op === '+' ? 'add' : row.op === '-' ? 'del' : 'same'}`}>
            <span class="cv-no">{row.old ?? ''}</span>
            {onLine && row.new !== undefined
              ? <button class="cv-no" onClick={() => onLine(row.new!)} title={`Open at line ${row.new}`}>{row.new}</button>
              : <span class="cv-no">{row.new ?? ''}</span>}
            <span class="cv-op" aria-hidden="true">{row.op === ' ' ? '' : row.op === '-' ? '−' : '+'}</span>
            <span class="cv-text">
              <Tokens tokens={row.tokens} mark={row.mark ? { range: row.mark, cls: row.op === '+' ? 'wd-add' : 'wd-del' } : undefined} />
            </span>
          </div>
        ));
      })}
    </>
  );
}

const BLOCKS = 5;

/** Five blocks split between added and removed, the way code review tools sum up a file. */
function ChangeBar({ added, removed }: { added: number; removed: number }) {
  const total = added + removed;
  const green = total ? Math.round((added / total) * BLOCKS) : 0;
  return (
    <span class="change-bar" aria-label={`${added} added, ${removed} removed`}>
      <span class="num add-count">+{added}</span>
      <span class="num del-count">−{removed}</span>
      <span class="blocks" aria-hidden="true">
        {Array.from({ length: BLOCKS }, (_, i) => <i class={i < green ? 'b-add' : i < (total ? BLOCKS : 0) ? 'b-del' : ''} />)}
      </span>
    </span>
  );
}

export function FileHead({ path, note, range, added, removed, open, onToggle, onOpen }: {
  path: string;
  note?: string;
  /** Which lines are shown, such as "lines 130–215". */
  range?: string;
  added?: number;
  removed?: number;
  open: boolean;
  onToggle?: () => void;
  onOpen?: () => void;
}) {
  const [dir, base] = splitPath(path);
  return (
    <div class="file-head">
      {onToggle && <button class={`file-toggle${open ? ' open' : ''}`} onClick={onToggle} aria-expanded={open} aria-label={open ? 'Fold this file' : 'Show this file'}>›</button>}
      <span class="file-path" title={path}>
        {dir && <span class="file-dir">{dir}</span>}
        <span class="file-base">{base}</span>
      </span>
      {note && <span class={`file-note note-${note}`}>{note}</span>}
      {range && <span class="file-range num">{range}</span>}
      <span class="spacer" />
      {added !== undefined && removed !== undefined && <ChangeBar added={added} removed={removed} />}
      {onOpen && <button class="quiet-btn file-open" onClick={onOpen}>Open</button>}
    </div>
  );
}

function HunkHead({ rows, context }: { rows: DiffRow[]; context: string }) {
  const first = rows.find((r) => r.new !== undefined)?.new ?? rows.find((r) => r.old !== undefined)?.old;
  return (
    <div class="cv-hunk">
      {first !== undefined && <span class="cv-hunk-range num">line {first}</span>}
      {context && <span class="cv-hunk-ctx">{context}</span>}
    </div>
  );
}

/** One file of a unified diff, with both line numbers, coloured code and the changed words marked. */
function DiffFileView({ file, cwd, openFile, startOpen }: { file: DiffFile; cwd?: string; openFile: OpenFile; startOpen: boolean }) {
  const wrap = useContext(WrapContext);
  const [open, setOpen] = useState(startOpen);
  const lang = langFor(file.path);
  const hunks = useMemo(() => (open ? file.hunks.map((h) => ({ context: h.context, rows: shade(h.rows, lang) })) : []), [file, open, lang]);
  const full = resolve(file.path, cwd);
  return (
    <div class="file-card">
      <FileHead
        path={file.oldPath ? `${file.oldPath} → ${file.path}` : file.path}
        note={file.note}
        added={file.added}
        removed={file.removed}
        open={open}
        onToggle={() => setOpen(!open)}
        onOpen={() => openFile(full)}
      />
      {open && (
        <div class={`cv diff-cv${wrap ? ' wrap' : ''}`}>
          <div class="cv-body">
            {hunks.map((h) => (
              <>
                <HunkHead rows={h.rows} context={h.context} />
                <DiffRows rows={h.rows} fold={false} onLine={(line) => openFile(full, line)} />
              </>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}

export function DiffFiles({ files, cwd, openFile }: { files: DiffFile[]; cwd?: string; openFile: OpenFile }) {
  const added = files.reduce((n, f) => n + f.added, 0);
  const removed = files.reduce((n, f) => n + f.removed, 0);
  let budget = 600;
  return (
    <div class="diff-files">
      {files.length > 1 && (
        <p class="diff-summary">
          <strong>{files.length} files changed</strong>
          <span class="num add-count">+{added}</span>
          <span class="num del-count">−{removed}</span>
        </p>
      )}
      {files.map((file) => {
        // Open files until the first few hundred lines are shown; the rest wait for a click.
        const size = file.hunks.reduce((n, h) => n + h.rows.length, 0);
        const startOpen = budget > 0;
        budget -= size;
        return <DiffFileView file={file} cwd={cwd} openFile={openFile} startOpen={startOpen} />;
      })}
    </div>
  );
}

/** The line in the edited file where the new text starts, read from the numbered snippet the Edit tool returns. */
function editStart(after: string, output: string | undefined): number | undefined {
  const snippet = output ? parseNumbered(output.slice(output.indexOf('\n') + 1)) : undefined;
  const first = after.split('\n').find((l) => l.trim());
  if (!snippet || first === undefined) return undefined;
  const at = snippet.lines.findIndex((l) => l === first);
  if (at < 0) return undefined;
  return snippet.numbers[at]! - after.split('\n').indexOf(first);
}

/** An Edit call as a reviewed change: file, counts, line numbers when known, and only the lines around the change. */
export function EditView({ path, before, after, output, cwd, openFile, replaceAll }: {
  path: string;
  before: string;
  after: string;
  output?: string;
  cwd?: string;
  openFile: OpenFile;
  replaceAll?: boolean;
}) {
  const wrap = useContext(WrapContext);
  const lang = langFor(path);
  const rows = useMemo(() => {
    const start = editStart(after, output);
    let o = start ?? 0;
    let n = start ?? 0;
    const raw: DiffRow[] = diffLines(before, after).map((d) => {
      if (start === undefined) return { op: d.op, text: d.text };
      if (d.op === '+') return { op: d.op, text: d.text, new: n++ };
      if (d.op === '-') return { op: d.op, text: d.text, old: o++ };
      return { op: d.op, text: d.text, old: o++, new: n++ };
    });
    return shade(raw, lang);
  }, [before, after, output, lang]);
  const added = rows.filter((r) => r.op === '+').length;
  const removed = rows.filter((r) => r.op === '-').length;
  const full = resolve(path, cwd);
  return (
    <div class="file-card">
      <FileHead path={shown(path, cwd)} note={replaceAll ? 'every match' : undefined} added={added} removed={removed} open onOpen={() => openFile(full)} />
      <div class={`cv diff-cv${wrap ? ' wrap' : ''}${rows.some((r) => r.new !== undefined) ? '' : ' no-numbers'}`}>
        <div class="cv-body">
          <DiffRows rows={rows} fold onLine={(line) => openFile(full, line)} />
        </div>
      </div>
    </div>
  );
}
