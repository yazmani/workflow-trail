/** The run list, the runs worth a look, and each run's expandable details. */
import { useState } from 'preact/hooks';
import type { CrewMember, RunListItem } from '../../shared/types';
import { duration } from '../ui/format';
import { Section } from './chrome';
import { wallMs } from './common';
import { Icon, RunGlyph } from './icons';
import { Phases } from './live';
import { ago, attention, compact, groupByProject, groupByTime, type Grouping, isLive, longSpan, needsLook, timeMap } from './model';
import { act, send } from './vscode';

/** Every agent as a bar across the run's time, retries faded: the shape of a run in one glance. */
function Gantt({ crew, from, to }: { crew: CrewMember[]; from: number; to: number }) {
  const members = crew.filter((m) => m.startedAt);
  if (!members.length || !from) return null;
  const end = Math.max(to, ...members.map((m) => m.endedAt ?? 0));
  const map = timeMap(members.map((m) => [m.startedAt!, m.endedAt ?? end] as [number, number]), Math.min(from, ...members.map((m) => m.startedAt!)), end);
  const rowH = members.length > 16 ? 3 : 4;
  const gap = members.length > 16 ? 1 : 2;
  const height = members.length * (rowH + gap);
  return (
    <svg class="gantt" viewBox={`0 0 1000 ${height}`} preserveAspectRatio="none" style={{ height: `${Math.min(64, height)}px` }} aria-hidden="true">
      {map.breaks.map((b) => (
        <line class="g-break" x1={b.at * 1000} x2={b.at * 1000} y1={0} y2={height}><title>{`${longSpan(b.ms)} with no agent working`}</title></line>
      ))}
      {members.map((m, i) => {
        const x = map.at(m.startedAt!) * 1000;
        const w = Math.max(6, (map.at(m.endedAt ?? end) - map.at(m.startedAt!)) * 1000);
        return <rect class={`g-${m.status}`} x={x} y={i * (rowH + gap)} width={Math.min(w, 1000 - x)} height={rowH} rx={rowH / 2}><title>{m.label}</title></rect>;
      })}
    </svg>
  );
}

export function AttentionSection({ runs, now, seen, open, onToggle }: { runs: RunListItem[]; now: number; seen: Record<string, number>; open: boolean; onToggle: (id: string) => void }) {
  const items = attention(runs, now, undefined, undefined, seen);
  if (!items.length) return null;
  return (
    <Section id="attention" title="Worth a look" count={items.length} open={open} onToggle={onToggle}>
      <ul class="attention">
        {items.map((item) => (
          <li>
            <button class={`att att-${item.tone}`} data-nav data-run={item.runId} onClick={() => act('open', item.runId)}>
              <Icon name={item.tone === 'bad' ? 'x' : item.detail.includes('limit') ? 'hourglass' : 'warn'} class="att-icon" />
              <span class="att-text">
                <span class="att-title">{item.title}</span>
                <span class="att-detail">{item.detail}</span>
              </span>
              <span class="att-side">
                <span class="att-when muted">{ago(item.at, now)}</span>
                <span
                  class="att-dismiss"
                  role="button"
                  tabIndex={0}
                  title="Set aside: it comes back only if the run changes"
                  aria-label={`Set aside ${item.title}`}
                  onClick={(e) => {
                    e.stopPropagation();
                    send({ type: 'dismiss', runId: item.runId });
                  }}
                  onKeyDown={(e) => {
                    if (e.key !== 'Enter' && e.key !== ' ') return;
                    e.preventDefault();
                    e.stopPropagation();
                    send({ type: 'dismiss', runId: item.runId });
                  }}
                >
                  <Icon name="x" />
                </span>
              </span>
            </button>
          </li>
        ))}
      </ul>
    </Section>
  );
}

const FEW_GROUPS = 5;

