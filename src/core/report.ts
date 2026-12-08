import type { RunView } from '../shared/types';
import { duration, money, tokens } from '../webview/ui/format';

const STATUS: Record<RunView['status'], string> = {
  running: 'Running',
  completed: 'Finished',
  failed: 'Failed',
  stopped: 'Stopped',
  interrupted: 'Never finished',
};
const cell = (s: string): string => s.replace(/\|/g, '\\|').replace(/\n/g, ' ');
const MAX_RESULT = 1500;

/** A run as Markdown that reads well pasted into a PR, an issue or a chat. */
export function reportMarkdown(run: RunView, now = Date.now()): string {
  const agents = run.phases.flatMap((p) => p.agents).filter((a) => !a.replacedBy);
  const failed = agents.filter((a) => a.status === 'failed').length;
  const end = run.endedAt ?? (run.status === 'running' ? now : run.updatedAt);
  const facts = [
    run.project,
    `started ${new Date(run.startedAt).toLocaleString('en-GB', { dateStyle: 'medium', timeStyle: 'short' })}`,
    `${run.status === 'running' ? 'running for' : 'took'} ${duration(end - run.startedAt)}`,
    `${agents.length} ${agents.length === 1 ? 'agent' : 'agents'}${failed ? ` (${failed} failed)` : ''}`,
    run.toolCalls ? `${run.toolCalls.toLocaleString('en-US')} tool calls` : '',
    run.outTokens ? `${tokens(run.outTokens)} tokens out` : '',
    run.costUsd !== undefined
      ? `≈ ${money(run.costUsd)}${run.costPartial ? '+' : ''} at API prices${run.costPartial ? ' (some agents not priced)' : ''}`
      : '',
  ].filter(Boolean);
  const out: string[] = [`## ${run.name} · ${STATUS[run.status]}`, '', facts.join(' · ')];
  if (run.summary) out.push('', `> ${run.summary}`);
  if (run.error) out.push('', `**Error:** ${run.error}`);

  const phases = run.phases.filter((p) => p.agents.length);
  if (phases.length) {
    out.push('', '| Phase | Agents | Done | Failed | Time |', '| --- | ---: | ---: | ---: | ---: |');
    for (const phase of phases) {
      const own = phase.agents.filter((a) => !a.replacedBy);
      const starts = own.map((a) => a.startedAt ?? 0).filter(Boolean);
      const ends = own.map((a) => a.endedAt ?? (a.status === 'running' ? now : 0)).filter(Boolean);
      const took = starts.length && ends.length ? duration(Math.max(...ends) - Math.min(...starts)) : '–';
      const done = own.filter((a) => a.status === 'done' || a.status === 'reused').length;
      out.push(`| ${cell(phase.title)} | ${own.length} | ${done} | ${own.filter((a) => a.status === 'failed').length} | ${took} |`);
    }
  }

  const troubled = agents.filter((a) => a.status === 'failed' || a.status === 'stopped' || (a.verdict && !a.verdict.ok));
  if (troubled.length) {
    out.push('', '### Agents to check');
    for (const a of troubled) out.push(`- **${a.label}**: ${a.verdict && !a.verdict.ok ? a.verdict.label : a.status}${a.line ? `. ${a.line}` : ''}`);
  }
  const { failures, slowest, files } = run.insights;
  if (failures.length) {
    out.push('', '### Failing calls');
    for (const f of failures) out.push(`- ${f.count}× ${f.message} (${f.agents.slice(0, 3).join(', ')}${f.agents.length > 3 ? ` +${f.agents.length - 3}` : ''})`);
  }
  if (slowest.length) {
    out.push('', '### Slowest calls');
    for (const c of slowest.slice(0, 5)) out.push(`- ${duration(c.ms)}: ${c.label} (${c.agent})`);
  }
  if (files.length) {
    out.push('', '### Most edited files');
    for (const f of files.slice(0, 5)) out.push(`- \`${f.name}\`: ${f.edits} ${f.edits === 1 ? 'edit' : 'edits'}`);
  }
  if (run.result !== undefined && run.result !== null) {
    const text = typeof run.result === 'string' ? run.result : JSON.stringify(run.result, null, 2);
    const clipped = text.length > MAX_RESULT ? `${text.slice(0, MAX_RESULT)}\n…` : text;
    out.push('', '### Result', '', typeof run.result === 'string' ? clipped : `\`\`\`json\n${clipped}\n\`\`\``);
  }
  return `${out.join('\n')}\n`;
}
