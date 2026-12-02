import type { QuotaState, RunListItem } from '../shared/types';
import { aheadText, limitAhead, resetText, usedSince } from './quota';
import { duration } from '../webview/ui/format';

/** A run that just ended stays in the status bar this long, so its outcome is not missed. */
export const RECENT_MS = 15 * 60_000;
/** A call this long may mean a stuck agent. */
const LONG_CALL_MS = 10 * 60_000;
const MAX_NAME = 28;
const MAX_LINES = 6;

export interface StatusView {
  text: string;
  /** Markdown, with command links to the run. */
  tooltip: string;
  runId: string;
  tone: 'live' | 'good' | 'bad';
}

/**
 * Times in whole minutes. The status bar redraws every few seconds while a run is live; a hover whose text
 * changes is torn down and drawn again, so the tooltip only changes once a minute at most.
 */
const steady = (ms: number): string => (ms < 60_000 ? '<1m' : duration(Math.floor(ms / 60_000) * 60_000));
const md = (s: string): string => s.replace(/[\\`*_{}[\]()<>#+!|~]/g, '\\$&');
const clip = (s: string, max: number): string => (s.length > max ? `${s.slice(0, max - 1)}…` : s);
const command = (id: string, args: unknown[] = []): string => `command:${id}?${encodeURIComponent(JSON.stringify(args))}`;
const elapsed = (run: RunListItem, now: number): number =>
  run.startedAt ? Math.max(0, (run.endedAt ?? (run.status === 'running' ? now : run.updatedAt)) - run.startedAt) : 0;

function phaseLine(run: RunListItem): string | undefined {
  const phases = run.phaseCounts ?? [];
  if (phases.length < 2) return undefined;
  return phases
    .map((p) => {
      const mark = p.total === 0 ? '$(circle-outline)' : p.running > 0 ? '$(sync~spin)' : p.done === p.total ? '$(pass)' : p.failed ? '$(error)' : '$(circle-filled)';
      const label = p.running > 0 ? `**${md(p.title)}**` : md(p.title);
      return `${mark} ${label}${p.total ? ` ${p.done}/${p.total}` : ''}`;
    })
    .join('  ·  ');
}

const currentPhase = (run: RunListItem): string | undefined =>
  (run.phaseCounts?.length ?? 0) > 1 ? (run.phaseCounts!.find((p) => p.running > 0) ?? run.phaseCounts!.find((p) => p.done < p.total))?.title : undefined;

const KIND_ICON: Record<string, string> = {
  command: '$(terminal)', read: '$(file)', edit: '$(edit)', search: '$(search)', web: '$(globe)',
  browser: '$(browser)', agent: '$(hubot)', output: '$(output)', other: '$(symbol-misc)',
};

/**
 * Theme colours for the hover. VS Code keeps a span's style when it is only `color:` with a hex value or a
 * `--vscode-*` variable, so these follow the theme; anywhere else they fall back to plain text.
 */
const TONE = {
  good: 'var(--vscode-charts-green)',
  bad: 'var(--vscode-errorForeground)',
  warn: 'var(--vscode-charts-yellow)',
  run: 'var(--vscode-charts-blue)',
  dim: 'var(--vscode-descriptionForeground)',
} as const;
const paint = (text: string, tone: keyof typeof TONE): string => (text ? `<span style="color:${TONE[tone]};">${text}</span>` : '');

/** One block per agent, done first: the run's progress as a picture. */
function agentBar(run: RunListItem, cells = 24): string {
  const { total, finished, failed } = run.agents;
  if (!total) return '';
  const working = run.status === 'running' ? (run.live?.length ?? run.agents.running) : 0;
  const scale = total > cells ? cells / total : 1;
  const n = (k: number): number => Math.round(k * scale);
  const done = n(finished);
  const bad = n(failed);
  const busy = Math.min(n(working), Math.round(total * scale) - done - bad);
  const rest = Math.max(0, Math.round(total * scale) - done - bad - busy);
  return `${paint('█'.repeat(done), 'good')}${paint('█'.repeat(bad), 'bad')}${paint('█'.repeat(busy), 'run')}${paint('░'.repeat(rest), 'dim')}`;
}

/** A limit's share as a bar, coloured by how close it is to running out. */
function quotaBar(percent: number, cells = 24): string {
  const filled = Math.max(0, Math.min(cells, Math.round((percent / 100) * cells)));
  const tone = percent >= 90 ? 'bad' : percent >= 70 ? 'warn' : 'run';
  return `${paint('█'.repeat(filled), tone)}${paint('░'.repeat(cells - filled), 'dim')}`;
}

function links(run: RunListItem, quota?: QuotaState): string {
  return [
    `[$(open-preview) Open run](${command('workflowTrail.openRun', [run.id])})`,
    `[$(copy) Copy report](${command('workflowTrail.run.copyReport', [{ runId: run.id }])})`,
    `[$(list-unordered) All runs](${command('workflowTrail.runs.focus')})`,
    ...(quota ? [`[$(refresh) Check limits](${command('workflowTrail.checkLimits')})`] : []),
  ].join('  ·  ');
}

/** Plan limits with a bar each, what the running workflow has used, and a warning when it is heading into one. */
function quotaLines(quota: QuotaState | undefined, now: number, live: RunListItem | undefined): string[] {
  if (!quota?.windows.length) return [];
  const rows = quota.windows.map((w) => {
    const icon = w.percent >= 90 ? '$(error)' : w.percent >= 70 ? '$(warning)' : '$(dashboard)';
    return `${icon} **${md(w.label)}** ${Math.round(w.percent)}% used · ${resetText(w, now)}<br>${quotaBar(w.percent)}`;
  });
  const fresh = quota.at ? ` ${paint(`· read ${steady(Math.max(0, now - quota.at))} ago`, 'dim')}` : '';
  const out = [`**Plan limits**${fresh}`, rows.join('<br>')];
  const session = quota.windows.find((w) => w.kind === 'session');
  const used = live && session ? usedSince(session, quota.history[session.key] ?? [], live.startedAt) : undefined;
  if (used !== undefined && used >= 1) out.push(`$(pulse) This run has used about ${Math.round(used)}% of your 5-hour window`);
  const ahead = live ? limitAhead(quota, now) : undefined;
  if (ahead) out.push(`$(warning) ${md(aheadText(ahead, now))}`);
  return out;
}

/** An agent's label without its phase when the phase is already named above it. */
const shortLabel = (label: string, phase: string | undefined): string =>
  phase && label.toLowerCase().startsWith(`${phase.toLowerCase()}:`) ? label.slice(phase.length + 1) : label;

function liveTooltip(live: RunListItem[], now: number, quota?: QuotaState): string {
  const blocks = live.map((run) => {
    const { total, finished, failed } = run.agents;
    const working = run.live?.length ?? run.agents.running;
    const phase = currentPhase(run);
    const out = [
      `#### $(sync~spin) ${md(run.name)}`,
      [paint(md(run.project), 'dim'), `running for **${steady(elapsed(run, now))}**`, ...(phase ? [`in ${md(phase)}`] : [])].join(' · '),
    ];
    if (run.summary) out.push(`_${md(clip(run.summary, 160))}_`);
    if (run.resumed) out.push(`$(debug-restart) Resumed${run.limit ? ` after the ${md(run.limit)}` : ''}`);
    out.push(`${agentBar(run)}&nbsp;&nbsp;**${finished}** of ${total} agents done · ${working} working${failed ? ` · ${paint(`**${failed} failed**`, 'bad')}` : ''}`);
    const phases = phaseLine(run);
    if (phases) out.push(phases);
    const calls = [...(run.live ?? [])].sort((a, b) => a.since - b.since);
    if (calls.length) {
      const lines = calls.slice(0, MAX_LINES).map((c) => {
        const took = now - c.since;
        const long = !c.thinking && took > LONG_CALL_MS;
        const icon = c.thinking ? '$(ellipsis)' : KIND_ICON[c.kind] ?? '$(symbol-misc)';
        const what = c.thinking ? `_thinking, after_ ${md(clip(c.title, 48))}` : md(clip(c.title, 48));
        const time = long ? `${steady(took)} $(warning) long call` : steady(took);
        return `- ${icon} \`${shortLabel(c.agent, phase).replace(/`/g, '')}\` ${what} · ${time}`;
      });
      if (calls.length > MAX_LINES) lines.push(`- ${paint(`_and ${calls.length - MAX_LINES} more_`, 'dim')}`);
      out.push(`**Working now**\n\n${lines.join('\n')}`);
    }
    return out.join('\n\n');
  });
  return [...blocks, ...(quota?.windows.length ? [quotaLines(quota, now, live[0]).join('\n\n')] : []), links(live[0]!, quota)].join('\n\n---\n\n');
}

