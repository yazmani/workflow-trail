/** Folds a run's state, journal and agent transcripts into the view the run panel shows. */
import type { AgentSummary, CallRef, FailureGroup, FileHeat, Insights, PhaseView, RunListItem, RunView, Tally } from '../shared/types';
import { agentStatus, outcomeLine, RESUME_GRACE_MS, verdictOf } from './outcome';
import type { JournalEntry, OpenRun, ProgressEntry, RunState } from './records';
import type { ScriptMeta } from './script';

export function assembleRun(
  item: RunListItem,
  state: RunState | undefined,
  journal: JournalEntry[],
  script: { meta: ScriptMeta; file?: string },
  open: OpenRun,
  scanning: boolean,
  resumed: boolean,
): RunView {
  const progress = new Map<string, ProgressEntry>();
  const declared: { title: string; detail?: string }[] = [...(state?.phases ?? []), ...script.meta.phases]
    .filter((p): p is { title: string; detail?: string } => typeof p.title === 'string')
    .filter((p, i, all) => all.findIndex((q) => q.title === p.title) === i);
  for (const entry of state?.workflowProgress ?? []) {
    if (entry.type === 'workflow_agent' && entry.agentId) progress.set(entry.agentId, entry);
  }

  const order: string[] = [];
  const startedByKey = new Map<string, string[]>();
  const labels = new Map<string, string>();
  const phases = new Map<string, string>();
  const results = new Map<string, unknown>();
  const failedIds = new Set<string>();
  for (const entry of journal) {
    if (!entry.agentId) continue;
    if (entry.type === 'started') {
      if (!order.includes(entry.agentId)) order.push(entry.agentId);
      if (entry.label) labels.set(entry.agentId, entry.label);
      if (entry.phase) phases.set(entry.agentId, entry.phase);
      const key = entry.key ?? entry.agentId;
      startedByKey.set(key, [...(startedByKey.get(key) ?? []), entry.agentId]);
    } else if (entry.type === 'result') results.set(entry.agentId, entry.result);
    else if (entry.type === 'failed') failedIds.add(entry.agentId);
  }
  for (const id of progress.keys()) if (!order.includes(id)) order.push(id);
  const superseded = new Set<string>();
  for (const ids of startedByKey.values()) for (const id of ids.slice(0, -1)) superseded.add(id);

  const replacedBy = new Map<string, string>();
  const attemptOf = new Map<string, number>();
  for (const ids of startedByKey.values()) {
    ids.forEach((id, i) => {
      attemptOf.set(id, i + 1);
      if (i < ids.length - 1) replacedBy.set(id, ids[ids.length - 1]!);
    });
  }
  const stateSavedAt = resumed && state?.timestamp ? Date.parse(state.timestamp) : 0;
  let resumedAt: number | undefined;

  const groups = new Map<string, AgentSummary[]>();
  const tally: Tally = {};
  let toolCalls = 0;
  let failedCalls = 0;
  let outTokens = 0;
  let costUsd: number | undefined;
  let costPartial = false;
  let earliest = state?.startTime ?? item.startedAt;
  let latest = 0;

  for (const id of order) {
    const entry = progress.get(id);
    const meta = open.metas.get(id);
    const follower = open.followers.get(id);
    const result = results.get(id);
    const status = agentStatus(
      {
        started: true,
        supersededByRetry: superseded.has(id),
        journalResult: results.has(id),
        journalFailed: failedIds.has(id) && !results.has(id),
        progressState: entry?.state,
        cached: entry?.cached,
      },
      item.status,
    );
    const agentTally = follower?.tally() ?? {};
    const tools = follower?.allSteps.length ?? entry?.toolCalls ?? 0;
    const tokens = follower?.outTokens ?? 0;
    const cost = follower?.costUsd;
    if (cost !== undefined) costUsd = (costUsd ?? 0) + cost;
    if (follower?.costPartial) costPartial = true;
    for (const [kind, n] of Object.entries(agentTally)) tally[kind as keyof Tally] = (tally[kind as keyof Tally] ?? 0) + (n ?? 0);
    toolCalls += tools;
    failedCalls += follower?.failedCalls ?? 0;
    outTokens += tokens;
    // A reused agent's progress entry is stamped when the resume served its saved result; its work happened earlier.
    const fromTranscript = status === 'reused' && follower?.firstAt ? follower : undefined;
    const startedAt = fromTranscript?.firstAt ?? entry?.startedAt ?? (follower?.firstAt || undefined);
    const endedAt = status === 'running' ? undefined : fromTranscript?.lastAt ?? entry?.lastProgressAt ?? (follower?.lastAt || undefined);
    if (stateSavedAt && startedAt && startedAt > stateSavedAt + RESUME_GRACE_MS) resumedAt = Math.min(resumedAt ?? startedAt, startedAt);
    if (startedAt) earliest = earliest ? Math.min(earliest, startedAt) : startedAt;
    if (endedAt) latest = Math.max(latest, endedAt);

    const open_ = status === 'running' ? follower?.openStep ?? follower?.lastStep : undefined;
    let line: string | undefined;
    if (status === 'failed') line = entry?.error ?? 'This agent failed before returning a result.';
    else if (status === 'retried') line = 'Replaced by a retry.';
    else if (status === 'stopped') line = follower?.lastStep ? `Stopped after: ${follower.lastStep.title}` : 'Stopped before doing anything.';
    else if (status === 'running') line = open_?.title ?? 'Starting';
    else if (status === 'reused') line = outcomeLine(result) ?? 'Reused from an earlier attempt.';
    else line = outcomeLine(result);

    const summary: AgentSummary = {
      id,
      label: labels.get(id) ?? entry?.label ?? meta?.description ?? id,
      status,
      model: entry?.model ?? state?.defaultModel,
      worktree: meta?.worktreePath,
      startedAt,
      endedAt,
      toolCalls: tools,
      outTokens: tokens,
      costUsd: cost,
      costPartial: follower?.costPartial || undefined,
      failedCalls: follower?.failedCalls ?? 0,
      attempt: attemptOf.get(id) ?? 1,
      replacedBy: replacedBy.get(id),
      tally: agentTally,
      calls: follower?.marks() ?? [],
      line,
      lineKind: open_?.kind,
      verdict: verdictOf(result),
      error: entry?.error,
    };
    const phase = phases.get(id) ?? entry?.phaseTitle ?? meta?.workflowPhase ?? '';
    groups.set(phase, [...(groups.get(phase) ?? []), summary]);
  }

  const phaseViews: PhaseView[] = declared.map((p) => ({ title: p.title, detail: p.detail, agents: groups.get(p.title) ?? [] }));
  for (const [title, agents] of groups) {
    if (!declared.some((p) => p.title === title)) phaseViews.push({ title: title || 'Agents', agents });
  }

  const durationEnd = state?.durationMs && state.startTime && !resumedAt ? state.startTime + state.durationMs : latest || undefined;
  const everyone = [...groups.values()].flat();
  return {
    ...item,
    startedAt: earliest || item.startedAt,
    phases: phaseViews,
    result: state?.result,
    error: state?.error?.split('\n', 1)[0],
    logs: (state?.logs ?? []).filter((l): l is string => typeof l === 'string'),
    scriptPath: state?.scriptPath ?? script.file,
    tally,
    toolCalls,
    failedCalls,
    outTokens,
    costUsd,
    costPartial: costPartial || undefined,
    endedAt: item.status === 'running' ? undefined : durationEnd,
    resumedAt,
    insights: insightsOf(everyone, open),
    scanning,
  };
}

