/** The timeline's rows: phase headers, agent lanes, the legend and the minimap. */
import { useMemo } from 'preact/hooks';
import { type AgentSummary, type CallMark, type Kind, KINDS, type PhaseView, type Tally } from '../../shared/types';
import { preciseDuration, tokens } from '../ui/format';
import { StatusGlyph } from '../ui/icons';

export const counted = (phase: PhaseView): AgentSummary[] => phase.agents.filter((a) => a.status !== 'retried');

export function openCall(agent: AgentSummary): CallMark | undefined {
  for (let i = agent.calls.length - 1; i >= 0; i--) if (agent.calls[i]!.state === 'open') return agent.calls[i];
  return undefined;
}

export const KIND_NAMES: Record<Kind, string> = {
  command: 'Commands',
  read: 'Reads',
  edit: 'Edits',
  search: 'Searches',
  web: 'Web',
  browser: 'Browser',
  agent: 'Helpers',
  output: 'Results',
  other: 'Other',
};

export function Legend({ tally, active, onToggle }: { tally: Tally; active?: Kind | null; onToggle?: (kind: Kind) => void }) {
  const kinds = KINDS.filter((k) => (tally[k] ?? 0) > 0);
  if (!kinds.length) return null;
  return (
    <div class="legend">
      {kinds.map((kind) => {
        const body = (
          <>
            <span class={`dot kind-${kind}`} />
            {KIND_NAMES[kind]} <span class="count">{(tally[kind] ?? 0).toLocaleString('en-US')}</span>
          </>
        );
        return onToggle
          ? <button class={active === kind ? 'legend-item on' : 'legend-item'} aria-pressed={active === kind} onClick={() => onToggle(kind)}>{body}</button>
          : <span class="legend-item">{body}</span>;
      })}
    </div>
  );
}

const MAX_SQUARES = 8;

/** One square per agent, so a phase's progress reads at a glance. */
export function PhaseProgress({ phase }: { phase: PhaseView }) {
  const agents = counted(phase);
  const done = agents.filter((a) => a.status === 'done' || a.status === 'reused').length;
  return (
    <span class="phase-progress">
      {agents.length <= MAX_SQUARES && <span class="squares" aria-hidden="true">{agents.map((a) => <span class={`square status-${a.status}`} title={a.label} />)}</span>}
      <span class="num">{done}/{agents.length}</span>
    </span>
  );
}

export function phaseProgress(phase: PhaseView, live: boolean): string {
  const total = counted(phase).length;
  if (total === 0) return live ? 'Not started' : 'Did not run';
  const finished = phase.agents.filter((a) => a.status === 'done' || a.status === 'reused').length;
  const failed = phase.agents.filter((a) => a.status === 'failed').length;
  return `${finished} of ${total} done${failed ? `, ${failed} failed` : ''}`;
}

export function phaseGlyph(phase: PhaseView): AgentSummary['status'] | 'waiting' {
  const agents = counted(phase);
  if (agents.length === 0) return 'waiting';
  if (agents.some((a) => a.status === 'running')) return 'running';
  if (agents.some((a) => a.status === 'failed')) return 'failed';
  if (agents.some((a) => a.status === 'stopped')) return 'stopped';
  return 'done';
}

export interface Place {
  (t: number): number;
}

/** An open call is still running, so it reaches as far right as the view does. */
const endOf = (call: CallMark): number => (call.state === 'open' ? Infinity : call.at + (call.ms ?? 0));

/** Where a call ends once it is no longer open; an open call has no duration yet. */
const doneEnd = (call: CallMark): number => call.at + (call.ms ?? 0);

/**
 * For each call, how far right any call up to it reaches: non-decreasing, so a binary search finds the
 * first call that can appear in a window. Keyed by the marks array itself, which a live panel only gets
 * afresh when new data arrives, so the 200ms ticks of a running chart reuse it.
 */
