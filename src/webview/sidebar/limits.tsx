/** Plan limits: how much of each usage window is used and when it resets. */
import { clockText, forecast, periodOf, PROBLEM_TEXT, type QuotaWindow, resetText, spanText } from '../../core/quota';
import type { QuotaState } from '../../shared/types';
import { Icon } from './icons';
import { ago } from './model';
import { send } from './vscode';

export function QuotaInvite() {
  return (
    <section class="quota-invite">
      <div class="qi-head">
        <Icon name="gauge" />
        <strong>See what's left of your plan</strong>
        <span class="spacer" />
        <button class="icon-btn" aria-label="Don't show plan limits" title="Not now" onClick={() => send({ type: 'quota', action: 'dismiss' })}><Icon name="x" /></button>
      </div>
      <p>Your 5-hour and weekly limits, and a warning when a running workflow is on course to hit one before it resets.</p>
      <div class="qi-actions">
        <button class="btn primary" onClick={() => send({ type: 'quota', action: 'enable' })}>Show plan limits</button>
        <button class="linkish" onClick={() => send({ type: 'quota', action: 'dismiss' })}>Not now</button>
      </div>
      <p class="qi-fine">Uses the sign-in Claude Code already has to ask Anthropic for your usage, as <code>/usage</code> does. The sign-in is never stored or sent anywhere else.</p>
    </section>
  );
}

export function QuotaFreshness({ quota, now }: { quota: QuotaState; now: number }) {
  return (
    <span class="quota-fresh">
      {quota.at && <span class="muted">{ago(quota.at, now)}</span>}
      <button class={`icon-btn${quota.checking ? ' spinning' : ''}`} aria-label="Check plan limits now" title="Check now" disabled={quota.checking} onClick={() => send({ type: 'quota', action: 'refresh' })}>
        <Icon name="refresh" />
      </button>
    </span>
  );
}

const quotaTone = (percent: number): string => (percent >= 90 ? 'bad' : percent >= 70 ? 'warn' : 'ok');

function QuotaRow({ window, quota, now, live }: { window: QuotaWindow; quota: QuotaState; now: number; live: boolean }) {
  const period = periodOf(window.kind);
  // Where an even pace through the window would be now: usage past this mark is burning faster than the window allows.
  const elapsed = window.resetsAt > now ? Math.min(1, Math.max(0, 1 - (window.resetsAt - now) / period)) : undefined;
  const f = forecast(window, quota.history[window.key] ?? [], now);
  const tone = quotaTone(window.percent);
  const ahead = elapsed !== undefined && window.percent > elapsed * 100 + 5;
  let note: preact.ComponentChildren = null;
  if (window.percent >= 100) note = <span class="bad">used up</span>;
  else if (f?.hitsAt) note = <span class="bad" title="At the pace of the last half hour">runs out ~{clockText(f.hitsAt, now)}</span>;
  else if (f && f.atReset !== undefined && (live || f.ratePerHour > 0)) note = <span title="At the pace of the last half hour">≈{Math.round(f.atReset)}% at reset</span>;
  else if (elapsed !== undefined) note = <span class={ahead ? 'warn' : undefined} title={`An even pace would be at ${Math.round(elapsed * 100)}% by now`}>{ahead ? 'ahead of pace' : 'on pace'}</span>;
  return (
    <div class={`q-row q-${tone}${window.active ? ' q-active' : ''}`}>
      <div class="q-top">
        <span class="q-label">{window.label}</span>
        {window.active && <span class="q-binding" title="The limit that applies right now">binding</span>}
        <span class="spacer" />
        <span class="q-pct num">{Math.round(window.percent)}<small>%</small></span>
      </div>
      <div class="q-bar" role="meter" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(window.percent)} aria-label={`${window.label}: ${Math.round(window.percent)}% used`}>
        <i class="q-fill" style={{ width: `${Math.min(100, window.percent)}%` }} />
        {f?.atReset !== undefined && f.atReset > window.percent && <i class="q-proj" style={{ left: `${Math.min(100, window.percent)}%`, width: `${Math.min(100, f.atReset) - Math.min(100, window.percent)}%` }} />}
        {elapsed !== undefined && <i class="q-pace" style={{ left: `${elapsed * 100}%` }} title={`An even pace would be at ${Math.round(elapsed * 100)}% by now`} />}
      </div>
      <div class="q-foot">
        <span title={resetText(window, now)}>{window.resetsAt > now ? <>resets in {spanText(window.resetsAt - now)} · {clockText(window.resetsAt, now)}</> : 'resetting'}</span>
        <span class="spacer" />
        {note}
      </div>
    </div>
  );
}

export function PlanLimits({ quota, now, live }: { quota: QuotaState; now: number; live: boolean }) {
  if (!quota.windows.length) {
    return <p class="quota-empty muted">{quota.problem ? PROBLEM_TEXT[quota.problem] : quota.checking ? 'Asking Anthropic…' : 'No limits to show yet.'}</p>;
  }
  const credits = quota.credits;
  return (
    <div class="plan-limits">
      {quota.windows.map((w) => <QuotaRow window={w} quota={quota} now={now} live={live} />)}
      {credits && (
        <div class="q-credits">
          <span>Extra usage</span>
          <span class="spacer" />
          <span class="num">
            {credits.used.toLocaleString(undefined, { style: 'currency', currency: credits.currency })}
            {credits.limit !== undefined && <span class="muted"> of {credits.limit.toLocaleString(undefined, { style: 'currency', currency: credits.currency, maximumFractionDigits: 0 })}</span>}
          </span>
        </div>
      )}
      {quota.problem && <p class="quota-problem">{PROBLEM_TEXT[quota.problem]}{quota.at ? ` Showing the reading from ${spanText(now - quota.at)} ago.` : ''}</p>}
    </div>
  );
}
