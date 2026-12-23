/** The run summary shown when no agent is selected: headline, stats and where time and trouble went. */
import { agentTime } from '../../shared/agentTime';
import { splitPath } from '../../shared/paths';
import { sentenceFromTally } from '../../core/tools';
import { type AgentSummary, type CallRef, isSubagents, KINDS, type PhaseView, type RunView } from '../../shared/types';
import { clock, clusterMessages, duration, money, preciseDuration, shortPaths, tokens } from '../ui/format';
import { KindIcon, StatusGlyph } from '../ui/icons';
import { Value } from '../ui/value';
import { LIMIT_PAUSE_MS, longestIdle, runEnd } from './facts';
import { counted, KIND_NAMES, phaseGlyph, phaseProgress } from './lanes';

function headline(run: RunView, now: number): string {
  const end = run.endedAt ?? now;
  const took = run.startedAt ? duration(end - run.startedAt) : '';
  switch (run.status) {
    case 'running':
      return `Running for ${took}`;
    case 'completed': {
      const idle = run.limit ? longestIdle(run, now) : 0;
      // After the run ends, only which limit stopped it matters, not when it resets.
      return idle > LIMIT_PAUSE_MS ? `Finished in ${took}, ${duration(idle)} of it waiting out the ${run.limit!.split(' · ')[0]}` : `Finished in ${took}`;
    }
    case 'failed':
      return took ? `Failed after ${took}` : 'Failed';
    case 'stopped':
      return took ? `Stopped after ${took}` : 'Stopped';
    case 'interrupted':
      return 'Interrupted: the session ended before this run finished';
  }
}

const share = (part: number, whole: number): string => {
  if (whole <= 0) return '';
  const percent = (part / whole) * 100;
  return percent > 0 && percent < 1 ? '<1%' : `${Math.round(percent)}%`;
};

function Stat({ label, value, sub, tone }: { label: string; value: string; sub?: string; tone?: string }) {
  return (
    <div class="stat">
      <span class="stat-label">{label}</span>
      <span class={`stat-value num${tone ? ` ${tone}` : ''}`}>{value}</span>
      {sub && <span class="stat-sub">{sub}</span>}
    </div>
  );
}

/** One phase's wall time, and the agent that kept the rest waiting, if one did. */
function phaseFacts(phase: PhaseView, now: number): { from: number; to: number; busy: number; straggler?: string } | null {
  const agents = counted(phase).filter((a) => a.startedAt);
  if (!agents.length) return null;
  const endOf = (a: AgentSummary): number => a.endedAt ?? (a.status === 'running' ? now : a.startedAt!);
  const from = Math.min(...agents.map((a) => a.startedAt!));
  const ends = agents.map((a) => [endOf(a), a] as const).sort((p, q) => p[0] - q[0]);
  const to = ends[ends.length - 1]![0];
  // Time when at least one of its agents was working, so a pause for a usage limit does not count as phase time.
  let busy = 0;
  let reach = from;
  for (const a of [...agents].sort((p, q) => p.startedAt! - q.startedAt!)) {
    const end = endOf(a);
    if (end > reach) busy += end - Math.max(reach, a.startedAt!);
    reach = Math.max(reach, end);
  }
  if (ends.length < 2 || agents.some((a) => a.status === 'running')) return { from, to, busy };
  const gap = to - ends[ends.length - 2]![0];
  const last = ends[ends.length - 1]![1];
  return gap > Math.max(60_000, busy * 0.15) && gap < busy ? { from, to, busy, straggler: `${last.label} finished ${duration(gap)} after the rest` } : { from, to, busy };
}

function CallLink({ call, onCall }: { call: CallRef; onCall: (agentId: string, stepId: string) => void }) {
  return (
    <button class="insight-row" onClick={() => onCall(call.agentId, call.stepId)} title={`${call.label}\n${call.agent}, ${clock(call.at)}`}>
      <KindIcon kind={call.kind} />
      <span class="insight-main">{shortPaths(call.label)}</span>
      <span class="insight-meta">{call.agent}</span>
      <span class="num insight-figure">{preciseDuration(call.ms)}</span>
    </button>
  );
}

