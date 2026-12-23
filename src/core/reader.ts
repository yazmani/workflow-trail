/** Finds workflow runs in the Claude folder and reads them, caching what has not changed since the last look. */
import { promises as fs, readdirSync } from 'node:fs';
import * as path from 'node:path';
import { baseName, outsideWorktree } from '../shared/paths';
import type { AgentTrace, CrewMember, LiveCall, PhaseCount, RunListItem, RunStatus, RunView, StepDetail } from '../shared/types';
import { assembleRun } from './assemble';
import { birthTime, fileTimes, listDir, mtime, readJson, readTail } from './files';
import { type Launch, launchesIn } from './launches';
import { limitFrom, liveCallFromTail } from './live';
import { agentStatus, firstLineOf, outcomeLine, RESUME_GRACE_MS, runStatusOf } from './outcome';
import type { AgentMeta, JournalEntry, OpenRun, ProgressEntry, RunLocation, RunState, SubagentGroup } from './records';
import { parseScriptMeta, type ScriptMeta } from './script';
import { Subagents } from './subagents';
import { TranscriptFollower } from './transcript';

const MAX_OPEN_RUNS = 3;
/** How much of a working agent's transcript is read to see what it is doing now. */
const LIVE_TAIL_BYTES = 96 * 1024;
/** How far back to look, once, for an agent's last words when it has been silent through the usual tail. */
const SAID_TAIL_BYTES = 4 * 1024 * 1024;
const MAX_LIVE_AGENTS = 12;
const LIMIT_TAIL_BYTES = 8 * 1024;
const MAX_LIMIT_PROBES = 4;
/** How far back in a session transcript to look for workflow launches the first time it is read. */
const LAUNCH_SCAN_BYTES = 16 * 1024 * 1024;
/** Each later look reads only what was added since, plus this much so a line cut in half is read whole. */
const LAUNCH_OVERLAP_BYTES = 64 * 1024;

/** What the sidebar shows about a run beyond its status, kept until its files change. */
type Extras = Pick<RunListItem, 'endedAt' | 'phaseCounts' | 'crew' | 'toolCalls' | 'tokens' | 'agentMs' | 'model' | 'error' | 'limit' | 'retries'>;

/** A built view and what it was made from, so it is only rebuilt when one of those moved. */
interface ViewMark {
  run: RunView;
  /** Kept as the same object until its file changes. */
  state: RunState | undefined;
  /** The journal is one array that grows, so its length says whether it moved. */
  journal: JournalEntry[];
  journalLength: number;
  /** Everything else, as text: the run's own facts, its script, and each agent's details and transcript version. */
  key: string;
}

/** How many views are kept: one per open panel plus a little slack. */
const MAX_VIEWS = 6;

/** Shared, so a run without a journal has the same one at every look. */
const NO_ENTRIES: JournalEntry[] = [];

/** The journal file of a run's folder, when the run has one. */
const journalFileOf = (location: RunLocation): string | undefined => (location.dir ? path.join(location.dir, 'journal.jsonl') : undefined);

export class Reader {
  private readonly claudeDir: string;
  private readonly projectsDir: string;
  private readonly sessionsDir: string;
  private locations = new Map<string, RunLocation>();
  private stateCache = new Map<string, { mtime: number; state: RunState }>();
  private scriptCache = new Map<string, ScriptMeta>();
  private projectNames = new Map<string, string>();
  private open = new Map<string, OpenRun>();
  private extrasCache = new Map<string, { key: string; extras: Extras }>();
  /** Per journal file: how far it has been read and the entries parsed so far. Journals are append-only. */
  private journals = new Map<string, { inode: number; offset: number; entries: JournalEntry[] }>();
  /** Per journal file: the latest read, which the next one waits for. */
  private journalReads = new Map<string, Promise<JournalEntry[]>>();
  private views = new Map<string, ViewMark>();
  /** The last revision given to any view. Counted across runs, so a view dropped and built again never repeats one. */
  private lastRev = 0;
  private readonly subagents = new Subagents();
  /** Per session transcript: how far it has been read for launch records, and what was found. */
  private launchScans = new Map<string, { size: number; launches: Map<string, Launch> }>();

