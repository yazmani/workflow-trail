/** The live card: a running workflow's phases, progress and crew of agents. */
import { aheadText, limitAhead, usedSince } from '../../core/quota';
import { type CrewMember, isSubagents, type LiveCall, type PhaseCount, type QuotaState, type RunListItem } from '../../shared/types';
import { duration } from '../ui/format';
import { KindIcon } from '../ui/icons';
import { LONG_CALL_MS, wallMs } from './common';
import { Icon } from './icons';
import { longSpan, timeMap } from './model';
import { act, send } from './vscode';

export function LiveCard({ run, now, shown, quota }: { run: RunListItem; now: number; shown: boolean; quota: QuotaState }) {
  const { total, finished, failed } = run.agents;
  const working = run.live?.length ?? run.agents.running;
  const current = run.phaseCounts?.find((p) => p.running > 0) ?? run.phaseCounts?.find((p) => p.done < p.total);
  return (
    <article
      class={`live-card${shown ? ' shown' : ''}`}
      data-nav
      data-run={run.id}
      tabIndex={0}
      onClick={() => act('open', run.id)}
      data-vscode-context={JSON.stringify({ webviewSection: 'run', runId: run.id, hasScript: Boolean(run.scriptPath), preventDefaultContextMenuItems: true })}
    >
      <div class="lc-top">
        <span class="live-tag"><span class="pulse" />Live</span>
        <span class="lc-project">{run.project}</span>
        {isSubagents(run) && <span class="tag plain" title="Started by a session itself, not by a workflow">Subagents</span>}
        {run.resumed && <span class="tag" title={run.limit ? `Resumed after the ${run.limit}` : 'Resumed after it stopped'}>Resumed</span>}
        <span class="spacer" />
        <span class="lc-timer num" title="Wall time so far">{duration(wallMs(run, now))}</span>
      </div>
      <h3 class="lc-name shimmer" title={run.name}>{run.name}</h3>
      {run.summary && <p class="lc-summary" title={run.summary}>{run.summary}</p>}
      {run.phaseCounts && run.phaseCounts.length > 1 && <Phases phases={run.phaseCounts} current={current?.title} />}
      <div class="lc-progress">
        <AgentCells run={run} done={finished} failed={failed} working={working} total={Math.max(total, finished + failed + working)} />
        <span class="lc-progress-text num">
          {finished}/{total}
          <span class="muted"> done</span>
          {failed > 0 && <span class="bad"> · {failed} failed</span>}
        </span>
      </div>
      <CrewBoard run={run} now={now} />
      {quota.mode === 'on' && <RunQuota run={run} quota={quota} now={now} />}
    </article>
  );
}

const MAX_WORKING_ROWS = 8;
const MAX_FINISHED_ROWS = 3;
const FINISHED_WORDS: Record<string, string> = { done: 'Done', reused: 'Reused from an earlier attempt', failed: 'Failed', stopped: 'Stopped' };

/** An agent's label without its phase, which the group heading already names. */
const bare = (label: string, phase: string): string =>
  phase && label.toLowerCase().startsWith(`${phase.toLowerCase()}:`) ? label.slice(phase.length + 1) : label;

/**
 * Every agent of a running run on one board: what it is doing this second, and a strip showing when it worked
 * on the run's clock, with its current call lit at the end. Click an agent to open it.
 */