const reachCache = new WeakMap<CallMark[], Float64Array>();
function reachOf(calls: CallMark[]): Float64Array {
  let reach = reachCache.get(calls);
  if (!reach) {
    reach = new Float64Array(calls.length);
    let far = -Infinity;
    for (let i = 0; i < calls.length; i++) {
      far = Math.max(far, endOf(calls[i]!));
      reach[i] = far;
    }
    reachCache.set(calls, reach);
  }
  return reach;
}

/** The slice of an agent's calls that can appear in a time window, as [from, to) indices.
 * Marks are ordered by when they started and their reach only grows, so both ends are binary searches:
 * a lane redrawn every fraction of a second during a live run touches the calls on screen, not all of them. */
export function visibleRange(calls: CallMark[], from: number, to: number): [number, number] {
  if (!calls.length) return [0, 0];
  const reach = reachOf(calls);
  // First call whose reach runs into the window.
  let start = 0;
  {
    let up = calls.length;
    while (start < up) {
      const mid = (start + up) >> 1;
      if (reach[mid]! >= from) up = mid;
      else start = mid + 1;
    }
  }
  // First call that starts after the window.
  let stop = start;
  {
    let up = calls.length;
    while (stop < up) {
      const mid = (stop + up) >> 1;
      if (calls[mid]!.at <= to) stop = mid + 1;
      else up = mid;
    }
  }
  return [start, Math.max(start, stop)];
}

