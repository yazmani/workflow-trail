/** The Runs sidebar: lays out its sections and keeps the state the host sends. */
import { render } from 'preact';
import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
import { isSubagents, type SidebarState, type ToSidebar } from '../../shared/types';
import { Empty, Footer, Problem, Section, Segmented, Skeleton } from './chrome';
import { Icon } from './icons';
import { PlanLimits, QuotaFreshness, QuotaInvite } from './limits';
import { LiveCard } from './live';
import { filterRuns, isLive, needsLook, type Range } from './model';
import { OverviewPanel } from './overview';
import { AttentionSection, RunList, SubagentSection } from './runs';
import { act, DEFAULTS, Saved, send, vscode } from './vscode';
import '../ui/fonts.css';
import './sidebar.css';

function App() {
  const [state, setState] = useState<SidebarState | null>(null);
  const [ui, setUi] = useState<Saved>({ ...DEFAULTS, ...vscode.getState() });
  const [now, setNow] = useState(Date.now());
  const search = useRef<HTMLInputElement>(null);
  const patch = (next: Partial<Saved>): void => setUi((held) => ({ ...held, ...next }));

  useEffect(() => {
    const onMessage = (event: MessageEvent<ToSidebar>): void => {
      if (event.data.type === 'state') setState(event.data.state);
      else if (event.data.type === 'focusSearch') search.current?.focus();
    };
    window.addEventListener('message', onMessage);
    send({ type: 'ready' });
    return () => window.removeEventListener('message', onMessage);
  }, []);
  useEffect(() => vscode.setState(ui), [ui]);

  const runs = state?.runs ?? [];
  const anyLive = runs.some(isLive);
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), anyLive ? 1000 : 30_000);
    return () => clearInterval(timer);
  }, [anyLive]);

  // Keyboard: arrows walk the rows, Enter opens, → and ← fold, P pins, / searches.
  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      const typing = e.target instanceof HTMLInputElement;
      if (e.key === '/' && !typing) {
        e.preventDefault();
        search.current?.focus();
        return;
      }
      if (typing) {
        if (e.key === 'ArrowDown') {
          e.preventDefault();
          document.querySelector<HTMLElement>('[data-nav]')?.focus();
        }
        return;
      }
      const items = [...document.querySelectorAll<HTMLElement>('[data-nav]')];
      const at = items.indexOf(document.activeElement as HTMLElement);
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault();
        const next = items[Math.max(0, Math.min(items.length - 1, at + (e.key === 'ArrowDown' ? 1 : -1)))];
        if (at === 0 && e.key === 'ArrowUp') search.current?.focus();
        else next?.focus();
        return;
      }
      const runId = (document.activeElement as HTMLElement | null)?.dataset.run;
      if (!runId) return;
      if (e.key === 'Enter') act('open', runId);
      else if (e.key === 'ArrowRight') patch({ expanded: runId });
      else if (e.key === 'ArrowLeft') patch({ expanded: undefined });
      else if (e.key.toLowerCase() === 'p') act('pin', runId);
      else return;
      e.preventDefault();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  const pinned = state?.pinned ?? [];
  const criteria = { query: ui.query, filter: ui.filter, pinned, project: ui.project, window: ui.window };
  const shown = useMemo(() => filterRuns(runs, criteria), [runs, ui.query, ui.filter, ui.project, ui.window, pinned]);
  const counts = useMemo(
    () => ({
      all: runs.length,
      live: runs.filter(isLive).length,
      issues: runs.filter(needsLook).length,
      pinned: runs.filter((r) => pinned.includes(r.id)).length,
    }),
    [runs, pinned],
  );

  if (!state) return <Skeleton />;
  if (state.error && runs.length === 0) return <Problem error={state.error} claudeDir={state.claudeDir} />;
  if (state.loaded && runs.length === 0) return <Empty claudeDir={state.claudeDir} />;

  const live = shown.filter(isLive);
  const settled = shown.filter((r) => !isLive(r));
  // Workflows alone make up the overview: subagents come by the dozen and would drown them.
  const workflows = runs.filter((r) => !isSubagents(r));
  const expand = (id: string): void => patch({ expanded: ui.expanded === id ? undefined : id });
  const narrowed = Boolean(ui.query || ui.project || ui.window || ui.filter !== 'all');
  const toggle = (key: string): void =>
    patch({ collapsed: ui.collapsed.includes(key) ? ui.collapsed.filter((k) => k !== key) : [...ui.collapsed, key] });
  const open = (key: string): boolean => !ui.collapsed.includes(key);

  return (
    <div class="side">
      <header class="toolbar">
        <label class="search">
          <Icon name="search" />
          <input
            ref={search}
            type="search"
            placeholder="Search runs, projects, agents"
            value={ui.query}
            onInput={(e) => patch({ query: e.currentTarget.value })}
            onKeyDown={(e) => {
              if (e.key === 'Escape') patch({ query: '' });
              if (e.key === 'Enter' && shown[0]) act('open', shown[0].id);
            }}
            aria-label="Search runs"
          />
          {ui.query ? (
            <button class="search-clear" onClick={() => patch({ query: '' })} aria-label="Clear search"><Icon name="x" /></button>
          ) : (
            <kbd>/</kbd>
          )}
        </label>
        <div class="filters" role="tablist" aria-label="Show">
          {(['all', 'live', 'issues', 'pinned'] as const).map((f) => (
            <button
              role="tab"
              aria-selected={ui.filter === f}
              class={`filter f-${f}${ui.filter === f ? ' on' : ''}`}
              onClick={() => patch({ filter: f })}
              disabled={f !== 'all' && counts[f] === 0 && ui.filter !== f}
            >
              {f === 'live' && counts.live > 0 && <span class="pulse" />}
              {{ all: 'All', live: 'Live', issues: 'Issues', pinned: 'Pinned' }[f]}
              <span class="count">{counts[f]}</span>
            </button>
          ))}
          <span class="spacer" />
          <button
            class="icon-btn"
            title={ui.grouping === 'time' ? 'Group by project' : 'Group by date'}
            aria-label={ui.grouping === 'time' ? 'Group by project' : 'Group by date'}
            onClick={() => patch({ grouping: ui.grouping === 'time' ? 'project' : 'time' })}
          >
            <Icon name={ui.grouping === 'time' ? 'layers' : 'clock'} />
          </button>
        </div>
        {(ui.project || ui.window) && (
          <div class="chips">
            {ui.project && (
              <button class="chip" onClick={() => patch({ project: undefined })}>
                <Icon name="folder" />{ui.project}<Icon name="x" class="chip-x" />
              </button>
            )}
            {ui.window && (
              <button class="chip" onClick={() => patch({ window: undefined, windowLabel: undefined })}>
                <Icon name="clock" />{ui.windowLabel}<Icon name="x" class="chip-x" />
              </button>
            )}
          </div>
        )}
      </header>

      <div class="scroll">
        {state.error && <p class="side-error" role="alert">{state.error} Showing the last list that worked.</p>}
        {live.length > 0 && (
          <Section id="live" title="Running now" count={live.length} open={open('live')} onToggle={toggle} accent>
            {live.map((run) => <LiveCard run={run} now={now} shown={state.shownRun === run.id} quota={state.quota} />)}
          </Section>
        )}

        {!narrowed && state.quota.mode === 'ask' && <QuotaInvite />}
        {!narrowed && state.quota.mode === 'on' && (
          <Section id="quota" title="Plan limits" open={open('quota')} onToggle={toggle}
            extra={<QuotaFreshness quota={state.quota} now={now} />}>
            <PlanLimits quota={state.quota} now={now} live={live.length > 0} />
          </Section>
        )}

        {!narrowed && workflows.length > 0 && (
          <Section id="overview" title="Overview" open={open('overview')} onToggle={toggle}
            extra={<Segmented value={ui.range} options={['24h', '7d', '30d']} onChange={(range) => patch({ range: range as Range })} />}>
            <OverviewPanel runs={workflows} range={ui.range} now={now}
              onBucket={(b, label) => patch({ window: [b.from, b.to], windowLabel: label })}
              onProject={(project) => patch({ project })} />
          </Section>
        )}

        {!narrowed && <AttentionSection runs={workflows} now={now} seen={state.seen} open={open('attention')} onToggle={toggle} />}

        {ui.filter !== 'live' && (
          <SubagentSection
            groups={settled.filter(isSubagents)}
            pinned={pinned}
            now={now}
            shownRun={state.shownRun}
            expanded={ui.expanded}
            onExpand={expand}
            open={open('subagents')}
            onToggle={toggle}
          />
        )}
        {ui.filter !== 'live' && (
          <RunList
            runs={settled.filter((r) => !isSubagents(r))}
            pinned={pinned}
            grouping={ui.grouping}
            now={now}
            shownRun={state.shownRun}
            expanded={ui.expanded}
            onExpand={expand}
            collapsed={ui.collapsed}
            onToggle={toggle}
            showPinnedGroup={ui.filter === 'all'}
          />
        )}
        {shown.length === 0 && (
          <div class="no-match">
            <p>No runs match{ui.query ? <> “{ui.query}”</> : ''}.</p>
            <button class="linkish" onClick={() => patch({ query: '', filter: 'all', project: undefined, window: undefined })}>Show every run</button>
          </div>
        )}
      </div>

      <Footer state={state} now={now} />
    </div>
  );
}

render(<App />, document.getElementById('app')!);