/** Subagents started outside any workflow, a row per message that started some. Apart from the runs, which they would outnumber. */
export function SubagentSection({ groups, pinned, now, shownRun, expanded, onExpand, open, onToggle }: {
  groups: RunListItem[];
  pinned: string[];
  now: number;
  shownRun?: string;
  expanded?: string;
  onExpand: (id: string) => void;
  open: boolean;
  onToggle: (id: string) => void;
}) {
  const [all, setAll] = useState(false);
  if (!groups.length) return null;
  const isPinned = (run: RunListItem): boolean => pinned.includes(run.id);
  const ordered = [...groups.filter(isPinned), ...groups.filter((g) => !isPinned(g))];
  return (
    <section class="group">
      <button class="group-head" aria-expanded={open} onClick={() => onToggle('subagents')} title="Agents your sessions started outside a workflow, grouped by the message that started them">
        <Icon name="chevron" class={open ? 'rot' : ''} />
        <span class="group-title">Subagents</span>
        <span class="count">{groups.length}</span>
      </button>
      {open && (all ? ordered : ordered.slice(0, FEW_GROUPS)).map((run) => (
        <RunRow
          key={run.id}
          run={run}
          now={now}
          pinned={isPinned(run)}
          shown={shownRun === run.id}
          expanded={expanded === run.id}
          onExpand={() => onExpand(run.id)}
          showProject
        />
      ))}
      {open && groups.length > FEW_GROUPS && (
        <button class="linkish group-more" onClick={() => setAll(!all)}>{all ? 'Show fewer' : `Show all ${groups.length}`}</button>
      )}
    </section>
  );
}

export function RunList(props: {
  runs: RunListItem[];
  pinned: string[];
  grouping: Grouping;
  now: number;
  shownRun?: string;
  expanded?: string;
  onExpand: (id: string) => void;
  collapsed: string[];
  onToggle: (id: string) => void;
  showPinnedGroup: boolean;
}) {
  const pinnedRuns = props.showPinnedGroup ? props.runs.filter((r) => props.pinned.includes(r.id)) : [];
  const rest = props.showPinnedGroup ? props.runs.filter((r) => !props.pinned.includes(r.id)) : props.runs;
  const groups = [
    ...(pinnedRuns.length ? [{ key: 'pinned', title: 'Pinned', runs: pinnedRuns }] : []),
    ...(props.grouping === 'time' ? groupByTime(rest, props.now) : groupByProject(rest)),
  ];
  return (
    <>
      {groups.map((g) => {
        const open = !props.collapsed.includes(g.key);
        const troubled = g.runs.filter(needsLook).length;
        return (
          <section class="group">
            <button class="group-head" aria-expanded={open} onClick={() => props.onToggle(g.key)}>
              <Icon name="chevron" class={open ? 'rot' : ''} />
              {g.key === 'pinned' && <Icon name="pin" class="group-pin" />}
              <span class="group-title">{g.title}</span>
              <span class="count">{g.runs.length}</span>
              {troubled > 0 && <span class="group-issues" title={`${troubled} with issues`}><span class="dot bad" />{troubled}</span>}
            </button>
            {open && g.runs.map((run) => (
              <RunRow
                run={run}
                now={props.now}
                pinned={props.pinned.includes(run.id)}
                shown={props.shownRun === run.id}
                expanded={props.expanded === run.id}
                onExpand={() => props.onExpand(run.id)}
                showProject={props.grouping === 'time'}
              />
            ))}
          </section>
        );
      })}
    </>
  );
}

