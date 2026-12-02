import type { ComponentChildren } from 'preact';
import { highlightLines, langForFence } from './code';

/** A fenced block, coloured for the language its fence names; diff fences get added and removed lines marked. */
function Fenced({ info, body }: { info: string; body: string }) {
  if (/^(diff|patch)\b/i.test(info.trim())) {
    return (
      <pre class="code md-code">
        {body.split('\n').map((line) => (
          <div class={line.startsWith('+') && !line.startsWith('+++') ? 'd-add' : line.startsWith('-') && !line.startsWith('---') ? 'd-del' : line.startsWith('@@') ? 'd-hunk' : undefined}>{line || ' '}</div>
        ))}
      </pre>
    );
  }
  const lines = highlightLines(body, langForFence(info));
  return (
    <pre class="code md-code">
      {lines.map((tokens, i) => (
        <>
          {i > 0 && '\n'}
          {tokens.map((t) => (t.cls ? <span class={t.cls}>{t.text}</span> : t.text))}
        </>
      ))}
    </pre>
  );
}

/** Renders agent prose to elements, never to HTML strings, so transcript text cannot inject markup. */
export function inline(text: string): ComponentChildren[] {
  const out: ComponentChildren[] = [];
  const pattern = /(`[^`\n]+`)|(\*\*[^*\n]+\*\*)|(\[[^\]\n]+\]\(https?:\/\/[^)\s]+\))|(\*[^*\s][^*\n]*\*)/g;
  let last = 0;
  for (const m of text.matchAll(pattern)) {
    const at = m.index;
    if (at > last) out.push(text.slice(last, at));
    const token = m[0];
    if (m[1]) out.push(<code>{token.slice(1, -1)}</code>);
    else if (m[2]) out.push(<strong>{inline(token.slice(2, -2))}</strong>);
    else if (m[3]) {
      const split = token.indexOf('](');
      out.push(<a href={token.slice(split + 2, -1)}>{token.slice(1, split)}</a>);
    } else out.push(<em>{token.slice(1, -1)}</em>);
    last = at + token.length;
  }
  if (last < text.length) out.push(text.slice(last));
  return out;
}

const LIST_ITEM = /^(\s*)([-*+]|\d+[.)])\s+(.*)$/;
const TABLE_RULE = /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$/;
const cells = (row: string): string[] => row.trim().replace(/^\||\|$/g, '').split('|').map((c) => c.trim());

export function Markdown({ text }: { text: string }) {
  const lines = text.split('\n');
  const blocks: ComponentChildren[] = [];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i]!;
    if (!line.trim()) {
      i++;
      continue;
    }
    const fence = /^\s*(```|~~~)(.*)$/.exec(line);
    if (fence) {
      const body: string[] = [];
      i++;
      while (i < lines.length && !lines[i]!.trim().startsWith(fence[1]!)) body.push(lines[i++]!);
      i++;
      blocks.push(<Fenced info={fence[2] ?? ''} body={body.join('\n')} />);
      continue;
    }
    const heading = /^(#{1,6})\s+(.*)$/.exec(line);
    if (heading) {
      blocks.push(<p class={`md-h md-h${Math.min(heading[1]!.length, 3)}`}>{inline(heading[2]!)}</p>);
      i++;
      continue;
    }
    if (line.includes('|') && i + 1 < lines.length && TABLE_RULE.test(lines[i + 1]!) && lines[i + 1]!.includes('-')) {
      const head = cells(line);
      i += 2;
      const rows: string[][] = [];
      while (i < lines.length && lines[i]!.includes('|')) rows.push(cells(lines[i++]!));
      blocks.push(
        <div class="md-table">
          <table>
            <thead><tr>{head.map((c) => <th>{inline(c)}</th>)}</tr></thead>
            <tbody>{rows.map((r) => <tr>{r.map((c) => <td>{inline(c)}</td>)}</tr>)}</tbody>
          </table>
        </div>,
      );
      continue;
    }
    const item = LIST_ITEM.exec(line);
    if (item) {
      const ordered = /\d/.test(item[2]!);
      const entries: { depth: number; text: string }[] = [];
      while (i < lines.length) {
        const current = LIST_ITEM.exec(lines[i]!);
        if (current) {
          entries.push({ depth: current[1]!.length >= 2 ? 1 : 0, text: current[3]! });
          i++;
        } else if (lines[i]!.trim() && /^\s+/.test(lines[i]!) && entries.length) {
          entries[entries.length - 1]!.text += ` ${lines[i]!.trim()}`;
          i++;
        } else break;
      }
      const children = entries.map((e) => <li class={e.depth ? 'nested' : undefined}>{inline(e.text)}</li>);
      blocks.push(ordered ? <ol>{children}</ol> : <ul>{children}</ul>);
      continue;
    }
    if (line.startsWith('>')) {
      const quote: string[] = [];
      while (i < lines.length && lines[i]!.startsWith('>')) quote.push(lines[i++]!.replace(/^>\s?/, ''));
      blocks.push(<blockquote>{inline(quote.join(' '))}</blockquote>);
      continue;
    }
    const paragraph: string[] = [];
    while (
      i < lines.length && lines[i]!.trim() && !LIST_ITEM.test(lines[i]!) &&
      !/^(#{1,6}\s|\s*```|\s*~~~|>)/.test(lines[i]!)
    ) paragraph.push(lines[i++]!);
    blocks.push(<p>{inline(paragraph.join(' '))}</p>);
  }
  return <div class="md">{blocks}</div>;
}
