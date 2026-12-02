/** The shapes of the files Claude Code writes for a workflow run, as far as Workflow Trail relies on them. */
import type { TranscriptFollower } from './transcript';

export interface RunLocation {
  id: string;
  sessionId: string;
  projectDir: string;
  sessionDir: string;
  dir?: string;
  stateFile?: string;
}

export interface ProgressEntry {
  type?: string;
  agentId?: string;
  label?: string;
  phaseTitle?: string;
  phaseIndex?: number;
  state?: string;
  model?: string;
  cached?: boolean;
  error?: string;
  startedAt?: number;
  lastProgressAt?: number;
  toolCalls?: number;
  tokens?: number;
  durationMs?: number;
  lastToolSummary?: string;
}

export interface RunState {
  workflowName?: string;
  summary?: string;
  status?: string;
  startTime?: number;
  durationMs?: number;
  timestamp?: string;
  error?: string;
  result?: unknown;
  logs?: unknown[];
  scriptPath?: string;
  defaultModel?: string;
  totalTokens?: number;
  totalToolCalls?: number;
  phases?: { title?: string; detail?: string }[];
  workflowProgress?: ProgressEntry[];
}

export interface JournalEntry {
  type?: string;
  key?: string;
  agentId?: string;
  label?: string;
  phase?: string;
  result?: unknown;
}

export interface AgentMeta {
  agentType?: string;
  worktreePath?: string;
  description?: string;
  workflowPhase?: string;
}

export interface OpenRun {
  followers: Map<string, TranscriptFollower>;
  metas: Map<string, AgentMeta>;
  usedAt: number;
}
