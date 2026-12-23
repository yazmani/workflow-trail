import type { QuotaCredits, QuotaProblem, QuotaSample, QuotaWindow } from '../core/quota';
export const KINDS = ['command', 'read', 'edit', 'search', 'web', 'browser', 'agent', 'output', 'other'] as const;
export type Kind = (typeof KINDS)[number];
export type Tally = Partial<Record<Kind, number>>;

export type RunStatus = 'running' | 'completed' | 'failed' | 'stopped' | 'interrupted';
export type AgentStatus = 'running' | 'done' | 'reused' | 'failed' | 'stopped' | 'retried';

export interface RunListItem {
  id: string;
  /** A workflow run, unless it is a group of subagents one message in a session started. */
  kind?: 'subagents';
  name: string;
  summary: string;
  project: string;
  status: RunStatus;
  startedAt: number;
  updatedAt: number;
  agents: { total: number; finished: number; failed: number; running: number };
  endedAt?: number;
  phaseCounts?: PhaseCount[];
  /** Every agent that took part, retries included, in start order. */
  crew?: CrewMember[];
  toolCalls?: number;
  tokens?: number;
  /** Agent time added up across the run. */
  agentMs?: number;
  model?: string;
  error?: string;
  /** Set when the run was cut off by a usage limit: the limit's own words, such as "resets 2:30am (Europe/Paris)". */
  limit?: string;
  retries?: number;
  resumed?: boolean;
  folder?: string;
  scriptPath?: string;
  /** What each working agent is doing right now. Running runs only. */
  live?: LiveCall[];
}

/** Whether this is a group of subagents a session started itself, rather than a workflow run. */
export const isSubagents = (run: Pick<RunListItem, 'kind'>): boolean => run.kind === 'subagents';

export interface PhaseCount {
  title: string;
  total: number;
  done: number;
  failed: number;
  running: number;
}

export interface CrewMember {
  id: string;
  label: string;
  phase: string;
  status: AgentStatus;
  startedAt?: number;
  endedAt?: number;
  /** How it ended, in a line: its outcome, or why it failed. */
  line?: string;
}

export interface LiveCall {
  agentId: string;
  agent: string;
  kind: Kind;
  title: string;
  /** When the call started, or when the agent started thinking. */
  since: number;
  thinking: boolean;
  /** What the agent last wrote about its work, when it wrote anything. */
  said?: string;
}

/** One tool call on an agent's lane. Its width on the chart comes from how long it took. */
export interface CallMark {
  id: string;
  at: number;
  kind: Kind;
  state: StepState;
  ms?: number;
  label: string;
}

export interface Verdict {
  label: string;
  ok: boolean;
}

export interface AgentSummary {
  id: string;
  label: string;
  status: AgentStatus;
  model?: string;
  worktree?: string;
  startedAt?: number;
  endedAt?: number;
  toolCalls: number;
  outTokens: number;
  /** What its tokens would cost at API prices, when its transcripts name a priced model. */
  costUsd?: number;
  /** True when some of its usage could not be priced, so costUsd covers less than all of it. */
  costPartial?: boolean;
  failedCalls: number;
  tally: Tally;
  calls: CallMark[];
  /** 1 for a first try; higher when it replaced earlier attempts at the same task. */
  attempt: number;
  /** Set on an attempt that a later one replaced: the id of the attempt that took over. */
  replacedBy?: string;
  /** Plain words for what it is doing now, or how it ended. */
  line?: string;
  /** While it works: what it last wrote about its work. */
  said?: string;
  lineKind?: Kind;
  verdict?: Verdict;
  error?: string;
}

export interface PhaseView {
  title: string;
  detail?: string;
  agents: AgentSummary[];
}

/** A call worth a look, with enough to jump to it. */
export interface CallRef {
  agentId: string;
  agent: string;
  stepId: string;
  label: string;
  kind: Kind;
  at: number;
  ms: number;
}

export interface FailureGroup {
  message: string;
  count: number;
  agents: string[];
  first: CallRef;
}

export interface FileHeat {
  /** As the agents saw it, relative to their working folder. */
  name: string;
  path: string;
  edits: number;
  agents: string[];
}

export interface Insights {
  /** Time spent inside tool calls, by kind. */
  toolMs: Tally;
  /** Every agent's time from first to last activity, added up. */
  agentMs: number;
  /** Wall time when at least one agent was working. */
  activeMs: number;
  peakParallel: number;
  retriedAgents: number;
  /** Agent time spent in attempts that were later replaced. */
  retriedMs: number;
  slowest: CallRef[];
  failures: FailureGroup[];
  files: FileHeat[];
}

