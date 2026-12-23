import type { AgentSummary, Insights } from './types';

export type AgentTime = Pick<Insights, 'agentMs' | 'activeMs' | 'peakParallel' | 'retriedMs'>;

/** How long agents worked, up to `now`: a working agent's time grows even while its run's view stays the same. */
export function agentTime(agents: AgentSummary[], now: number): AgentTime {
  const edges: [number, number][] = [];
  let agentMs = 0;
  let retriedMs = 0;
  for (const agent of agents) {
    if (!agent.startedAt) continue;
    const span = (agent.endedAt ?? (agent.status === 'running' ? now : agent.startedAt)) - agent.startedAt;
    agentMs += span;
    if (agent.replacedBy) retriedMs += span;
    if (span > 0) edges.push([agent.startedAt, 1], [agent.startedAt + span, -1]);
  }
  // Sweep the start and end of every agent to find busy wall time and the most agents at once.
  edges.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  let active = 0;
  let activeMs = 0;
  let peakParallel = 0;
  let since = 0;
  for (const [at, delta] of edges) {
    if (active > 0) activeMs += at - since;
    active += delta;
    peakParallel = Math.max(peakParallel, active);
    since = at;
  }
  return { agentMs, activeMs, peakParallel, retriedMs };
}
