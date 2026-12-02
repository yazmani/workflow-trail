/** Reads a workflow script's `meta` block without running the script. */
export interface ScriptMeta {
  name?: string;
  description?: string;
  phases: { title: string; detail?: string }[];
}

const QUOTED = `'((?:[^'\\\\]|\\\\.)*)'|"((?:[^"\\\\]|\\\\.)*)"`;
const unescape = (s: string): string => s.replace(/\\(.)/g, '$1');

/** Reads the literal `meta` block of a workflow script as text. The script is never executed. */
export function parseScriptMeta(source: string): ScriptMeta {
  const head = source.slice(0, 8000);
  const field = (name: string, text: string): string | undefined => {
    const m = new RegExp(`\\b${name}\\s*:\\s*(?:${QUOTED})`).exec(text);
    const value = m?.[1] ?? m?.[2];
    return value === undefined ? undefined : unescape(value);
  };
  const phases: ScriptMeta['phases'] = [];
  const list = /\bphases\s*:\s*\[([\s\S]*?)\]/.exec(head)?.[1] ?? '';
  for (const m of list.matchAll(/\{([^{}]*)\}/g)) {
    const title = field('title', m[1] ?? '');
    if (title) phases.push({ title, detail: field('detail', m[1] ?? '') });
  }
  const beforePhases = head.split(/\bphases\s*:/)[0] ?? head;
  return { name: field('name', beforePhases), description: field('description', beforePhases), phases };
}
