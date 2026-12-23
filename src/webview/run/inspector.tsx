/** The inspector: one agent's calls, each rendered by the view that suits its tool. */
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'preact/hooks';
import type { AgentSummary, AgentTrace, Kind, StepDetail, StepItem, TraceItem } from '../../shared/types';
import { langFor, parseNumbered } from '../ui/code';
import { CodeBlock, CommandBlock, FileContent, WrapContext, type OpenFile } from './calls/code';
import { EditView } from './calls/diff';
import { OutputView } from './calls/output';
import { clockSeconds, duration, money, preciseDuration, tokens } from '../ui/format';
import { KindIcon, STATUS_WORDS, StatusGlyph } from '../ui/icons';
import { Markdown } from '../ui/markdown';
import { Legend } from './lanes';
import { Prose, Value } from '../ui/value';

export type LoadStep = (stepId: string) => Promise<StepDetail>;
export type { OpenFile };

const PROMPT_ROW = '#prompt';
const RESULT_ROW = '#result';

const str = (v: unknown): string => (typeof v === 'string' ? v : '');
const isStep = (item: TraceItem): item is StepItem => item.t === 'step';

/** Code views start unwrapped, scrolling sideways like an editor; the choice holds across calls and sessions. */
let wrapLines = (() => {
  try {
    return localStorage.getItem('workflowTrail.wrap') === '1';
  } catch {
    return false;
  }
})();

const filePath = (step: StepItem, input: Record<string, unknown>): string | undefined => str(input.file_path) || str(input.notebook_path) || step.path;

/** A view for each kind of tool; unknown tools show their input as labelled fields. */
function StepBody({ step, detail, cwd, openFile }: { step: StepItem; detail: StepDetail; cwd?: string; openFile: OpenFile }) {
  const { input, output, images, isError } = detail;
  if (detail.missing) return <p class="muted output-empty">This step's details are no longer in the transcript.</p>;
  const command = step.name === 'Bash' ? str(input.command) : undefined;
  const out = (failed = isError) => <OutputView text={output} failed={failed} cwd={cwd} openFile={openFile} command={command} />;
  const finished = step.state !== 'open';
  const path = filePath(step, input);
  let main;
  switch (step.name) {
    case 'Bash':
    case 'Monitor':
      main = (
        <>
          <CommandBlock command={str(input.command)} />
          {finished ? out() : <p class="muted output-empty">Output appears here when the command finishes.</p>}
        </>
      );
      break;
    case 'Edit':
      main = (
        <>
          <EditView
            path={path ?? ''}
            before={str(input.old_string)}
            after={str(input.new_string)}
            output={isError ? undefined : output}
            cwd={cwd}
            openFile={openFile}
            replaceAll={input.replace_all === true}
          />
          {isError && out(true)}
        </>
      );
      break;
    case 'Write': {
      const content = str(input.content);
      const lines = content.replace(/\n$/, '').split('\n').length;
      main = (
        <>
          <p class="muted output-empty">{lines.toLocaleString('en-US')} {lines === 1 ? 'line' : 'lines'} written</p>
          <CodeBlock code={content} lang={langFor(path)} onLine={path ? (line) => openFile(path, line) : undefined} />
          {isError && out(true)}
        </>
      );
      break;
    }
    case 'Read':
      main = images.length > 0 && !output?.trim()
        ? null
        : !isError && output && parseNumbered(output)
          ? <FileContent text={output} path={path} cwd={cwd} openFile={openFile} />
          : out();
      break;
    case 'WebSearch':
      main = out();
      break;
    case 'WebFetch':
      main = (
        <>
          {str(input.prompt) && <p class="fetch-question">{str(input.prompt)}</p>}
          {isError ? out(true) : <Prose text={output || 'No output.'} />}
        </>
      );
      break;
    case 'StructuredOutput':
      main = <Value value={input} />;
      break;
    case 'SubagentHandback':
      main = <Prose text={str(input.message)} />;
      break;
    default:
      main = (
        <>
          {Object.keys(input).length > 0 && <Value value={input} />}
          {finished && (output?.trim() || images.length === 0) && out()}
        </>
      );
  }
  return (
    <>
      {main}
      {images.map((image) => <img class="shot" alt="Screenshot from this step" src={`data:${image.mime};base64,${image.data}`} />)}
      {detail.truncated && <p class="muted output-empty">Output cut off because it is very large.</p>}
    </>
  );
}

function LiveTimer({ since }: { since: number }) {
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);
  return <span class="working num">{preciseDuration(now - since)}</span>;
}