/** Under the chart until an agent is picked: what the run set out to do, where its time and trouble went, and how it ended. */
export function RunPanel({ run, now, onCall, openFile }: {
  run: RunView;
  now: number;
  onCall: (agentId: string, stepId: string) => void;
  openFile: (path: string) => void;
}) {
  const sentence = sentenceFromTally(run.tally);
  const hasResult = run.result !== undefined && run.result !== null;
  // An unchanged view is not sent again, so the time of agents still working is counted here, up to now.
  const ins = { ...run.insights, ...agentTime(run.phases.flatMap((p) => p.agents), now) };
  const wall = runEnd(run, now) - run.startedAt;
  const idle = Math.max(0, wall - ins.activeMs);
  const agents = run.phases.flatMap(counted);
  const toolTotal = KINDS.reduce((sum, k) => sum + (ins.toolMs[k] ?? 0), 0);
  const thinking = Math.max(0, ins.agentMs - toolTotal);
  const parts = [
    ...KINDS.filter((k) => (ins.toolMs[k] ?? 0) > 0).map((k) => ({ key: k, label: KIND_NAMES[k], ms: ins.toolMs[k]! })),
    { key: 'thinking', label: 'Thinking', ms: thinking },
  ].filter((p) => p.ms > 0);
  const partsTotal = parts.reduce((sum, p) => sum + p.ms, 0);
  const phases = run.phases.map((p) => ({ phase: p, facts: phaseFacts(p, now) }));
  return (
    <section class="run-panel">
      <h1>{isSubagents(run) ? run.name : run.summary || run.name}</h1>
      {isSubagents(run) && run.summary && <p class="run-asked" title={run.summary}>{run.summary}</p>}
      <p class="run-sentence">
        <strong>{headline(run, now)}.</strong>
        {sentence && ` ${sentence}.`}
      </p>
      {run.resumedAt && (
        <p class="banner tone-warn-text">
          Resumed at {clock(run.resumedAt)}. The run's saved summary and result are from before that, so the agents' own state is what counts here.
        </p>
      )}
      {run.error && <p class="banner tone-bad-text">{run.error}</p>}

      <div class="stats">
        <Stat label="Wall time" value={duration(wall)} sub={idle > 60_000 ? `${duration(ins.activeMs)} busy, ${duration(idle)} idle` : `${duration(ins.activeMs)} busy`} />
        <Stat label="Agents" value={String(agents.length)} sub={ins.peakParallel > 1 ? `up to ${ins.peakParallel} at once` : undefined} />
        <Stat
          label="Tool calls"
          value={run.toolCalls.toLocaleString('en-US')}
          sub={run.failedCalls ? `${run.failedCalls.toLocaleString('en-US')} failed, ${share(run.failedCalls, run.toolCalls)}` : 'none failed'}
          tone={run.failedCalls / Math.max(1, run.toolCalls) > 0.1 ? 'tone-bad-text' : undefined}
        />
        <Stat label="Tokens out" value={tokens(run.outTokens)} sub={agents.length ? `${tokens(Math.round(run.outTokens / agents.length))} per agent` : undefined} />
        {run.costUsd !== undefined && (
          <Stat label="Cost" value={money(run.costUsd)} sub={run.costPartial ? 'estimate at API list prices; some agents unpriced' : 'estimate at API list prices'} />
        )}
        {ins.retriedAgents > 0 && (
          <Stat label="Retries" value={String(ins.retriedAgents)} sub={`${duration(ins.retriedMs)} of agent time redone`} tone="tone-warn-text" />
        )}
      </div>

      {partsTotal > 0 && (
        <section class="insight">
          <h2 title="Tool time runs from each call to its result. Thinking is the rest of each agent's time.">Where agent time went</h2>
          <div class="time-bar" aria-hidden="true">
            {parts.map((p) => <span class={`kind-${p.key}`} style={{ width: `${((p.ms / partsTotal) * 100).toFixed(2)}%` }} title={`${p.label}: ${duration(p.ms)}`} />)}
          </div>
          <div class="time-legend">
            {parts.map((p) => (
              <span class="legend-item"><span class={`dot kind-${p.key}`} />{p.label} <span class="count">{duration(p.ms)}</span> <span class="muted">{share(p.ms, partsTotal)}</span></span>
            ))}
          </div>
        </section>
      )}

      <div class="insight-grid">
        {phases.some((p) => p.facts) && (
          <section class="insight">
            <h2>Phases</h2>
            {phases.map(({ phase, facts }, i) => (
              <div class="phase-fact">
                <div class="phase-fact-head">
                  <StatusGlyph status={phaseGlyph(phase)} />
                  <span class="insight-main">{run.phases.length > 1 ? `${i + 1}  ` : ''}{phase.title}</span>
                  {facts && facts.to - facts.from - facts.busy > LIMIT_PAUSE_MS && (
                    <span class="phase-over" title="From its first agent starting to its last one finishing, pauses included">over {duration(facts.to - facts.from)}</span>
                  )}
                  <span class="num insight-figure" title={facts ? 'Time when at least one of its agents was working' : undefined}>
                    {facts ? duration(facts.busy) : phaseProgress(phase, run.status === 'running')}
                  </span>
                </div>
                {facts && (
                  <div class="phase-gantt" aria-hidden="true">
                    <span style={{ left: `${(((facts.from - run.startedAt) / wall) * 100).toFixed(2)}%`, width: `${Math.max(0.5, ((facts.to - facts.from) / wall) * 100).toFixed(2)}%` }} />
                  </div>
                )}
                {facts?.straggler && <p class="insight-note">{facts.straggler}</p>}
              </div>
            ))}
          </section>
        )}
        {ins.slowest.length > 0 && (
          <section class="insight">
            <h2>Slowest calls</h2>
            {ins.slowest.map((call) => <CallLink call={call} onCall={onCall} />)}
          </section>
        )}
        {ins.failures.length > 0 && (
          <section class="insight">
            <h2>Failures, grouped</h2>
            {clusterMessages(ins.failures, (f) => f.message).map((cluster) => {
              const rows = cluster.items.map(({ rest, item: f }) => (
                <button class={`insight-row${cluster.shared ? ' nested' : ''}`} onClick={() => onCall(f.first.agentId, f.first.stepId)} title={`${f.message}\n${f.agents.join(', ')}`}>
                  <span class="fail-count num">×{f.count}</span>
                  <span class="insight-main wrap">{rest}</span>
                  <span class="insight-meta">{f.agents.length === 1 ? f.agents[0] : `${f.agents.length} agents`}</span>
                </button>
              ));
              if (!cluster.shared) return rows;
              const total = cluster.items.reduce((n, i) => n + i.item.count, 0);
              const agents = new Set(cluster.items.flatMap((i) => i.item.agents)).size;
              return (
                <div class="fail-cluster">
                  <div class="fail-shared" title={cluster.shared}>
                    <span class="fail-count num">×{total}</span>
                    <span class="insight-main wrap">{cluster.shared}…</span>
                    <span class="insight-meta">{agents === 1 ? '1 agent' : `${agents} agents`}</span>
                  </div>
                  {rows}
                </div>
              );
            })}
          </section>
        )}
        {ins.files.length > 0 && (
          <section class="insight">
            <h2>Most edited files</h2>
            {ins.files.map((file) => (
              <button class="insight-row" onClick={() => openFile(file.path)} title={`${file.path}\n${file.agents.join(', ')}`}>
                <KindIcon kind="edit" />
                <span class="insight-main mono file-name">
                  {splitPath(file.name)[0] && <span class="file-dir">{splitPath(file.name)[0]}</span>}
                  <span class="file-base">{splitPath(file.name)[1]}</span>
                </span>
                <span class="insight-meta">{file.agents.length === 1 ? file.agents[0] : `${file.agents.length} agents`}</span>
                <span class="num insight-figure">{file.edits}</span>
              </button>
            ))}
          </section>
        )}
      </div>

      {run.logs.length > 0 && (
        <section class="closing">
          <h2>Notes from the run</h2>
          <ul class="plain-list">{run.logs.map((log) => <li>{log}</li>)}</ul>
        </section>
      )}
      {hasResult && (
        <section class="closing">
          <h2>Result</h2>
          <Value value={run.result} />
        </section>
      )}
    </section>
  );
}