function CrewBoard({ run, now }: { run: RunListItem; now: number }) {
  const crew = (run.crew ?? []).filter((m) => m.status !== 'retried');
  if (!crew.length) return null;
  const calls = new Map((run.live ?? []).map((c) => [c.agentId, c]));
  const timed = crew.filter((m) => m.startedAt);
  const from = Math.min(run.startedAt || Infinity, ...timed.map((m) => m.startedAt!));
  const map = timeMap(timed.map((m) => [m.startedAt!, m.endedAt ?? now] as [number, number]), Number.isFinite(from) ? from : now, now);
  const at = (t: number): number => map.at(t) * 100;

  const order = (run.phaseCounts ?? []).map((p) => p.title);
  const groups = new Map<string, CrewMember[]>();
  for (const title of order) groups.set(title, []);
  for (const m of crew) groups.set(m.phase || 'Agents', [...(groups.get(m.phase || 'Agents') ?? []), m]);
  const shownGroups = [...groups].filter(([, list]) => list.length);

  const running = crew.filter((m) => m.status === 'running');
  const finished = crew.filter((m) => m.status === 'done' || m.status === 'reused');
  const lost = crew.filter((m) => m.status === 'failed' || m.status === 'stopped');
  const long = [...calls.values()].filter((c) => !c.thinking && now - c.since > LONG_CALL_MS).sort((a, b) => a.since - b.since);
  const thinking = [...calls.values()].filter((c) => c.thinking).length;
  const spans = finished.filter((m) => m.startedAt && m.endedAt).map((m) => m.endedAt! - m.startedAt!);
  const avg = spans.length ? spans.reduce((a, b) => a + b, 0) / spans.length : 0;

  let budget = MAX_WORKING_ROWS;
  return (
    <div class="crew-board">
      <div class="crew-stats">
        {running.length > 0 && <span class="cs cs-run"><span class="pulse" />{running.length} working{thinking ? <span class="muted"> · {thinking} thinking</span> : null}</span>}
        {finished.length > 0 && <span class="cs cs-good" title="Average time an agent took"><Icon name="check" />{finished.length} done{avg ? <span class="muted"> · avg {duration(avg)}</span> : null}</span>}
        {lost.length > 0 && <span class="cs cs-bad"><Icon name="x" />{lost.length} failed</span>}
        {long.length > 0 && (
          <span class="cs cs-warn" title={long.map((c) => `${c.agent}: ${c.title}`).join('\n')}>
            <Icon name="hourglass" />{long.length === 1 ? `${bare(long[0]!.agent, '')} stuck ${duration(now - long[0]!.since)}?` : `${long.length} long calls`}
          </span>
        )}
      </div>
      {shownGroups.map(([phase, list]) => {
        const live = list.filter((m) => m.status === 'running').sort((a, b) => (a.startedAt ?? 0) - (b.startedAt ?? 0));
        const ended = list.filter((m) => m.status !== 'running').sort((a, b) => (b.endedAt ?? 0) - (a.endedAt ?? 0));
        const showLive = live.slice(0, Math.max(0, budget));
        budget -= showLive.length;
        const showEnded = ended.slice(0, MAX_FINISHED_ROWS);
        const hidden = live.length - showLive.length + ended.length - showEnded.length;
        if (!showLive.length && !showEnded.length && phase !== shownGroups[0]![0]) return null;
        const count = run.phaseCounts?.find((p) => p.title === phase);
        return (
          <div class="crew-group" key={phase}>
            {shownGroups.length > 1 && (
              <div class="crew-phase">
                <span>{phase}</span>
                {count && <span class="num">{count.done}/{count.total}</span>}
                <i />
              </div>
            )}
            {[...showLive, ...showEnded].map((m) => (
              <CrewRow key={m.id} run={run} member={m} call={calls.get(m.id)} now={now} at={at} phase={phase} />
            ))}
            {hidden > 0 && <p class="crew-more muted">+{hidden} more</p>}
          </div>
        );
      })}
      <div class="crew-axis num" aria-hidden="true">
        <span>{Number.isFinite(from) ? new Date(from).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' }) : ''}</span>
        {map.breaks.map((b) => <span class="crew-break" style={{ left: `${b.at * 100}%` }} title={`${longSpan(b.ms)} with no agent working`}>⋯</span>)}
        <span>now</span>
      </div>
    </div>
  );
}

function CrewRow({ run, member, call, now, at, phase }: {
  run: RunListItem;
  member: CrewMember;
  call?: LiveCall;
  now: number;
  at: (t: number) => number;
  phase: string;
}) {
  const working = member.status === 'running';
  const state = working ? 'running' : member.status === 'reused' ? 'done' : member.status;
  const start = member.startedAt;
  const end = working ? now : member.endedAt ?? now;
  const long = Boolean(call && !call.thinking && now - call.since > LONG_CALL_MS);
  const what = working
    ? call
      ? call.thinking
        ? <><span class="cr-after">thinking, after</span> {call.title}</>
        : call.title
      : <span class="muted">Starting…</span>
    : member.line ?? FINISHED_WORDS[member.status] ?? member.status;
  const time = working ? (call ? now - call.since : start ? now - start : 0) : start && member.endedAt ? member.endedAt - start : 0;
  const title = [
    member.label,
    start ? `${working ? 'working for' : 'took'} ${duration(end - start)}` : '',
    call?.said ? `“${call.said}”` : '',
    call ? (call.thinking ? `thinking since ${duration(now - call.since)} ago, after: ${call.title}` : `on this call for ${duration(now - call.since)}: ${call.title}`) : member.line ?? '',
    'Click to open this agent',
  ].filter(Boolean).join('\n');
  return (
    <button
      class={`crew-row s-${state}${long ? ' long' : ''}${call?.thinking ? ' thinking' : ''}`}
      title={title}
      onClick={(e) => {
        e.stopPropagation();
        send({ type: 'openAgent', runId: run.id, agentId: member.id });
      }}
    >
      <span class="cr-glyph">
        {working
          ? call
            ? call.thinking ? <span class="think-dots"><i /><i /><i /></span> : <KindIcon kind={call.kind} />
            : <span class="cr-dot" />
          : <Icon name={state === 'done' ? 'check' : 'x'} />}
      </span>
      <span class="cr-label">{bare(member.label, phase)}</span>
      <span class="cr-time num">{time >= 1000 ? duration(time) : ''}</span>
      {working && call?.said && <span class="cr-said">{call.said}</span>}
      <span class={working && call?.said ? 'cr-what under' : 'cr-what'}>{what}</span>
      <span class="cr-track" aria-hidden="true">
        {start && <i class="cr-span" style={{ left: `${at(start)}%`, width: `${Math.max(1.5, at(end) - at(start))}%` }} />}
        {working && call && !call.thinking && (
          <i class="cr-call" style={{ left: `${at(call.since)}%`, width: `${Math.max(1.5, at(now) - at(call.since))}%`, background: `var(--kind-${call.kind})` }} />
        )}
        {working && start && <i class="cr-tip" style={{ left: `${at(now)}%` }} />}
      </span>
    </button>
  );
}

/** What a running workflow is costing the plan, and a warning when it is heading into a limit. */
function RunQuota({ run, quota, now }: { run: RunListItem; quota: QuotaState; now: number }) {
  const session = quota.windows.find((w) => w.kind === 'session');
  const used = session ? usedSince(session, quota.history[session.key] ?? [], run.startedAt) : undefined;
  const ahead = limitAhead(quota, now);
  if (ahead) return <p class="lc-note bad"><Icon name="hourglass" />{aheadText(ahead, now)}</p>;
  if (used === undefined || !session) return null;
  return (
    <p class="lc-quota muted">
      <Icon name="gauge" />
      {used < 1 ? 'Under 1%' : `About ${Math.round(used)}%`} of your 5-hour window so far · {Math.round(session.percent)}% used in all
    </p>
  );
}

const MAX_CELLS = 32;
const CELL_ORDER: Record<string, number> = { done: 0, reused: 0, failed: 1, stopped: 1, running: 2 };

/** One cell per agent, so 0 of 8 reads as eight agents at work rather than an empty or full bar. */
function AgentCells({ run, done, failed, working, total }: { run: RunListItem; done: number; failed: number; working: number; total: number }) {
  if (total === 0 || total > MAX_CELLS) return <Progress done={done} failed={failed} working={working} total={total} />;
  const crew = (run.crew ?? []).filter((m) => m.status !== 'retried').sort((a, b) => (CELL_ORDER[a.status] ?? 3) - (CELL_ORDER[b.status] ?? 3));
  const fromCounts = (i: number): string => (i < done ? 'done' : i < done + failed ? 'failed' : i < done + failed + working ? 'running' : 'waiting');
  return (
    <div class="cells" role="progressbar" aria-valuemin={0} aria-valuemax={total} aria-valuenow={done} aria-label={`${done} of ${total} agents done`}>
      {Array.from({ length: total }, (_, i) => {
        const member = crew.length === total ? crew[i] : undefined;
        const state = member ? (member.status === 'reused' ? 'done' : member.status === 'stopped' ? 'failed' : member.status) : fromCounts(i);
        return <i class={`cell cell-${state}`} style={{ animationDelay: `${(i % 8) * 0.18}s` }} title={member ? `${member.label}: ${state === 'running' ? 'working' : state}` : undefined} />;
      })}
    </div>
  );
}

function Progress({ done, failed, working, total }: { done: number; failed: number; working: number; total: number }) {
  const pct = (n: number): string => `${total ? (n / total) * 100 : 0}%`;
  return (
    <div class="progress" role="progressbar" aria-valuemin={0} aria-valuemax={total} aria-valuenow={done}>
      <i class="p-done" style={{ width: pct(done) }} />
      <i class="p-failed" style={{ width: pct(failed) }} />
      <i class="p-working" style={{ width: pct(working) }} />
    </div>
  );
}

export function Phases({ phases, current }: { phases: PhaseCount[]; current?: string }) {
  return (
    <ol class="phases">
      {phases.map((p) => {
        const state = p.total === 0 ? 'waiting' : p.running > 0 ? 'active' : p.done === p.total ? 'complete' : p.failed > 0 && p.done + p.failed === p.total ? 'lossy' : 'partial';
        return (
          <li class={`ph ph-${state}${p.title === current ? ' current' : ''}`} title={`${p.title}: ${p.done} of ${p.total} done${p.failed ? `, ${p.failed} failed` : ''}${p.running ? `, ${p.running} working` : ''}`}>
            <span class="ph-dot" />
            <span class="ph-title">{p.title}</span>
            {p.total > 0 && <span class="ph-count num">{p.done}/{p.total}</span>}
          </li>
        );
      })}
    </ol>
  );
}