/** What the status bar shows: the run going now, or one that just ended, or nothing. */
export function statusView(runs: RunListItem[], now: number, quota?: QuotaState): StatusView | undefined {
  const live = runs.filter((r) => r.status === 'running');
  const first = live[0];
  if (first) {
    const { total, finished, failed } = first.agents;
    const phase = currentPhase(first);
    const stuck = (first.live ?? []).some((c) => !c.thinking && now - c.since > LONG_CALL_MS);
    const parts = [
      `$(sync~spin) ${clip(first.name, MAX_NAME)}`,
      `${finished}/${total}${failed ? ` $(error) ${failed}` : ''}${stuck ? ' $(watch)' : ''}`,
      phase,
      steady(elapsed(first, now)),
    ].filter(Boolean);
    const ahead = quota ? limitAhead(quota, now) : undefined;
    return {
      text: `${parts.join(' · ')}${live.length > 1 ? `  +${live.length - 1}` : ''}${ahead ? ' $(warning)' : ''}`,
      tooltip: liveTooltip(live, now, quota),
      runId: first.id,
      tone: 'live',
    };
  }

  const recent = runs
    .filter((r) => now - (r.endedAt ?? r.updatedAt) < RECENT_MS)
    .sort((a, b) => (b.endedAt ?? b.updatedAt) - (a.endedAt ?? a.updatedAt))[0];
  if (!recent) return undefined;
  const { total, finished, failed } = recent.agents;
  const bad = recent.status !== 'completed' || failed > 0;
  const took = duration(elapsed(recent, now));
  const icon = recent.status === 'completed' ? (failed ? '$(warning)' : '$(pass)') : recent.status === 'failed' ? '$(error)' : '$(debug-pause)';
  const word = recent.status === 'completed'
    ? failed ? `finished, ${failed} failed` : 'finished'
    : recent.status === 'failed' ? 'failed' : recent.limit ? 'cut off' : 'stopped';
  const when = Math.max(1, Math.round((now - (recent.endedAt ?? recent.updatedAt)) / 60_000));
  const tone = bad ? (recent.status === 'completed' ? 'warn' : 'bad') : 'good';
  const head = [
    `#### ${icon} ${md(recent.name)} ${paint(word, tone)}`,
    [paint(md(recent.project), 'dim'), `${when}m ago`, `took **${took}**`, ...(recent.tokens ? [`${Math.round(recent.tokens / 1000).toLocaleString('en-US')}k tokens`] : [])].join(' · '),
    ...(recent.summary ? [`_${md(clip(recent.summary, 160))}_`] : []),
    `${agentBar(recent)}&nbsp;&nbsp;**${finished}** of ${total} agents done${failed ? ` · ${paint(`**${failed} failed**`, 'bad')}` : ''}`,
    ...(phaseLine(recent) ? [phaseLine(recent)!] : []),
    ...(recent.limit ? [`$(watch) Hit the ${md(recent.limit)}`] : []),
    ...(recent.error ? [`$(error) ${paint(md(clip(recent.error, 160)), 'bad')}`] : []),
  ].join('\n\n');
  const limits = quotaLines(quota, now, undefined).join('\n\n');
  const tooltip = [head, ...(limits ? [limits] : []), links(recent, quota)].join('\n\n---\n\n');
  return { text: `${icon} ${clip(recent.name, MAX_NAME)} ${word} · ${took}`, tooltip, runId: recent.id, tone: bad ? 'bad' : 'good' };
}