function RunRow({ run, now, pinned, shown, expanded, onExpand, showProject }: {
  run: RunListItem;
  now: number;
  pinned: boolean;
  shown: boolean;
  expanded: boolean;
  onExpand: () => void;
  showProject: boolean;
}) {
  const warn = run.status === 'completed' && (run.agents.failed > 0 || Boolean(run.limit));
  const took = wallMs(run, now);
  const crew = (run.crew ?? []).filter((c) => c.status !== 'retried');
  const trouble = run.status === 'failed'
    ? run.error ?? 'The run failed'
    : run.limit && run.status !== 'completed'
      ? `Cut off by the ${run.limit}`
      : run.status === 'interrupted'
        ? 'Its session went quiet before it finished'
        : undefined;
  return (
    <div
      class={`row${shown ? ' shown' : ''}${expanded ? ' expanded' : ''}`}
      data-vscode-context={JSON.stringify({ webviewSection: 'run', runId: run.id, pinned, hasScript: Boolean(run.scriptPath), preventDefaultContextMenuItems: true })}
    >
      <div class="row-main" data-nav data-run={run.id} tabIndex={0} role="button" aria-expanded={expanded} onClick={() => act('open', run.id)} title={run.summary || run.name}>
        <RunGlyph status={run.status} warn={warn} />
        <div class="row-body">
          <div class="row-line1">
            <span class="row-name">{run.name}</span>
            {pinned && <Icon name="pin" class="row-pin" />}
            <span class="spacer" />
            <span class="row-when">{ago(run.updatedAt || run.startedAt, now)}</span>
          </div>
          <div class="row-line2">
            {showProject && <span class="row-project">{run.project}</span>}
            {took > 0 && <span class="num">{duration(took)}</span>}
            {run.agents.total > 0 && (
              <span>
                <span class="num">{run.agents.total}</span> {run.agents.total === 1 ? 'agent' : 'agents'}
                {run.agents.failed > 0 && <span class="bad"> · {run.agents.failed} failed</span>}
              </span>
            )}
            {run.tokens ? <span class="num">{compact(run.tokens)} tok</span> : null}
          </div>
          {crew.length > 0 && (
            <div class="crew" aria-hidden="true">
              {crew.map((c) => <i class={`c-${c.status}`} />)}
            </div>
          )}
          {trouble && <div class={`row-trouble ${run.status === 'failed' ? 'bad' : 'warn'}`}>{trouble}</div>}
        </div>
      </div>
      <div class="row-actions">
        <button class="icon-btn" title={expanded ? 'Hide details' : 'Show details'} aria-label="Details" onClick={onExpand}>
          <Icon name="chevron" class={expanded ? 'rot' : ''} />
        </button>
        <button class={`icon-btn${pinned ? ' on' : ''}`} title={pinned ? 'Unpin' : 'Pin to the top'} aria-label={pinned ? 'Unpin' : 'Pin'} onClick={() => act('pin', run.id)}>
          <Icon name="pin" />
        </button>
        <button class="icon-btn" title="Copy a Markdown report of this run" aria-label="Copy report" onClick={() => act('copyReport', run.id)}>
          <Icon name="copy" />
        </button>
      </div>
      {expanded && <RunDetails run={run} now={now} pinned={pinned} />}
    </div>
  );
}

function RunDetails({ run, now, pinned }: { run: RunListItem; now: number; pinned: boolean }) {
  const end = run.endedAt ?? (isLive(run) ? now : run.updatedAt);
  const facts: [string, string][] = [
    ['Started', new Date(run.startedAt).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })],
    ['Wall time', duration(wallMs(run, now))],
    ...(run.agentMs ? [['Agent time', longSpan(run.agentMs)] as [string, string]] : []),
    ['Agents', `${run.agents.finished} done${run.agents.failed ? ` · ${run.agents.failed} failed` : ''}${run.retries ? ` · ${run.retries} retried` : ''}`],
    ...(run.toolCalls ? [['Tool calls', run.toolCalls.toLocaleString('en-US')] as [string, string]] : []),
    ...(run.tokens ? [['Tokens', run.tokens.toLocaleString('en-US')] as [string, string]] : []),
    ...(run.model ? [['Model', run.model.replace(/^claude-/, '')] as [string, string]] : []),
  ];
  return (
    <div class="details">
      {run.summary && <p class="details-summary">{run.summary}</p>}
      {run.phaseCounts && run.phaseCounts.length > 0 && <Phases phases={run.phaseCounts} />}
      {run.crew && run.crew.length > 0 && <Gantt crew={run.crew} from={run.startedAt} to={end} />}
      <dl class="details-facts">
        {facts.map(([k, v]) => <div><dt>{k}</dt><dd class="num">{v}</dd></div>)}
      </dl>
      {run.limit && (
        <p class="lc-note warn"><Icon name="hourglass" />Hit the {run.limit}</p>
      )}
      <div class="details-actions">
        <button class="btn primary" onClick={() => act('open', run.id)}><Icon name="open" />Open</button>
        <button class="btn" onClick={() => act('copyReport', run.id)}><Icon name="copy" />Report</button>
        {run.scriptPath && <button class="btn" onClick={() => act('openScript', run.id)}><Icon name="script" />Script</button>}
        <button class="btn" onClick={() => act('reveal', run.id)}><Icon name="folder" />Files</button>
        <button class="btn" onClick={() => act('pin', run.id)}><Icon name="pin" />{pinned ? 'Unpin' : 'Pin'}</button>
      </div>
    </div>
  );
}

