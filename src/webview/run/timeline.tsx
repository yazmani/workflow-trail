/** The timeline: one lane per agent, with zoom, filters and follow-live. */
import { useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks';
import type { AgentSummary, RunView } from '../../shared/types';
import { axisTicks, clock, clockSeconds, duration, invertScale, timeScale, viewWindow } from '../ui/format';
import { StatusGlyph } from '../ui/icons';
import { counted, Lane, Legend, Minimap, phaseGlyph, PhaseProgress, phaseProgress, Place } from './lanes';
import { runEnd } from './facts';

const MIN_WINDOW_MS = 20_000;
const LONG_RUN_MS = 20 * 60_000;
const LIVE_WINDOW_MS = 15 * 60_000;
/** Below this the chart moves visibly every second, so it redraws more often. */
const FINE_WINDOW_MS = 5 * 60_000;

type LaneFilter = 'all' | 'working' | 'problems';
/** Ended badly, was retried, or a reviewer said no: the lanes worth opening first. */
const needsLook = (a: AgentSummary): boolean =>
  a.status === 'failed' || a.status === 'stopped' || a.attempt > 1 || (a.verdict ? !a.verdict.ok : false);
const LANE_FILTERS: { key: LaneFilter; label: string; test: (a: AgentSummary) => boolean }[] = [
  { key: 'all', label: 'All', test: () => true },
  { key: 'working', label: 'Live', test: (a) => a.status === 'running' },
  { key: 'problems', label: 'Issues', test: needsLook },
];
export function Timeline({ run, now, agentId, stepId, onToggleAgent, onCall }: {
  run: RunView;
  now: number;
  agentId: string | null;
  stepId: string | null;
  onToggleAgent: (id: string) => void;
  onCall: (agentId: string, stepId: string) => void;
}) {
  const live = run.status === 'running';
  const [windowChoice, setWindowChoice] = useState<number | null | undefined>(undefined);
  const [anchor, setAnchor] = useState<number | null>(null);
  const [widthPx, setWidthPx] = useState(600);
  const [fine, setFine] = useState(0);
  const [foldChoice, setFoldChoice] = useState<Map<string, boolean>>(new Map());
  const [laneFilter, setLaneFilter] = useState<LaneFilter>('all');
  const measure = useRef<HTMLDivElement>(null);
  const tip = useRef<HTMLDivElement>(null);

  const clockNow = live ? Math.max(now, fine) : now;
  const agents = run.phases.flatMap((p) => p.agents);
  const known = new Set(agents.map((a) => a.id));
  // An attempt that a later one replaced is drawn inside that one's lane rather than on a row of its own.
  const ownLane = (a: AgentSummary): boolean => !a.replacedBy || !known.has(a.replacedBy);
  const lanes = agents.filter(ownLane);
  const earlierOf = (a: AgentSummary): AgentSummary[] => agents.filter((e) => e.replacedBy === a.id);
  const filterTest = LANE_FILTERS.find((f) => f.key === laneFilter)!.test;
  const start = run.startedAt;
  const end = runEnd(run, clockNow);
  const span = end - start;
  const intervals = agents
    .filter((a) => a.startedAt)
    .map((a): [number, number] => [a.startedAt!, a.endedAt ?? (a.status === 'running' ? clockNow : a.startedAt!)]);
  const scale = timeScale(intervals, start, end);
  const chosen = windowChoice === undefined ? (live && span > LONG_RUN_MS ? LIVE_WINDOW_MS : null) : windowChoice;
  const view = viewWindow(start, end, chosen, anchor);
  const shown = view.to - view.from;
  const zoomed = shown < span;
  const following = live && anchor === null;
  const viewA = scale.place(view.from);
  const viewB = Math.max(viewA + 1e-6, scale.place(view.to));
  const x: Place = (t) => (scale.place(t) - viewA) / (viewB - viewA);

  useLayoutEffect(() => {
    const el = measure.current;
    if (!el) return undefined;
    const observer = new ResizeObserver(() => setWidthPx(el.clientWidth || 600));
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  const fineMotion = live && following && shown < FINE_WINDOW_MS;
  useEffect(() => {
    if (!fineMotion) return undefined;
    const timer = setInterval(() => setFine(Date.now()), 200);
    return () => clearInterval(timer);
  }, [fineMotion]);

  // A call picked from the list may be off screen when zoomed in, so bring it into view.
  useEffect(() => {
    if (!stepId || !zoomed) return;
    const call = agents.find((a) => a.id === agentId)?.calls.find((c) => c.id === stepId);
    if (call && (call.at < view.from || call.at > view.to)) setAnchor(call.at + shown / 2);
  }, [stepId]);

  const setShown = (next: number, center: number): void => {
    if (next >= span) {
      setWindowChoice(null);
      setAnchor(null);
      return;
    }
    setWindowChoice(Math.max(MIN_WINDOW_MS, next));
    if (!following) setAnchor(center + next / 2);
  };
  const panTo = (fraction: number): void => {
    const t = invertScale(scale.place, start, end, fraction) + shown / 2;
    setAnchor(live && t >= end ? null : t);
  };

  const axis = axisTicks(view.from, view.to, widthPx, 68, scale.gaps);
  const axisLabel = (axis[1] ?? 0) - (axis[0] ?? 0) < 60_000 ? clockSeconds : clock;
  const nowShown = live;
  const breaks = scale.breaks.map((b) => ({ ...b, x: (b.at - viewA) / (viewB - viewA) })).filter((b) => b.x >= 0 && b.x <= 1);
  const labelled = axis.filter((t, i) => {
    const px = x(t) * widthPx;
    if (px < 24 || px > widthPx - (nowShown ? 72 : 60)) return false;
    // Labels sit to the right of their tick, so keep them clear of an idle label centred on its break.
    const label = 46;
    if (breaks.some((b) => {
      const half = (`${duration(b.idleMs)} idle`.length * 6.4 + 12) / 2;
      return px + label > b.x * widthPx - half && px < b.x * widthPx + half;
    })) return false;
    return i === 0 || px - x(axis[i - 1]!) * widthPx > 40;
  });
  const hideTip = (): void => {
    if (tip.current) tip.current.hidden = true;
  };

  return (
    <section class="timeline" aria-label="Agents over time">
      <div
        class="chart"
        onMouseLeave={hideTip}
        onMouseMove={(e) => {
          const el = tip.current;
          if (!el) return;
          const text = (e.target as HTMLElement).closest<HTMLElement>('[data-tip]')?.dataset.tip;
          el.hidden = !text;
          if (!text) return;
          el.textContent = text;
          el.style.left = `${Math.min(e.clientX + 12, window.innerWidth - el.offsetWidth - 8)}px`;
          el.style.top = `${e.clientY + 16}px`;
        }}
        onWheel={(e) => {
          if (e.ctrlKey || e.metaKey) {
            e.preventDefault();
            const box = measure.current?.getBoundingClientRect();
            const fraction = box ? Math.min(1, Math.max(0, (e.clientX - box.left) / box.width)) : 0.5;
            const next = Math.max(MIN_WINDOW_MS, shown * Math.exp(e.deltaY * 0.012));
            const at = view.from + fraction * shown;
            setShown(next, at + (0.5 - fraction) * next);
          } else if (zoomed && Math.abs(e.deltaX) > Math.abs(e.deltaY)) {
            e.preventDefault();
            const moved = view.to + (e.deltaX / Math.max(1, widthPx)) * shown;
            setAnchor(live && moved >= end ? null : moved);
          }
        }}
      >
        <div class="row axis-row">
          <div class="row-head legend-head">
            {lanes.length > 3
              ? (
                <span class="segmented" role="radiogroup" aria-label="Show agents">
                  {LANE_FILTERS.map((f) => {
                    const count = lanes.filter(f.test).length;
                    if (f.key !== 'all' && count === 0) return null;
                    return (
                      <button
                        role="radio"
                        aria-checked={laneFilter === f.key}
                        class={laneFilter === f.key ? 'on' : ''}
                        title={f.key === 'problems' ? 'Failed, stopped, retried, or a reviewer said no' : undefined}
                        onClick={() => setLaneFilter(f.key)}
                      >
                        {f.label} <span class="num">{count}</span>
                      </button>
                    );
                  })}
                </span>
              )
              : <span class="muted">{lanes.length} {lanes.length === 1 ? 'agent' : 'agents'}</span>}
          </div>
          <div class="axis" ref={measure}>
            {labelled.map((t) => <span class="axis-tick" style={{ left: `${(x(t) * 100).toFixed(2)}%` }}>{axisLabel(t)}</span>)}
            {breaks.map((b) => (
              <span class="axis-break" style={{ left: `${(b.x * 100).toFixed(2)}%` }} title="Nothing ran during this stretch, so it is drawn short">
                {duration(b.idleMs)} idle
              </span>
            ))}
            {nowShown && view.to >= end - 1000 && <span class="axis-now">now</span>}
          </div>
          <span />
        </div>
        <div class="row key-row">
          <div class="key">
            <Legend tally={run.tally} />
            {run.toolCalls > 0 && <span class="legend-item"><span class="dot dot-thinking" />Thinking</span>}
            {run.failedCalls > 0 && <span class="legend-item"><span class="dot kind-failed" />Failed</span>}
          </div>
        </div>
        <div class="lanes">
          <div class="overlay" aria-hidden="true">
            {labelled.map((t) => <span class="gridline" style={{ left: `${(x(t) * 100).toFixed(2)}%` }} />)}
            {breaks.map((b) => <span class="gridline break" style={{ left: `${(b.x * 100).toFixed(2)}%` }} />)}
            {nowShown && view.to >= end - 1000 && <span class="nowline" />}
          </div>
          {run.phases.map((phase, i) => {
            // While a later phase runs, finished ones fold away so the agents still working stay on screen.
            const isCollapsed = foldChoice.get(phase.title)
              ?? (live && phaseGlyph(phase) === 'done' && run.phases.some((p) => phaseGlyph(p) === 'running') && !phase.agents.some((a) => a.id === agentId));
            const hasAgents = phase.agents.length > 0;
            const started = phase.agents.map((a) => a.startedAt ?? 0).filter(Boolean);
            const bandFrom = started.length ? Math.max(0, x(Math.min(...started))) : 0;
            const bandTo = started.length
              ? Math.min(1, x(Math.max(...phase.agents.map((a) => a.endedAt ?? (a.status === 'running' ? clockNow : a.startedAt ?? 0)))))
              : 0;
            return (
              <section class="phase" aria-label={phase.title}>
                <div class="row phase-row">
                  <button
                    class="row-head phase-head"
                    disabled={!hasAgents}
                    aria-expanded={hasAgents ? !isCollapsed : undefined}
                    onClick={() => {
                      setFoldChoice(new Map(foldChoice).set(phase.title, !isCollapsed));
                    }}
                  >
                    <StatusGlyph status={phaseGlyph(phase)} />
                    <span class={phaseGlyph(phase) === 'running' ? 'phase-title shimmer' : 'phase-title'} title={phase.detail}>{run.phases.length > 1 ? `${i + 1}  ` : ''}{phase.title}</span>
                    {counted(phase).length > 0
                      ? <PhaseProgress phase={phase} />
                      : <span class="muted phase-progress">{phaseProgress(phase, live)}</span>}
                  </button>
                  <div class="track phase-track">
                    {hasAgents
                      ? bandTo > bandFrom && <span class="phase-band" style={{ left: `${(bandFrom * 100).toFixed(2)}%`, width: `${((bandTo - bandFrom) * 100).toFixed(2)}%` }} />
                      : <span class="ghost">{phase.detail || phaseProgress(phase, live)}</span>}
                  </div>
                  <span />
                </div>
                {!isCollapsed && phase.agents.filter((a) => ownLane(a) && filterTest(a)).map((agent) => (
                  <Lane
                    key={agent.id}
                    agent={agent}
                    earlier={earlierOf(agent)}
                    x={x}
                    widthPx={widthPx}
                    now={clockNow}
                    runEndsAt={end}
                    from={view.from}
                    to={view.to}
                    selected={agentId === agent.id || earlierOf(agent).some((e) => e.id === agentId)}
                    stepId={stepId}
                    onToggle={onToggleAgent}
                    onCall={onCall}
                  />
                ))}
              </section>
            );
          })}
          {run.phases.length === 0 && <p class="muted empty-note">No agents have started yet.</p>}
        </div>
      </div>
      <div class="row controls">
        <div class="row-head zoom">
          {live && (
            <button class={following ? 'switch on' : 'switch'} role="switch" aria-checked={following} onClick={() => setAnchor(following ? end : null)}>
              <span class="switch-track"><span class="switch-thumb" /></span>Follow live
            </button>
          )}
          <span class="stepper">
            <button aria-label="Zoom out" disabled={!zoomed} onClick={() => setShown(shown * 2, view.from + shown / 2)}>−</button>
            <span class="num" title="Time on screen">{duration(shown)}</span>
            <button aria-label="Zoom in" disabled={shown <= MIN_WINDOW_MS} onClick={() => setShown(shown / 2, view.from + shown / 2)}>+</button>
          </span>
        </div>
        <Minimap agents={agents} place={scale.place} start={start} end={end} rev={run.rev} view={[viewA, viewB]} canPan={zoomed} onPan={panTo} />
        <span class="row-tail">
          {zoomed && <button class="linkish" onClick={() => { setWindowChoice(null); setAnchor(null); }}>Fit</button>}
        </span>
      </div>
      <div class="tip" ref={tip} hidden />
    </section>
  );
}