export function Lane({ agent, earlier, x, widthPx, now, runEndsAt, from, to, selected, stepId, onToggle, onCall }: {
  agent: AgentSummary;
  earlier: AgentSummary[];
  x: Place;
  widthPx: number;
  now: number;
  runEndsAt: number;
  from: number;
  to: number;
  selected: boolean;
  stepId: string | null;
  onToggle: (id: string) => void;
  onCall: (agentId: string, stepId: string) => void;
}) {
  const running = agent.status === 'running';
  const laneEnd = agent.endedAt ?? (running ? now : agent.startedAt ?? runEndsAt);
  const current = running ? openCall(agent) : undefined;
  const said = running ? agent.said : undefined;
  const line = said ?? agent.line;
  const timer = current ? now - current.at : agent.startedAt ? laneEnd - agent.startedAt : 0;
  const pct = (f: number): string => `${(f * 100).toFixed(3)}%`;
  const startX = agent.startedAt ? Math.max(0, x(agent.startedAt)) : 0;
  const endX = Math.min(1, x(laneEnd));
  // A finished lane with nothing in view shrinks to one line, so a zoomed or live view stays about the agents on screen.
  const offscreen = !running && !selected && (laneEnd < from || (agent.startedAt ?? 0) > to);
  // Only the calls that can appear in the window are looked at, so redrawing a live lane is cheap.
  const [callStart, callStop] = visibleRange(agent.calls, from, to);
  const visible = agent.calls.slice(callStart, callStop);
  return (
    <div class={`lane status-${agent.status}${selected ? ' selected' : ''}${offscreen ? ' offscreen' : ''}`}>
      <button class="lane-head" aria-pressed={selected} onClick={() => onToggle(agent.id)}>
        <StatusGlyph status={agent.status} />
        <span class="lane-text">
          <span class="lane-name">
            <span class={`lane-label${agent.label.includes(' ') ? ' prose' : ''}`} title={agent.label}>{agent.label}</span>
            {earlier.length > 0 && (
              <span class="attempt-chip" title={`Attempt ${agent.attempt}. Earlier:\n${earlier.map((e) => `Attempt ${e.attempt}: ${e.error ?? e.line ?? e.status}`).join('\n')}`}>
                ×{agent.attempt}
              </span>
            )}
          </span>
          {(line || agent.verdict) && (
            <span class={`lane-line${agent.status === 'failed' ? ' tone-bad-text' : ''}${current ? ' shimmer' : ''}`} title={said && agent.line ? `${said}\n\nNow: ${agent.line}` : line}>
              {agent.verdict && <span class={`chip ${agent.verdict.ok ? 'tone-good' : 'tone-bad'}`}>{agent.verdict.label}</span>}
              {agent.verdict && ' '}
              {line}
            </span>
          )}
        </span>
      </button>
      <div
        class="track"
        tabIndex={0}
        aria-label={`${agent.label}, ${agent.calls.length} ${agent.calls.length === 1 ? 'call' : 'calls'}. Arrow keys walk the calls, Enter opens one.`}
        onKeyDown={(e) => {
          const track = e.currentTarget;
          // Ghosted attempts stay mouse-only: the keyboard walks the agent's own calls, in time order.
          const calls = [...track.querySelectorAll<HTMLElement>('[data-step]:not(.ghosted)')];
          const at = calls.indexOf(document.activeElement as HTMLElement);
          if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') {
            e.preventDefault();
            const dir = e.key === 'ArrowRight' ? 1 : -1;
            const next = at < 0 ? (dir === 1 ? 0 : calls.length - 1) : at + dir;
            if (next >= 0 && next < calls.length) calls[next]!.focus();
          } else if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            const hit = at >= 0 ? calls[at]! : null;
            if (hit?.dataset.step) onCall(agent.id, hit.dataset.step);
            else if (!selected) onToggle(agent.id);
          } else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
            e.preventDefault();
            const lanes = [...(track.closest('.lanes')?.querySelectorAll<HTMLElement>('.lane') ?? [])];
            const lane = track.closest<HTMLElement>('.lane');
            const laneAt = lane ? lanes.indexOf(lane) : -1;
            const next = lanes[Math.max(0, Math.min(lanes.length - 1, laneAt + (e.key === 'ArrowDown' ? 1 : -1)))];
            next?.querySelector<HTMLElement>('.track')?.focus();
          }
        }}
        onClick={(e) => {
          const hit = (e.target as HTMLElement).closest<HTMLElement>('[data-step]');
          if (hit?.dataset.step) onCall(hit.dataset.agent ?? agent.id, hit.dataset.step);
          else if (!selected) onToggle(agent.id);
        }}
      >
        {earlier.flatMap((attempt) => {
          const [start, stop] = visibleRange(attempt.calls, from, to);
          return attempt.calls.slice(start, stop).flatMap((call) => {
            const callEnd = doneEnd(call);
            if (callEnd < from || call.at > to) return null;
            const left = x(call.at);
            return (
              <div
                key={call.id}
                data-step={call.id}
                data-agent={attempt.id}
                data-tip={`${call.label}\nAttempt ${attempt.attempt}, replaced: ${attempt.error ?? attempt.line ?? ''}`}
                class={`call ghosted kind-${call.kind} state-${call.state}${stepId === call.id ? ' picked' : ''}`}
                style={{ left: pct(left), width: pct(Math.max(0, x(callEnd) - left)) }}
              />
            );
          });
        })}
        {agent.startedAt && endX > startX && <div class="lane-span" style={{ left: pct(startX), width: pct(endX - startX) }} />}
        {visible.map((call) => {
          const isOpen = call.state === 'open';
          const callEnd = isOpen ? (running ? now : Math.max(call.at, laneEnd)) : doneEnd(call);
          if (callEnd < from || call.at > to) return null;
          const left = x(call.at);
          const width = Math.max(0, x(callEnd) - left);
          const fits = width * widthPx > call.label.length * 6.4 + 12;
          const took = isOpen ? (running ? 'running' : 'never finished') : preciseDuration(call.ms ?? 0);
          const detail = `${KIND_NAMES[call.kind]}, ${call.state === 'error' ? `failed after ${took}` : took}`;
          return (
            <div
              key={call.id}
              data-step={call.id}
              data-tip={`${call.label}\n${detail}`}
              tabIndex={-1}
              role="button"
              aria-label={`${call.label}. ${detail}`}
              class={`call kind-${call.kind} state-${call.state}${isOpen && running ? ' live' : ''}${stepId === call.id ? ' picked' : ''}`}
              style={{ left: pct(left), width: pct(width) }}
            >
              {fits && <span class="call-label">{call.label}</span>}
            </div>
          );
        })}
      </div>
      <span class="lane-tail">
        <span class={current ? 'lane-timer live' : 'lane-timer'} title={current ? 'This call has been running for' : 'Total time'}>
          {timer > 0 ? preciseDuration(timer) : ''}
        </span>
        {agent.toolCalls > 0 && (
          <span class="lane-tools">
            <span title={agent.outTokens > 0 ? `${tokens(agent.outTokens)} tokens out` : undefined}>{agent.toolCalls.toLocaleString('en-US')} tools</span>
            {agent.failedCalls > 0 && (
              <span class="lane-failed" title={`${agent.failedCalls} of its calls failed`}> · ✕<b>{agent.failedCalls}</b></span>
            )}
          </span>
        )}
      </span>
    </div>
  );
}