const TOP_CALLS = 6;
const TOP_FAILURES = 6;
const TOP_FILES = 8;

/** Failures that differ only in numbers, quotes or paths are the same failure. */
const failureKey = (message: string): string =>
  message.toLowerCase().replace(/(['"`]).*?\1/g, '…').replace(/[A-Za-z]:\\[^\s:]+|\/[^\s:]+/g, '/…').replace(/\d+/g, '#').slice(0, 120);

/** Where a run's time and trouble went, from every agent's calls. */
export function insightsOf(agents: AgentSummary[], open: OpenRun, now = Date.now()): Insights {
  const toolMs: Tally = {};
  const slowest: CallRef[] = [];
  const failures = new Map<string, FailureGroup>();
  const files = new Map<string, FileHeat>();
  const edges: [number, number][] = [];
  let agentMs = 0;
  let retriedMs = 0;
  for (const agent of agents) {
    const span = agent.startedAt ? (agent.endedAt ?? (agent.status === 'running' ? now : agent.startedAt)) - agent.startedAt : 0;
    agentMs += span;
    if (agent.replacedBy) retriedMs += span;
    if (agent.startedAt && span > 0) edges.push([agent.startedAt, 1], [agent.startedAt + span, -1]);
    for (const step of open.followers.get(agent.id)?.allSteps ?? []) {
      const ref = (): CallRef => ({ agentId: agent.id, agent: agent.label, stepId: step.id, label: step.title, kind: step.kind, at: step.at, ms: step.ms ?? 0 });
      if (step.ms) toolMs[step.kind] = (toolMs[step.kind] ?? 0) + step.ms;
      if (step.ms && (slowest.length < TOP_CALLS || step.ms > slowest[slowest.length - 1]!.ms)) {
        slowest.push(ref());
        slowest.sort((a, b) => b.ms - a.ms);
        slowest.length = Math.min(slowest.length, TOP_CALLS);
      }
      if (step.state === 'error') {
        const message = step.error || `${step.name} failed`;
        const key = failureKey(message);
        const group = failures.get(key) ?? { message, count: 0, agents: [], first: ref() };
        group.count++;
        if (!group.agents.includes(agent.label)) group.agents.push(agent.label);
        failures.set(key, group);
      }
      if ((step.name === 'Edit' || step.name === 'Write' || step.name === 'NotebookEdit') && step.path) {
        const name = step.sub || step.path;
        const heat = files.get(name) ?? { name, path: step.path, edits: 0, agents: [] };
        heat.edits++;
        if (!heat.agents.includes(agent.label)) heat.agents.push(agent.label);
        files.set(name, heat);
      }
    }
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
  return {
    toolMs,
    agentMs,
    activeMs,
    peakParallel,
    retriedAgents: agents.filter((a) => a.replacedBy).length,
    retriedMs,
    slowest,
    failures: [...failures.values()].sort((a, b) => b.count - a.count).slice(0, TOP_FAILURES),
    files: [...files.values()].sort((a, b) => b.edits - a.edits).slice(0, TOP_FILES),
  };
}