function CallDetail({ step, live, load, cwd, openFile, onMove, onBack, canPrev, canNext }: {
  step: StepItem;
  live: boolean;
  load: LoadStep;
  cwd?: string;
  openFile: OpenFile;
  onMove: (delta: number) => void;
  onBack: () => void;
  canPrev: boolean;
  canNext: boolean;
}) {
  const cache = useRef(new Map<string, StepDetail>());
  const [, redraw] = useState(0);
  const [copied, setCopied] = useState(false);
  const [wrap, setWrap] = useState(wrapLines);
  const scroller = useRef<HTMLDivElement>(null);
  const finished = step.state !== 'open';
  const detail = cache.current.get(`${step.id}:${step.state}`);

  useEffect(() => {
    if (detail) return undefined;
    let gone = false;
    void load(step.id).then((loaded) => {
      cache.current.set(`${step.id}:${step.state}`, loaded);
      if (!gone) redraw((n) => n + 1);
    });
    return () => {
      gone = true;
    };
  }, [step.id, step.state]);
  useEffect(() => {
    if (scroller.current) scroller.current.scrollTop = 0;
  }, [step.id]);

  const toggleWrap = (): void => {
    wrapLines = !wrap;
    setWrap(wrapLines);
    try {
      localStorage.setItem('workflowTrail.wrap', wrapLines ? '1' : '0');
    } catch {
      // Storage is optional; the choice still holds until the panel closes.
    }
  };
  const copy = (): void => {
    const text = [str(detail?.input.command), detail?.output ?? ''].filter(Boolean).join('\n');
    void navigator.clipboard.writeText(text).then(() => {
      setCopied(true);
      setTimeout(() => setCopied(false), 1200);
    });
  };
  return (
    <div class={`detail state-${step.state}`}>
      <header class="detail-head">
        <button class="back-link linkish" onClick={onBack}>← Calls</button>
        <KindIcon kind={step.kind} />
        <strong class="detail-tool">{step.name}</strong>
        <span class={`state-chip state-chip-${finished ? step.state : live ? 'open' : 'lost'}`}>
          {finished ? (step.state === 'error' ? 'failed' : 'ok') : live ? 'running' : 'never finished'}
        </span>
        {step.exit !== undefined && <span class="state-chip state-chip-error num">exit {step.exit}</span>}
        {finished
          ? <span class="muted num">{preciseDuration(step.ms ?? 0)}</span>
          : live && <LiveTimer since={step.at} />}
        <span class="muted num detail-range">
          {clockSeconds(step.at)}{finished && step.ms !== undefined ? ` → ${clockSeconds(step.at + step.ms)}` : ''}
        </span>
        <span class="spacer" />
        <button class={`quiet-btn wrap-btn${wrap ? ' on' : ''}`} aria-pressed={wrap} title="Wrap long lines" onClick={toggleWrap}>Wrap</button>
        {step.path && <button class="quiet-btn" onClick={() => openFile(step.path!)}>Open file</button>}
        {detail && (str(detail.input.command) || detail.output) && <button class="quiet-btn" onClick={copy}>{copied ? 'Copied' : 'Copy'}</button>}
        <span class="stepper">
          <button aria-label="Previous call" disabled={!canPrev} onClick={() => onMove(-1)}>↑</button>
          <button aria-label="Next call" disabled={!canNext} onClick={() => onMove(1)}>↓</button>
        </span>
      </header>
      <div class="detail-scroll" ref={scroller}>
        <h3 class="detail-title">{step.title}</h3>
        {step.sub && step.sub !== step.title && step.kind !== 'command' && step.name !== 'Edit' && <p class="muted detail-sub">{step.sub}</p>}
        <WrapContext.Provider value={wrap}>
          {detail ? <StepBody step={step} detail={detail} cwd={cwd} openFile={openFile} /> : <p class="muted output-empty">Loading…</p>}
        </WrapContext.Provider>
      </div>
    </div>
  );
}

const STEP_MARK: Record<StepItem['state'], string> = { open: '', ok: '✓', error: '✕' };

function StepRow({ step, live, retry, picked, onPick }: { step: StepItem; live: boolean; retry: boolean; picked: boolean; onPick: (id: string) => void }) {
  const lost = step.state === 'open' && !live;
  return (
    <li>
      <button class={`row-step state-${step.state}${picked ? ' picked' : ''}`} data-row={step.id} aria-current={picked ? 'true' : undefined} title={step.sub || step.title} onClick={() => onPick(step.id)}>
        <span class="row-time num">{clockSeconds(step.at)}</span>
        <KindIcon kind={step.kind} />
        <span class="row-title">{step.title}</span>
        {retry && <span class="retry-chip">retry</span>}
        {step.added !== undefined && (
          <span class="row-counts num"><span class="plus">+{step.added}</span> <span class="minus">−{step.removed}</span></span>
        )}
        <span class="row-took num">
          {lost ? 'never finished' : step.state === 'open' ? <LiveTimer since={step.at} /> : (step.ms ?? 0) >= 100 ? preciseDuration(step.ms!) : ''}
        </span>
        <span class={`row-mark mark-${step.state}`} aria-label={step.state === 'error' ? 'Failed' : undefined}>{lost ? '–' : step.state === 'open' ? <span class="live-dot" /> : STEP_MARK[step.state]}</span>
      </button>
    </li>
  );
}

