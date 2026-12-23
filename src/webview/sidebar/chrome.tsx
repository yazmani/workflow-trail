/** The sidebar's frame: collapsible sections, segmented controls, the footer and the loading and empty states. */
import { isSubagents, type NotifyMode, type SidebarState } from '../../shared/types';
import { plural } from './common';
import { Icon } from './icons';
import { ago } from './model';
import { send } from './vscode';

export function Section(props: {
  id: string;
  title: string;
  count?: number;
  open: boolean;
  onToggle: (id: string) => void;
  extra?: preact.ComponentChildren;
  accent?: boolean;
  children: preact.ComponentChildren;
}) {
  return (
    <section class={`section${props.accent ? ' accent' : ''}`}>
      <div class="section-head">
        <button class="section-title" aria-expanded={props.open} onClick={() => props.onToggle(props.id)}>
          <Icon name="chevron" class={props.open ? 'rot' : ''} />
          {props.title}
          {props.count !== undefined && <span class="count">{props.count}</span>}
        </button>
        {props.open && props.extra}
      </div>
      {props.open && <div class="section-body">{props.children}</div>}
    </section>
  );
}

export function Segmented({ value, options, onChange }: { value: string; options: string[]; onChange: (v: string) => void }) {
  return (
    <div class="seg" role="radiogroup">
      {options.map((o) => (
        <button role="radio" aria-checked={value === o} class={value === o ? 'on' : ''} onClick={() => onChange(o)}>{o}</button>
      ))}
    </div>
  );
}

const NOTIFY_NEXT: Record<NotifyMode, NotifyMode> = { all: 'failures', failures: 'off', off: 'all' };
const NOTIFY_WORDS: Record<NotifyMode, string> = {
  all: 'Notifying when runs finish',
  failures: 'Notifying only when runs fail',
  off: 'Notifications off',
};

export function Footer({ state, now }: { state: SidebarState; now: number }) {
  const workflows = state.runs.filter((r) => !isSubagents(r)).length;
  const projects = new Set(state.runs.map((r) => r.project)).size;
  return (
    <footer class="footer">
      <span class="footer-text" title={`Reading ${state.claudeDir}`}>
        {plural(workflows, 'run')} · {plural(projects, 'project')} · updated {ago(state.at, now)}
      </span>
      <span class="spacer" />
      <button
        class={`icon-btn${state.notify === 'off' ? '' : ' on'}`}
        title={`${NOTIFY_WORDS[state.notify]}. Click for: ${NOTIFY_WORDS[NOTIFY_NEXT[state.notify]].toLowerCase()}`}
        aria-label={NOTIFY_WORDS[state.notify]}
        onClick={() => send({ type: 'notify', mode: NOTIFY_NEXT[state.notify] })}
      >
        <Icon name={state.notify === 'off' ? 'bellOff' : state.notify === 'failures' ? 'bellDot' : 'bell'} />
      </button>
      <button class="icon-btn" title="Settings" aria-label="Settings" onClick={() => send({ type: 'settings' })}>
        <Icon name="gear" />
      </button>
    </footer>
  );
}

export function Skeleton() {
  return (
    <div class="side skeleton" aria-busy="true" aria-label="Loading runs">
      <div class="sk sk-search" />
      <div class="sk sk-tiles" />
      {[0, 1, 2, 3, 4].map(() => <div class="sk sk-row" />)}
    </div>
  );
}

/** The tail both no-runs states share: which folder is being read, and how to point somewhere else. */
function FolderFoot({ claudeDir }: { claudeDir: string }) {
  return (
    <>
      <p class="muted small">Reading <code>{claudeDir}</code></p>
      <button class="btn" onClick={() => send({ type: 'settings' })}><Icon name="gear" />Change folder</button>
    </>
  );
}

/** The run list could not be read: what went wrong, and the two ways out of it. */
export function Problem({ error, claudeDir }: { error: string; claudeDir: string }) {
  return (
    <div class="empty-state problem">
      <Icon name="warn" class="problem-icon" />
      <h2>Workflow Trail can't read your runs</h2>
      <p>{error}</p>
      <FolderFoot claudeDir={claudeDir} />
      <button class="linkish" onClick={() => send({ type: 'refresh' })}>Try again</button>
    </div>
  );
}

export function Empty({ claudeDir }: { claudeDir: string }) {
  return (
    <div class="empty-state">
      <svg class="empty-art" viewBox="0 0 128 72" aria-hidden="true">
        <path class="ea-trail" d="M14 14 L34 60 L64 28 L94 60 L114 14" pathLength="1" />
        <circle class="ea-stop" cx="14" cy="14" r="5" />
        <circle class="ea-stop" cx="34" cy="60" r="5" />
        <circle class="ea-stop" cx="64" cy="28" r="5" />
        <circle class="ea-stop" cx="94" cy="60" r="5" />
        <circle class="ea-here-glow" cx="114" cy="14" r="9" />
        <circle class="ea-here" cx="114" cy="14" r="5" />
      </svg>
      <h2>Nothing has run yet</h2>
      <p>When Claude Code runs a workflow or starts subagents, they show up here live: every agent, every tool call, and how it ended.</p>
      <ol class="empty-steps">
        <li>Ask Claude Code for a workflow, or to use subagents.</li>
        <li>Watch it here while it runs.</li>
        <li>Open any run to replay it call by call.</li>
      </ol>
      <FolderFoot claudeDir={claudeDir} />
    </div>
  );
}