  constructor(claudeDir: string) {
    this.claudeDir = claudeDir;
    this.projectsDir = path.join(claudeDir, 'projects');
    this.sessionsDir = path.join(claudeDir, 'sessions');
  }

  private async discover(): Promise<void> {
    const found = new Map<string, RunLocation>();
    for (const project of await listDir(this.projectsDir)) {
      const projectDir = path.join(this.projectsDir, project);
      for (const session of await listDir(projectDir)) {
        if (session.endsWith('.jsonl') || session === 'memory') continue;
        const sessionDir = path.join(projectDir, session);
        const ensure = (id: string): RunLocation => {
          const location = found.get(id) ?? { id, sessionId: session, projectDir, sessionDir };
          found.set(id, location);
          return location;
        };
        for (const name of await listDir(path.join(sessionDir, 'subagents', 'workflows'))) {
          if (name.startsWith('wf_')) ensure(name).dir = path.join(sessionDir, 'subagents', 'workflows', name);
        }
        for (const name of await listDir(path.join(sessionDir, 'workflows'))) {
          if (name.startsWith('wf_') && name.endsWith('.json')) {
            ensure(name.slice(0, -5)).stateFile = path.join(sessionDir, 'workflows', name);
          }
        }
        for (const group of await this.subagents.groups(session, sessionDir)) found.set(group.id, this.groupLocation(group, projectDir));
      }
    }
    this.locations = found;
  }

  private groupLocation(group: SubagentGroup, projectDir: string): RunLocation {
    return { id: group.id, sessionId: group.sessionId, projectDir, sessionDir: group.sessionDir, dir: path.join(group.sessionDir, 'subagents'), group };
  }