function CallList({ items, live, filter, hasPrompt, hasResult, picked, onPick }: {
  items: TraceItem[];
  live: boolean;
  filter: Kind | 'failed' | null;
  hasPrompt: boolean;
  hasResult: boolean;
  picked: string | null;
  onPick: (id: string) => void;
}) {
  // Built once per change, because a long agent has thousands of rows and the clock ticks every second.
  return useMemo(() => {
    const seen: StepItem[] = [];
    const rows = items.map((item) => {
      if (item.t === 'text') {
        if (filter) return null;
        const alarm = /^API Error\b/.test(item.text);
        return (
          <li key={item.id} class={alarm ? 'row-text alarm' : 'row-text'}>
            <span class="row-time num">{clockSeconds(item.at)}</span>
            <span class="row-prose"><Markdown text={item.text} /></span>
          </li>
        );
      }
      const before = seen[seen.length - 1];
      seen.push(item);
      if (filter && (filter === 'failed' ? item.state !== 'error' : item.kind !== filter)) return null;
      const retry = before?.state === 'error' && before.name === item.name && before.sub === item.sub;
      return <StepRow key={item.id} step={item} live={live} retry={retry} picked={picked === item.id} onPick={onPick} />;
    });
    const special = (id: string, label: string) => (
      <li key={id}>
        <button class={`row-step row-special${picked === id ? ' picked' : ''}`} data-row={id} onClick={() => onPick(id)}>
          <span class="row-title">{label}</span>
        </button>
      </li>
    );
    return (
      <ol class="calls">
        {hasPrompt && !filter && special(PROMPT_ROW, 'Instructions it was given')}
        {rows}
        {hasResult && !filter && special(RESULT_ROW, 'Result')}
      </ol>
    );
  }, [items, live, filter, hasPrompt, hasResult, picked, onPick]);
}

/** How one agent split its time between tools and thinking. */
function TimeSplit({ steps, elapsed }: { steps: StepItem[]; elapsed: number }) {
  if (elapsed <= 0 || !steps.length) return null;
  const byKind = new Map<Kind, number>();
  for (const s of steps) if (s.ms) byKind.set(s.kind, (byKind.get(s.kind) ?? 0) + s.ms);
  const tools = Math.min(elapsed, [...byKind.values()].reduce((a, b) => a + b, 0));
  const scaleBy = tools / Math.max(1, [...byKind.values()].reduce((a, b) => a + b, 0));
  return (
    <span class="ins-split" title={`${duration(tools)} in tool calls, ${duration(elapsed - tools)} thinking`}>
      <span class="split-bar" aria-hidden="true">
        {[...byKind].map(([kind, ms]) => <span class={`kind-${kind}`} style={{ width: `${((ms * scaleBy / elapsed) * 100).toFixed(2)}%` }} />)}
      </span>
      <span class="muted">{Math.round((tools / elapsed) * 100)}% in tools</span>
    </span>
  );
}