export interface RunView extends RunListItem {
  phases: PhaseView[];
  result?: unknown;
  error?: string;
  logs: string[];
  scriptPath?: string;
  tally: Tally;
  toolCalls: number;
  failedCalls: number;
  outTokens: number;
  /** What the run's tokens would cost at API prices, summed over its agents. */
  costUsd?: number;
  /** True when some agent's usage could not be priced, so costUsd is a floor rather than the whole run. */
  costPartial?: boolean;
  endedAt?: number;
  /** When agents started again after the saved final state was written: the run was resumed. */
  resumedAt?: number;
  insights: Insights;
  /** True until every transcript has been read at least once. */
  scanning: boolean;
  /** Changes each time the view differs from the one built before it, so a panel can skip sending an unchanged view. */
  rev?: number;
}

export type StepState = 'open' | 'ok' | 'error';

export interface StepItem {
  t: 'step';
  id: string;
  at: number;
  name: string;
  kind: Kind;
  title: string;
  sub?: string;
  path?: string;
  state: StepState;
  ms?: number;
  error?: string;
  /** A command's exit code, when it failed with one. */
  exit?: number;
  /** Lines an edit added and removed. */
  added?: number;
  removed?: number;
}

export interface TextItem {
  t: 'text';
  id: string;
  at: number;
  text: string;
}

export type TraceItem = StepItem | TextItem;

export interface AgentTrace {
  runId: string;
  agentId: string;
  prompt?: string;
  /** The agent's working folder, for resolving relative paths in its output. */
  cwd?: string;
  items: TraceItem[];
  result?: unknown;
  version: number;
  thinkingMs: number;
  contextTokens: number;
}

export interface StepImage {
  mime: string;
  data: string;
}

export interface StepDetail {
  name: string;
  input: Record<string, unknown>;
  output?: string;
  images: StepImage[];
  isError: boolean;
  truncated: boolean;
  missing?: boolean;
}

export type ToWebview =
  | { type: 'run'; run: RunView }
  | { type: 'trace'; trace: AgentTrace }
  | { type: 'step'; reqId: number; detail: StepDetail }
  | { type: 'empty'; message: string }
  | { type: 'select'; agentId: string | null };

/** Whether plan limits are read: ask shows an invitation, so nothing is read before someone says yes. */
export type PlanLimitsMode = 'ask' | 'on' | 'off';

export interface QuotaState {
  mode: PlanLimitsMode;
  windows: QuotaWindow[];
  credits?: QuotaCredits;
  /** When the windows were last read. */
  at?: number;
  problem?: QuotaProblem;
  checking: boolean;
  /** Recent readings per window, for pace and for how much a run used. */
  history: Record<string, QuotaSample[]>;
}

/** Everything the sidebar shows, sent whole on each change. */
export interface SidebarState {
  quota: QuotaState;
  /** When each run was last opened or set aside, so Worth a look drops what has been looked at. */
  seen: Record<string, number>;
  runs: RunListItem[];
  pinned: string[];
  shownRun?: string;
  claudeDir: string;
  notify: NotifyMode;
  loaded: boolean;
  /** Set when the run list could not be read: what went wrong, in plain words. */
  error?: string;
  at: number;
}

export type NotifyMode = 'all' | 'failures' | 'off';

export type ToSidebar = { type: 'state'; state: SidebarState } | { type: 'focusSearch' };

export type SidebarAction = 'open' | 'pin' | 'copyReport' | 'copyId' | 'reveal' | 'openScript';

export type FromSidebar =
  | { type: 'ready' }
  | { type: 'run'; action: SidebarAction; runId: string }
  | { type: 'openAgent'; runId: string; agentId: string }
  | { type: 'notify'; mode: NotifyMode }
  | { type: 'settings' }
  | { type: 'refresh' }
  | { type: 'quota'; action: 'enable' | 'dismiss' | 'refresh' | 'disable' }
  | { type: 'dismiss'; runId: string };

export type FromWebview =
  | { type: 'ready'; runId?: string }
  | { type: 'trace'; runId: string; agentId: string | null }
  | { type: 'step'; reqId: number; runId: string; agentId: string; stepId: string }
  | { type: 'openFile'; path: string; line?: number }
  | { type: 'pickRun' };