/**
 * What the minimap's paths depend on: the run's revision, so a call finishing or arriving rebuilds them;
 * the time scale at one-second resolution, since a live run's picture stretches as its end advances; and
 * each agent's shape, as a backstop for views that carry no revision yet.
 */
export function minimapKey(agents: AgentSummary[], rev: number | undefined, start: number, end: number): string {
  // The scale maps [start, end] onto the minimap. A live run's end advances every tick, but the picture
  // only moves visibly when the scale moves, so the key follows it at one-second resolution: a second of
  // drift is a fraction of a minimap unit on any run worth watching, and the paths rebuild at most once
  // a second instead of on every 200ms tick.
  return `${rev ?? 0}|${start}:${Math.round(end / 1000)}|${agents.map((a) => `${a.id}:${a.calls.length}:${a.failedCalls}`).join('|')}`;
}

export function Minimap({ agents, place, start, end, rev, view, canPan, onPan }: {
  agents: AgentSummary[];
  place: Place;
  start: number;
  end: number;
  rev?: number;
  view: [number, number];
  canPan: boolean;
  onPan: (fraction: number) => void;
}) {
  // Rebuilding the paths walks every call, so only redo it when the picture moved: the run's revision,
  // a scale that moved a second, or an agent's shape.
  const signature = minimapKey(agents, rev, start, end);
  const paths = useMemo(() => {
    const out: Record<string, string> = {};
    agents.forEach((agent, row) => {
      const y = row * 4 + 2;
      for (const call of agent.calls) {
        const key = call.state === 'error' ? 'failed' : call.kind;
        const a = place(call.at) * 1000;
        const b = Math.max(a + 2, place(doneEnd(call)) * 1000);
        out[key] = `${out[key] ?? ''}M${a.toFixed(1)} ${y}H${b.toFixed(1)}`;
      }
    });
    return out;
    // The signature covers what the paths depend on; agents and place are rebuilt every render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [signature]);
  return (
    <div
      class={canPan ? 'minimap can-pan' : 'minimap'}
      onPointerDown={(e) => {
        if (!canPan) return;
        const el = e.currentTarget;
        const box = el.getBoundingClientRect();
        const move = (x: number): void => onPan(Math.min(1, Math.max(0, (x - box.left) / box.width)));
        const onMove = (ev: PointerEvent): void => move(ev.clientX);
        const onUp = (): void => {
          el.removeEventListener('pointermove', onMove);
          el.removeEventListener('pointerup', onUp);
        };
        el.setPointerCapture(e.pointerId);
        el.addEventListener('pointermove', onMove);
        el.addEventListener('pointerup', onUp);
        move(e.clientX);
      }}
    >
      <svg viewBox={`0 0 1000 ${Math.max(1, agents.length) * 4}`} preserveAspectRatio="none" aria-hidden="true">
        {Object.entries(paths).map(([key, d]) => <path class={`mini kind-${key}`} d={d} />)}
      </svg>
      <span class="brush" style={{ left: `${(view[0] * 100).toFixed(2)}%`, width: `${((view[1] - view[0]) * 100).toFixed(2)}%` }} />
    </div>
  );
}