export function Inspector({ agent, attempts, trace, now, stepId, load, openFile, onPick, onAgent, onClose }: {
  agent: AgentSummary;
  attempts: AgentSummary[];
  onAgent: (id: string) => void;
  trace: AgentTrace | null;
  now: number;
  stepId: string | null;
  load: LoadStep;
  openFile: OpenFile;
  onPick: (id: string | null) => void;
  onClose: () => void;
}) {
  const [filter, setFilter] = useState<Kind | 'failed' | null>(null);
  const scroller = useRef<HTMLDivElement>(null);
  const pinned = useRef(true);
  const mine = trace?.agentId === agent.id ? trace : null;
  const items = mine?.items ?? [];
  const steps = useMemo(() => items.filter(isStep), [items]);
  const live = agent.status === 'running';
  const hasResult = mine?.result !== undefined && mine.result !== null;

  const latest = useMemo(() => {
    for (let i = steps.length - 1; i >= 0; i--) if (steps[i]!.state === 'open') return steps[i]!.id;
    return steps[steps.length - 1]?.id ?? null;
  }, [steps]);
  // With nothing picked, follow what is happening now; once it is over, show how it ended.
  const auto = !live && hasResult ? RESULT_ROW : latest ?? (mine?.prompt ? PROMPT_ROW : null);
  const shownId = stepId ?? auto;
  const shownAt = steps.findIndex((s) => s.id === shownId);
  const shown = shownAt >= 0 ? steps[shownAt]! : null;

  useLayoutEffect(() => {
    const el = scroller.current;
    if (el && live && !stepId && pinned.current) el.scrollTop = el.scrollHeight;
  }, [items, live, stepId]);
  useEffect(() => {
    if (!stepId) return;
    scroller.current?.querySelector(`[data-row="${CSS.escape(stepId)}"]`)?.scrollIntoView({ block: 'nearest' });
  }, [stepId, mine !== null]);

  const move = (delta: number): void => {
    const next = steps[Math.max(0, shownAt) + delta];
    if (next) onPick(next.id);
  };
  const toggle = (next: Kind | 'failed'): void => setFilter(filter === next ? null : next);

  const elapsed = agent.startedAt ? (agent.endedAt ?? (live ? now : agent.startedAt)) - agent.startedAt : 0;
  return (
    <section class={stepId ? 'inspector call-picked' : 'inspector'} aria-label={`${agent.label} details`}>
      <header class="ins-head">
        <StatusGlyph status={agent.status} />
        <strong class="ins-name">{agent.label}</strong>
        <span class="muted num">{STATUS_WORDS[agent.status]}{elapsed > 0 ? `, ${duration(elapsed)}` : ''}</span>
        {attempts.length > 1 && (
          <span class="segmented" role="radiogroup" aria-label="Attempts">
            {attempts.map((a) => (
              <button role="radio" aria-checked={a.id === agent.id} class={a.id === agent.id ? 'on' : ''} title={a.error ?? a.line} onClick={() => onAgent(a.id)}>
                Try {a.attempt}{a.replacedBy ? ' ✕' : ''}
              </button>
            ))}
          </span>
        )}
        <TimeSplit steps={steps} elapsed={elapsed} />
        <Legend tally={agent.tally} active={filter === 'failed' ? null : filter} onToggle={toggle} />
        {agent.failedCalls > 0 && (
          <button class={filter === 'failed' ? 'legend-item failed-filter on' : 'legend-item failed-filter'} aria-pressed={filter === 'failed'} onClick={() => toggle('failed')}>
            <span class="count">{agent.failedCalls}</span> failed
          </button>
        )}
        <span class="ins-facts num">
          {agent.outTokens > 0 && <span>{tokens(agent.outTokens)} out</span>}
          {(mine?.contextTokens ?? 0) > 0 && <span>{tokens(mine!.contextTokens)} in context</span>}
          {agent.costUsd !== undefined && (
            <span title={agent.costPartial ? "What this agent's tokens would cost at API list prices. Some of its usage could not be priced." : "What this agent's tokens would cost at API list prices"}>
              ≈ {money(agent.costUsd)}{agent.costPartial ? '+' : ''}
            </span>
          )}
          {agent.model && <span>{agent.model}</span>}
          {agent.worktree && <span class="tag">own worktree</span>}
        </span>
        <button class="close" onClick={onClose} aria-label="Close agent details">✕</button>
      </header>
      {agent.replacedBy && <p class="banner tone-warn-text ins-banner">A later attempt replaced this one{agent.error ? `. It ended with: ${agent.error}` : '.'}</p>}
      {agent.error && !agent.replacedBy && <p class="banner tone-bad-text ins-banner">{agent.error}</p>}
      <div class="ins-body">
        <div
          class="list-pane"
          ref={scroller}
          onScroll={(e) => {
            const el = e.currentTarget;
            pinned.current = el.scrollHeight - el.scrollTop - el.clientHeight < 40;
          }}
          onKeyDown={(e) => {
            if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
            e.preventDefault();
            move(e.key === 'ArrowDown' ? 1 : -1);
          }}
        >
          {stepId && live && <button class="follow-latest linkish" onClick={() => onPick(null)}>Follow the latest call</button>}
          {!mine && <p class="muted empty-note">Loading this agent's steps…</p>}
          {mine && items.length === 0 && <p class="muted empty-note">No steps yet.</p>}
          <CallList items={items} live={live} filter={filter} hasPrompt={!!mine?.prompt} hasResult={hasResult} picked={shownId} onPick={onPick} />
        </div>
        <div class="detail-pane">
          {shown && (
            <CallDetail
              key={agent.id}
              step={shown}
              live={live}
              load={load}
              cwd={mine?.cwd}
              openFile={openFile}
              onMove={move}
              onBack={() => onPick(null)}
              canPrev={shownAt > 0}
              canNext={shownAt >= 0 && shownAt < steps.length - 1}
            />
          )}
          {!shown && shownId === RESULT_ROW && (
            <div class="detail-scroll"><h3 class="detail-title">Result</h3><Value value={mine?.result} /></div>
          )}
          {!shown && shownId === PROMPT_ROW && (
            <div class="detail-scroll"><h3 class="detail-title">Instructions it was given</h3><Prose text={mine?.prompt ?? ''} /></div>
          )}
        </div>
      </div>
    </section>
  );
}
