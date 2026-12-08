/** The bar across the top of the run panel: status, totals and the phase pipeline. */
import type { RunView } from '../../shared/types';
import { clock, duration, money, tokens } from '../ui/format';
import { LIMIT_PAUSE_MS, longestIdle, runEnd } from './facts';
import { counted, phaseGlyph, phaseProgress } from './lanes';

const RUN_WORDS: Record<RunView['status'], string> = {
  running: 'Running',
  completed: 'Finished',
  failed: 'Failed',
  stopped: 'Stopped',
  interrupted: 'Interrupted',
};

export function RunBar({ run, now, onPick, onOpenScript }: { run: RunView; now: number; onPick: () => void; onOpenScript: () => void }) {
  return (
    <header class="runbar">
      <span class={`run-pill run-${run.status}`}><span class="pill-dot" />{RUN_WORDS[run.status]}</span>
      <span class="run-title" title={run.summary || run.name}>
        <span class="muted">{run.project} /</span> <strong class={run.status === 'running' ? 'shimmer' : undefined}>{run.name}</strong>
      </span>
      <span class="run-facts">
        <span title={`Started at ${clock(run.startedAt)}`}><b>{duration(runEnd(run, now) - run.startedAt)}</b></span>
        <span><b>{run.toolCalls.toLocaleString('en-US')}</b> tools</span>
        {run.outTokens > 0 && <span class="fact-tokens"><b>{tokens(run.outTokens)}</b> tokens out</span>}
        {run.costUsd !== undefined && (
          <span
            class="fact-cost"
            title={run.costPartial
              ? "What these tokens would cost at Anthropic's API list prices. Some agents use models we cannot price, so this is a floor, not the whole run. Claude Code itself bills through your subscription."
              : "What these tokens would cost at Anthropic's API list prices. Claude Code itself bills through your subscription."}
          >
            ≈ <b>{money(run.costUsd)}</b>{run.costPartial ? '+' : ''} est.
          </span>
        )}
        {run.failedCalls > 0 && (
          <span class="fact-failed" title={`${run.failedCalls.toLocaleString('en-US')} of ${run.toolCalls.toLocaleString('en-US')} tool calls failed. Agents usually recover from these; a failed agent shows on its lane.`}>
            <b>{run.failedCalls.toLocaleString('en-US')}</b> failed calls
          </span>
        )}
      </span>
      {run.resumedAt && <span class="resumed-chip" title={`Agents started again at ${clock(run.resumedAt)}, after the run's saved result was written`}>Resumed</span>}
      {!run.resumedAt && run.limit && longestIdle(run, now) > LIMIT_PAUSE_MS && (
        <span class="resumed-chip" title={`The run hit the ${run.limit} and waited ${duration(longestIdle(run, now))} before it went on`}>
          Paused {duration(longestIdle(run, now))}
        </span>
      )}
      {run.scanning && <span class="muted scanning">Reading transcripts…</span>}
      <span class="spacer" />
      <Pipeline run={run} />
      <span class="run-actions">
        {run.scriptPath && <button class="linkish" onClick={onOpenScript}>Script</button>}
        <button class="linkish" onClick={onPick}>Other runs</button>
      </span>
    </header>
  );
}

function Pipeline({ run }: { run: RunView }) {
  if (run.phases.length < 2) return null;
  return (
    <ol class={run.phases.length > 4 ? 'pipeline compact' : 'pipeline'} aria-label="Phases">
      {run.phases.map((phase, i) => {
        const agents = counted(phase);
        const done = agents.filter((a) => a.status === 'done' || a.status === 'reused').length;
        return (
          <li class={`stage stage-${phaseGlyph(phase)}`} title={`${phase.title}: ${phaseProgress(phase, run.status === 'running')}`}>
            <span class="stage-index">{i + 1}</span>
            <span class="stage-name">{phase.title}</span>
            {agents.length > 0 && <span class="stage-count">{done}/{agents.length}</span>}
          </li>
        );
      })}
    </ol>
  );
}
