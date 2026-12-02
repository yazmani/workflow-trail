import { isAbsolutePath } from '../../shared/paths';
import { useState } from 'preact/hooks';
import { humanKey } from './format';
import { inline, Markdown } from './markdown';

const LONG_TEXT = 700;

/** Long prose starts clipped so one verbose field cannot push everything else off the screen. */
export function Prose({ text }: { text: string }) {
  const [open, setOpen] = useState(false);
  const long = text.length > LONG_TEXT;
  return (
    <div class={long && !open ? 'prose clipped' : 'prose'}>
      <Markdown text={text} />
      {long && <button class="linkish" onClick={() => setOpen(!open)}>{open ? 'Show less' : 'Show all'}</button>}
    </div>
  );
}

const PREVIEW_MAX = 40;
const PREVIEW_FACTS = 3;
const TITLE_KEYS = ['title', 'name', 'label', 'id', 'key', 'file', 'path'];
const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const isScalar = (v: unknown): boolean => v === null || ['string', 'number', 'boolean'].includes(typeof v);
const SEVERITY = /^(critical|blocker|high|medium|moderate|low|minor|info|nit)$/i;

function severityTone(value: string): string {
  if (/critical|blocker|high/i.test(value)) return 'tone-bad';
  if (/medium|moderate/i.test(value)) return 'tone-warn';
  return 'tone-quiet';
}

function Entry({ value, open, index }: { value: Record<string, unknown>; open: boolean; index: number }) {
  const titleKey = TITLE_KEYS.find((k) => typeof value[k] === 'string' || typeof value[k] === 'number');
  const title = titleKey ? String(value[titleKey]) : `Item ${index + 1}`;
  const severityField = Object.entries(value).find(([k, v]) => /severity|priority/i.test(k) && typeof v === 'string' && SEVERITY.test(v));
  const severity = severityField?.[1] as string | undefined;
  const rest = Object.fromEntries(Object.entries(value).filter(([k]) => k !== titleKey && k !== severityField?.[0]));
  // A few short facts on the closed row, so a list of results can be scanned without opening each one.
  const preview = Object.values(rest)
    .flatMap((v) => (isRecord(v) ? Object.values(v) : [v]))
    .filter((v): v is string | number => (typeof v === 'string' && v.length > 0 && v.length <= PREVIEW_MAX && !v.includes('\n') && !isAbsolutePath(v)) || typeof v === 'number')
    .slice(0, PREVIEW_FACTS);
  return (
    <details class="entry" open={open}>
      <summary>
        {severity && <span class={`chip ${severityTone(severity)}`}>{severity}</span>}
        <span class="entry-title">{title}</span>
        {preview.length > 0 && <span class="entry-preview">{preview.map(String).join(' · ')}</span>}
      </summary>
      <Value value={rest} />
    </details>
  );
}

/** Shows any result as labelled, readable content. Raw JSON never reaches the screen. */
export function Value({ value }: { value: unknown }) {
  if (value === null || value === undefined) return <span class="muted">None</span>;
  if (typeof value === 'string') {
    if (!value.trim()) return <span class="muted">Empty</span>;
    return value.length < 90 && !value.includes('\n') ? <span class="scalar">{inline(value)}</span> : <Prose text={value} />;
  }
  if (typeof value === 'number') return <span class="scalar">{value.toLocaleString('en-US')}</span>;
  if (typeof value === 'boolean') {
    return <span class={`chip ${value ? 'tone-good' : 'tone-bad'}`}>{value ? 'Yes' : 'No'}</span>;
  }
  if (Array.isArray(value)) {
    if (value.length === 0) return <span class="muted">None</span>;
    if (value.every(isScalar)) {
      return <ul class="plain-list">{value.map((v) => <li><Value value={v} /></li>)}</ul>;
    }
    return (
      <div class="entries">
        {value.map((v, i) => (isRecord(v) ? <Entry value={v} open={value.length <= 2} index={i} /> : <Value value={v} />))}
      </div>
    );
  }
  if (isRecord(value)) {
    const fields = Object.entries(value);
    if (fields.length === 0) return <span class="muted">None</span>;
    return (
      <dl class="fields">
        {fields.map(([key, v]) => (
          <div class={isScalar(v) && !(typeof v === 'string' && (v.length >= 90 || v.includes('\n'))) ? 'field inline' : 'field'}>
            <dt>{humanKey(key)}</dt>
            <dd><Value value={v} /></dd>
          </div>
        ))}
      </dl>
    );
  }
  return <span class="scalar">{String(value)}</span>;
}