  /** Only pid and sessionId are taken from the registry; a pid that answers means the session is open. */
  private async aliveSessions(): Promise<Set<string> | undefined> {
    const names = await listDir(this.sessionsDir);
    if (!names.length) return undefined;
    const alive = new Set<string>();
    for (const name of names) {
      if (!/^\d+\.json$/.test(name)) continue;
      const entry = await readJson<{ pid?: number; sessionId?: string }>(path.join(this.sessionsDir, name));
      if (!entry?.pid || !entry.sessionId) continue;
      try {
        process.kill(entry.pid, 0);
        alive.add(entry.sessionId);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'EPERM') alive.add(entry.sessionId);
      }
    }
    return alive;
  }

  private async readState(location: RunLocation): Promise<RunState | undefined> {
    if (!location.stateFile) return undefined;
    const stamp = await mtime(location.stateFile);
    const cached = this.stateCache.get(location.stateFile);
    if (cached?.mtime === stamp) return cached.state;
    const state = await readJson<RunState>(location.stateFile);
    if (state) this.stateCache.set(location.stateFile, { mtime: stamp, state });
    return state;
  }

  /** The journal was appended to after the final state was saved, so agents started again: the run was resumed. */
  private async resumed(location: RunLocation, state: RunState | undefined): Promise<boolean> {
    const journal = journalFileOf(location);
    if (!state || !journal || !location.stateFile) return false;
    return (await mtime(journal)) > (await mtime(location.stateFile)) + RESUME_GRACE_MS;
  }

  /**
   * The journal parsed so far, reading only what was appended since the last look.
   * The worker serves requests side by side, so reads of one file wait their turn: two at once would
   * both start from the same offset and add the same entries to the cache twice.
   */
  private readJournal(location: RunLocation): Promise<JournalEntry[]> {
    const file = journalFileOf(location);
    if (!file) return Promise.resolve(NO_ENTRIES);
    const next = (): Promise<JournalEntry[]> => this.readJournalFile(file);
    const previous = this.journalReads.get(file);
    const read = previous ? previous.then(next, next) : next();
    this.journalReads.set(file, read);
    return read;
  }

  private async readJournalFile(file: string): Promise<JournalEntry[]> {
    let stat: Awaited<ReturnType<typeof fs.stat>>;
    try {
      stat = await fs.stat(file);
    } catch {
      return NO_ENTRIES;
    }
    const cached = this.journals.get(file);
    // A new file, or one that shrank, is read from the start.
    const fresh = !cached || cached.inode !== stat.ino || cached.offset > stat.size;
    const from = fresh ? 0 : cached.offset;
    const entries = fresh ? [] : cached.entries;
    try {
      const handle = await fs.open(file, 'r');
      try {
        const buffer = Buffer.alloc(stat.size - from);
        await handle.read(buffer, 0, buffer.length, from);
        let start = 0;
        for (;;) {
          const newline = buffer.indexOf(10, start);
          if (newline < 0) break;
          const line = buffer.subarray(start, newline).toString('utf8');
          if (line.trim()) {
            try {
              entries.push(JSON.parse(line) as JournalEntry);
            } catch {
              // A line still being written; it is complete on the next read.
            }
          }
          start = newline + 1;
        }
        // Only up to the last whole line, so a half-written line is read again in full.
        this.journals.set(file, { inode: stat.ino, offset: from + start, entries });
      } finally {
        await handle.close();
      }
    } catch {
      if (fresh) this.journals.set(file, { inode: stat.ino, offset: 0, entries: [] });
    }
    return entries;
  }

  /**
   * The launch record of a run, read from its session's transcript. A run started from a saved or reused
   * script has no script named after it and no state until it ends, so this is where its name is.
   * The transcript can be gigabytes, so it is read from the end, once, and then only as it grows.
   */
  private async launchFor(location: RunLocation): Promise<Launch | undefined> {
    const file = `${location.sessionDir}.jsonl`;
    let size: number;
    try {
      size = (await fs.stat(file)).size;
    } catch {
      return undefined;
    }
    const scan = this.launchScans.get(file);
    if (scan && (scan.size === size || scan.launches.has(location.id))) return scan.launches.get(location.id);
    const from = scan && scan.size <= size ? Math.max(0, scan.size - LAUNCH_OVERLAP_BYTES) : Math.max(0, size - LAUNCH_SCAN_BYTES);
    const launches = scan && scan.size <= size ? scan.launches : new Map<string, Launch>();
    try {
      const handle = await fs.open(file, 'r');
      try {
        const buffer = Buffer.alloc(size - from);
        await handle.read(buffer, 0, buffer.length, from);
        for (const [id, launch] of launchesIn(buffer.toString('utf8'))) launches.set(id, launch);
      } finally {
        await handle.close();
      }
    } catch {
      return undefined;
    }
    this.launchScans.set(file, { size, launches });
    return launches.get(location.id);
  }

  private async scriptFor(location: RunLocation): Promise<{ meta: ScriptMeta; file?: string; launch?: Launch }> {
    const scripts = path.join(location.sessionDir, 'workflows', 'scripts');
    const own = (await listDir(scripts)).find((f) => f.endsWith(`${location.id}.js`));
    const launch = own ? undefined : await this.launchFor(location);
    const file = own ? path.join(scripts, own) : launch?.scriptPath;
    if (!file) return { meta: { phases: [] }, launch };
    let meta = this.scriptCache.get(file);
    if (!meta) {
      try {
        meta = parseScriptMeta(await fs.readFile(file, 'utf8'));
      } catch {
        meta = { phases: [] };
      }
      this.scriptCache.set(file, meta);
    }
    return { meta, file, launch };
  }

  /** The project folder name is an ambiguous encoding of its path, so ask a transcript for the real cwd. */
  private async projectName(location: RunLocation): Promise<string> {
    const cached = this.projectNames.get(location.projectDir);
    if (cached) return cached;
    let name = location.projectDir.split('-').pop() ?? '';
    try {
      const handle = await fs.open(path.join(location.projectDir, `${location.sessionId}.jsonl`), 'r');
      try {
        const buffer = Buffer.alloc(256 * 1024);
        const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0);
        const raw = /"cwd":("(?:[^"\\]|\\.)+")/.exec(buffer.toString('utf8', 0, bytesRead))?.[1];
        if (raw) name = baseName(outsideWorktree(JSON.parse(raw) as string));
      } finally {
        await handle.close();
      }
    } catch {
      // Keep the guess from the folder name.
    }
    this.projectNames.set(location.projectDir, name);
    return name;
  }

  private async lastWrite(location: RunLocation): Promise<number> {
    const journal = journalFileOf(location);
    if (!journal || !location.dir) return 0;
    let latest = await mtime(journal);
    for (const name of await listDir(location.dir)) {
      if (name.endsWith('.jsonl')) latest = Math.max(latest, await mtime(path.join(location.dir, name)));
    }
    return latest;
  }

  private async listItem(location: RunLocation, alive: Set<string> | undefined, now: number, withLive = true): Promise<RunListItem> {
    const group = location.group && (await this.subagents.read(location.group, alive, now));
    const state = group ? group.state : await this.readState(location);
    const journal = group ? group.journal : await this.readJournal(location);
    const { meta, launch } = state ? { meta: undefined, launch: undefined } : await this.scriptFor(location);
    const resumed = await this.resumed(location, state);
    const lastWrite = group ? group.lastWrite : state && !resumed ? 0 : await this.lastWrite(location);
    const status = group ? group.status : runStatusOf(state?.status, alive ? alive.has(location.sessionId) : undefined, lastWrite, now, resumed);
    const finished = new Set<string>();
    const failed = new Set<string>();
    const stopped = new Set<string>();
    const latestByKey = new Map<string, string>();
    for (const entry of journal) {
      if (entry.type === 'started' && entry.agentId) latestByKey.set(entry.key ?? entry.agentId, entry.agentId);
      if (entry.type === 'result' && entry.agentId) finished.add(entry.agentId);
      if (entry.type === 'failed' && entry.agentId) failed.add(entry.agentId);
      if (entry.type === 'stopped' && entry.agentId) stopped.add(entry.agentId);
    }
    const latest = [...latestByKey.values()];
    const total = latest.length;
    const doneCount = latest.filter((id) => finished.has(id)).length;
    const failedCount = latest.filter((id) => failed.has(id) && !finished.has(id)).length;
    const journalFile = journalFileOf(location);
    const startStamp = state?.startTime ?? (journalFile ? await birthTime(journalFile) : 0);
    const stoppedCount = latest.filter((id) => stopped.has(id)).length;
    const extras = await this.extras(location, state, journal, status, resumed, meta, group ? `${lastWrite}/${journal.length}` : undefined);
    const live = status === 'running' && withLive ? await this.liveCalls(location, extras.crew ?? []) : undefined;
    return {
      ...extras,
      ...(group ? { kind: 'subagents' as const } : {}),
      resumed,
      live,
      folder: location.dir,
      scriptPath: group ? undefined : state?.scriptPath ?? (await this.scriptFor(location)).file,
      id: location.id,
      name: state?.workflowName ?? launch?.name ?? meta?.name ?? location.id,
      summary: state?.summary ?? launch?.summary ?? meta?.description ?? '',
      project: await this.projectName(location),
      status,
      startedAt: startStamp,
      updatedAt: state?.timestamp && !resumed ? Date.parse(state.timestamp) : lastWrite || startStamp,
      agents: {
        total,
        finished: doneCount,
        failed: failedCount,
        running: status === 'running' ? total - doneCount - failedCount - stoppedCount : 0,
      },
    };
  }

  private async extras(
    location: RunLocation,
    state: RunState | undefined,
    journal: JournalEntry[],
    status: RunStatus,
    resumed: boolean,
    meta: ScriptMeta | undefined,
    /** Stands in for the journal's time where there is no journal file. */
    stamp?: string,
  ): Promise<Extras> {
    const journalFile = journalFileOf(location);
    const journalStamp = stamp ?? (journalFile ? await mtime(journalFile) : 0);
    const stateStamp = location.stateFile ? await mtime(location.stateFile) : 0;
    const key = `${journalStamp}:${stateStamp}:${status}`;
    const cached = this.extrasCache.get(location.id);
    // A running run's agents keep moving, so only settled runs are reused as they are.
    if (cached?.key === key && status !== 'running') return cached.extras;

    const progress = new Map<string, ProgressEntry>();
    for (const entry of state?.workflowProgress ?? []) if (entry.type === 'workflow_agent' && entry.agentId) progress.set(entry.agentId, entry);
    const startedByKey = new Map<string, string[]>();
    const order: { id: string; label?: string; phase?: string }[] = [];
    const results = new Set<string>();
    const lines = new Map<string, string>();
    const failed = new Set<string>();
    const stopped = new Set<string>();
    for (const entry of journal) {
      if (!entry.agentId) continue;
      if (entry.type === 'started') {
        if (!order.some((o) => o.id === entry.agentId)) order.push({ id: entry.agentId, label: entry.label, phase: entry.phase });
        const k = entry.key ?? entry.agentId;
        startedByKey.set(k, [...(startedByKey.get(k) ?? []), entry.agentId]);
      } else if (entry.type === 'result') {
        results.add(entry.agentId);
        const line = outcomeLine(entry.result);
        if (line) lines.set(entry.agentId, line);
      } else if (entry.type === 'failed') {
        failed.add(entry.agentId);
        if (entry.error) lines.set(entry.agentId, firstLineOf(entry.error));
      } else if (entry.type === 'stopped') stopped.add(entry.agentId);
    }
    for (const [id, entry] of progress) if (!order.some((o) => o.id === id)) order.push({ id, label: entry.label, phase: entry.phaseTitle });
    const superseded = new Set<string>();
    for (const ids of startedByKey.values()) for (const id of ids.slice(0, -1)) superseded.add(id);

    const crew: CrewMember[] = [];
    for (const { id, label, phase } of order) {
      const entry = progress.get(id);
      const agentStatus_ = agentStatus(
        {
          started: true,
          supersededByRetry: superseded.has(id),
          journalResult: results.has(id),
          journalFailed: failed.has(id) && !results.has(id),
          journalStopped: stopped.has(id),
          progressState: entry?.state,
          cached: entry?.cached,
        },
        status,
      );
      // A reused agent's progress entry is stamped at the resume, so its own transcript says when it really worked.
      const reused = agentStatus_ === 'reused';
      let startedAt = reused ? undefined : entry?.startedAt;
      let endedAt = agentStatus_ === 'running' || reused ? undefined : entry?.lastProgressAt;
      if ((!startedAt || (!endedAt && agentStatus_ !== 'running')) && location.dir) {
        const times = await fileTimes(path.join(location.dir, `agent-${id}.jsonl`));
        startedAt ??= times?.born;
        if (agentStatus_ !== 'running') endedAt ??= times?.changed;
      }
      const line = lines.get(id) ?? (entry?.error ? firstLineOf(entry.error) : undefined);
      crew.push({ id, label: label ?? entry?.label ?? id, phase: phase ?? entry?.phaseTitle ?? '', status: agentStatus_, startedAt, endedAt, ...(line ? { line } : {}) });
    }

    const declared = (state?.phases ?? meta?.phases ?? []).map((p) => p.title).filter((t): t is string => typeof t === 'string');
    const counts = new Map<string, PhaseCount>();
    for (const title of declared) counts.set(title, { title, total: 0, done: 0, failed: 0, running: 0 });
    for (const member of crew) {
      if (member.status === 'retried') continue;
      const title = member.phase || 'Agents';
      const count = counts.get(title) ?? { title, total: 0, done: 0, failed: 0, running: 0 };
      count.total++;
      if (member.status === 'done' || member.status === 'reused') count.done++;
      else if (member.status === 'failed') count.failed++;
      else if (member.status === 'running') count.running++;
      counts.set(title, count);
    }

    const entries = [...progress.values()];
    // A resumed run's saved totals describe only the pass before it was cut off.
    const sum = (pick: (e: ProgressEntry) => number | undefined): number | undefined =>
      !resumed && entries.some((e) => pick(e) !== undefined) ? entries.reduce((n, e) => n + (pick(e) ?? 0), 0) : undefined;
    const crewMs = crew.reduce((n, m) => n + (m.startedAt && m.endedAt ? Math.max(0, m.endedAt - m.startedAt) : 0), 0);
    const ends = crew.map((m) => m.endedAt ?? 0);

    let limit = limitFrom(state?.error) ?? entries.map((e) => limitFrom(e.error)).find(Boolean);
    if (!limit && status !== 'running' && (status !== 'completed' || superseded.size > 0) && location.dir) {
      // Once a resumed run saves a new final state, the limit that stopped it only lives in the transcripts of the agents it cut off.
      const unfinished = crew.filter((m) => m.status === 'stopped' || m.status === 'failed' || m.status === 'retried').slice(-MAX_LIMIT_PROBES);
      for (const member of unfinished) {
        limit = limitFrom(await readTail(path.join(location.dir, `agent-${member.id}.jsonl`), LIMIT_TAIL_BYTES));
        if (limit) break;
      }
    }

    const extras: Extras = {
      endedAt: status === 'running'
        ? undefined
        : state?.startTime && state.durationMs && !resumed ? state.startTime + state.durationMs : Math.max(0, ...ends) || undefined,
      phaseCounts: [...counts.values()],
      crew,
      toolCalls: (!resumed ? state?.totalToolCalls : undefined) ?? sum((e) => e.toolCalls),
      tokens: (!resumed ? state?.totalTokens : undefined) ?? sum((e) => e.tokens),
      agentMs: sum((e) => e.durationMs) ?? (crewMs || undefined),
      model: state?.defaultModel ?? entries.find((e) => e.model)?.model,
      error: state?.error?.split('\n', 1)[0],
      limit,
      retries: superseded.size,
    };
    this.extrasCache.set(location.id, { key, extras });
    return extras;
  }

  /** By transcript: the agent's last words, kept because they soon fall out of the tail that is read. Empty when it has said nothing. */
  private said = new Map<string, string>();

  /** Reads the end of every working agent's transcript to say what it is doing now. */
  private async liveCalls(location: RunLocation, crew: CrewMember[]): Promise<LiveCall[]> {
    if (!location.dir) return [];
    const out: LiveCall[] = [];
    for (const member of crew.filter((m) => m.status === 'running').slice(0, MAX_LIVE_AGENTS)) {
      const file = path.join(location.dir, `agent-${member.id}.jsonl`);
      const call = liveCallFromTail(await readTail(file, LIVE_TAIL_BYTES), member.id, member.label);
      if (call) {
        const said = call.said ?? this.said.get(file) ?? liveCallFromTail(await readTail(file, SAID_TAIL_BYTES), member.id, member.label)?.said ?? '';
        this.said.set(file, said);
        if (said) call.said = said;
      }
      out.push(call ?? { agentId: member.id, agent: member.label, kind: 'other', title: 'Starting', since: member.startedAt ?? Date.now(), thinking: true });
    }
    return out;
  }

  async list(): Promise<RunListItem[]> {
    await this.discover();
    const alive = await this.aliveSessions();
    const now = Date.now();
    const items: RunListItem[] = [];
    for (const location of this.locations.values()) items.push(await this.listItem(location, alive, now));
    return items.sort((a, b) => Number(b.status === 'running') - Number(a.status === 'running') || b.updatedAt - a.updatedAt);
  }

  /**
   * Whether the configured Claude folder can be read, as the sentence to show the user when it cannot.
   * A missing or unreadable folder reads as "no runs", so the sidebar needs this to say why the list is empty.
   */
  folderProblem(): string | undefined {
    try {
      readdirSync(this.claudeDir);
      return undefined;
    } catch (error) {
      return (error as NodeJS.ErrnoException).code === 'ENOENT'
        ? `There is no Claude folder at ${this.claudeDir}.`
        : `The Claude folder at ${this.claudeDir} could not be read.`;
    }
  }

  private openRun(id: string): OpenRun {
    let run = this.open.get(id);
    if (!run) {
      run = { followers: new Map(), metas: new Map(), usedAt: 0 };
      this.open.set(id, run);
      if (this.open.size > MAX_OPEN_RUNS) {
        const oldest = [...this.open.entries()].filter(([key]) => key !== id).sort((a, b) => a[1].usedAt - b[1].usedAt)[0];
        if (oldest) this.open.delete(oldest[0]);
      }
    }
    run.usedAt = Date.now();
    return run;
  }

  /** Builds the run view, reading only what was appended since the last call, and reports progress on a first scan.
   * A view whose inputs have not moved is handed back as it was, with the same revision, so a live panel can skip re-sending it. */
  async view(id: string, onProgress?: (run: RunView) => void): Promise<RunView | undefined> {
    if (!this.locations.has(id)) await this.discover();
    let location = this.locations.get(id);
    if (!location) return undefined;
    if (location.group) {
      // Agents join a group while it runs, and the list may not have looked since.
      const { sessionId, sessionDir } = location;
      const group = (await this.subagents.groups(sessionId, sessionDir)).find((g) => g.id === id);
      if (!group) return undefined;
      location = this.groupLocation(group, location.projectDir);
      await this.subagents.findMessage(group);
    }
    const alive = await this.aliveSessions();
    const { crew: _crew, live: _live, phaseCounts: _counts, ...item } = await this.listItem(location, alive, Date.now(), false);
    const group = location.group && this.subagents.last(id);
    const state = group ? group.state : await this.readState(location);
    const journal = group ? group.journal : await this.readJournal(location);
    const script = group ? { meta: { phases: [] } } : await this.scriptFor(location);
    const open = this.openRun(id);

    const agentIds = new Set<string>();
    for (const entry of journal) if (entry.type === 'started' && entry.agentId) agentIds.add(entry.agentId);
    for (const entry of state?.workflowProgress ?? []) if (entry.type === 'workflow_agent' && entry.agentId) agentIds.add(entry.agentId);

    if (location.dir) {
      for (const name of await listDir(location.dir)) {
        const match = /^agent-(.+)\.jsonl$/.exec(name);
        if (match?.[1] && agentIds.has(match[1]) && !open.followers.has(match[1])) {
          open.followers.set(match[1], new TranscriptFollower(path.join(location.dir, name)));
        }
      }
      for (const agentId of agentIds) {
        if (!open.metas.has(agentId)) {
          const meta = await readJson<AgentMeta>(path.join(location.dir, `agent-${agentId}.meta.json`));
          if (meta) open.metas.set(agentId, meta);
        }
      }
    }

    const resumed = await this.resumed(location, state);
    const assemble = (scanning: boolean): RunView => assembleRun(item, state, journal, script, open, scanning, resumed);
    // Progress matters while a first scan is still folding transcripts in, not on a tick where nothing moved.
    let lastEmit = Date.now();
    if (!this.views.has(id)) onProgress?.(assemble(true));
    let pulled = false;
    for (const follower of open.followers.values()) {
      if (await follower.pull()) pulled = true;
      if (onProgress && pulled && Date.now() - lastEmit > 400) {
        lastEmit = Date.now();
        onProgress(assemble(true));
      }
    }

    // What pull() returned does not say whether the view moved: a trace request may have read the new lines first.
    // From here on nothing waits, so an overlapping request cannot change what is compared or build the same revision.
    const versions = [...open.followers].map(([agentId, follower]) => [agentId, follower.version]);
    const key = JSON.stringify([item, script, [...open.metas], versions, resumed]);
    const mark = this.views.get(id);
    if (mark && mark.state === state && mark.journal === journal && mark.journalLength === journal.length && mark.key === key) return mark.run;

    const run = assemble(false);
    run.rev = ++this.lastRev;
    // Deleting before setting moves the entry to the back, so when the cap bites, the run
    // rebuilt least recently leaves first rather than the one added longest ago.
    this.views.delete(id);
    this.views.set(id, { run, state, journal, journalLength: journal.length, key });
    if (this.views.size > MAX_VIEWS) {
      const oldest = [...this.views.keys()].find((key) => key !== id);
      if (oldest) this.views.delete(oldest);
    }
    return run;
  }

  async trace(runId: string, agentId: string): Promise<AgentTrace | undefined> {
    const location = this.locations.get(runId);
    const follower = this.open.get(runId)?.followers.get(agentId);
    if (!location || !follower) return undefined;
    await follower.pull();
    const journal = location.group ? this.subagents.last(runId)?.journal ?? [] : await this.readJournal(location);
    const result = journal.find((e) => e.type === 'result' && e.agentId === agentId)?.result;
    return follower.trace(runId, agentId, result);
  }

  async step(runId: string, agentId: string, stepId: string): Promise<StepDetail | undefined> {
    return this.open.get(runId)?.followers.get(agentId)?.detail(stepId);
  }
}
