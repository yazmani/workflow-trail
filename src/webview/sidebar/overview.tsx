/** The overview: totals, activity and where agent time went over a day, week or month. */
import { useState } from 'preact/hooks';
import type { RunListItem } from '../../shared/types';
import { plural } from './common';
import { Icon } from './icons';
import { activity, type Bucket, compact, longSpan, overview, projectShares, type Range } from './model';

export function OverviewPanel({ runs, range, now, onBucket, onProject }: {
  runs: RunListItem[];
  range: Range;
  now: number;
  onBucket: (b: Bucket, label: string) => void;
  onProject: (project: string) => void;
}) {
  const buckets = activity(runs, range, now);
  // The tiles count the same runs the chart draws: those that started inside the range.
  const recent = runs.filter((r) => r.startedAt >= buckets[0]!.from);
  if (!recent.length) return <p class="muted small">No workflow runs in the last {{ '24h': '24 hours', '7d': '7 days', '30d': '30 days' }[range]}.</p>;
  const o = overview(recent, now);
  const shares = projectShares(recent);
  const rate = o.successRate === undefined ? undefined : Math.round(o.successRate * 100);
  const parallel = o.wallMs ? o.agentMs / o.wallMs : 0;
  return (
    <div class="overview">
      <div class="tiles">
        <div class="tile">
          <div class="tile-head"><span>Runs</span>{rate !== undefined && <Ring value={o.successRate!} />}</div>
          <div class="tile-value num">{o.runs}</div>
          <div class="tile-sub">
            {rate !== undefined ? <><b class={rate >= 80 ? 'good' : rate >= 50 ? 'warn' : 'bad'}>{rate}%</b> clean</> : 'none settled'}
            {o.live > 0 && <> · {o.live} live</>}
          </div>
        </div>
        <div class="tile">
          <div class="tile-head"><span>Agent time</span></div>
          <div class="tile-value num">{longSpan(o.agentMs)}</div>
          <div class="tile-sub">{plural(o.agents, 'agent')}{parallel >= 1.5 && <> · ×{parallel.toFixed(1)} parallel</>}</div>
        </div>
        <div class="tile">
          <div class="tile-head"><span>Tool calls</span></div>
          <div class="tile-value num">{compact(o.toolCalls)}</div>
          <div class="tile-sub">{o.agents ? <>≈{Math.round(o.toolCalls / o.agents)} per agent</> : '—'}</div>
        </div>
        <div class="tile">
          <div class="tile-head"><span>Tokens</span></div>
          <div class="tile-value num">{compact(o.tokens)}</div>
          <div class="tile-sub">{o.runs ? <>≈{compact(o.tokens / o.runs)} per run</> : '—'}</div>
        </div>
      </div>
      {(o.failedAgents > 0 || o.retries > 0 || o.limitHits > 0) && (
        <ul class="facts">
          {o.failedAgents > 0 && <li><span class="dot bad" />{plural(o.failedAgents, 'agent')} failed</li>}
          {o.retries > 0 && <li><span class="dot muted-dot" />{plural(o.retries, 'retry', 'retries')}</li>}
          {o.limitHits > 0 && <li><Icon name="hourglass" class="warn" />{plural(o.limitHits, 'run')} hit a usage limit</li>}
        </ul>
      )}
      <ActivityChart buckets={buckets} range={range} onPick={onBucket} />
      {shares.length > 1 && (
        <div class="shares">
          <div class="mini-head">Where agent time went</div>
          {shares.map((s) => (
            <button class="share" onClick={() => onProject(s.project)} title={`Show only ${s.project}`}>
              <span class="share-name">{s.project}</span>
              <span class="share-bar"><i style={{ width: `${shares[0]!.agentMs ? (s.agentMs / shares[0]!.agentMs) * 100 : 0}%` }} /></span>
              <span class="share-val num">{longSpan(s.agentMs)}</span>
              <span class="share-runs num muted">{s.runs}</span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

function Ring({ value }: { value: number }) {
  const c = 2 * Math.PI * 6;
  return (
    <svg class="ring" viewBox="0 0 16 16" aria-hidden="true">
      <circle cx="8" cy="8" r="6" class="ring-track" />
      <circle cx="8" cy="8" r="6" class="ring-fill" style={{ strokeDasharray: `${value * c} ${c}` }} />
    </svg>
  );
}

const bucketLabel = (b: Bucket, range: Range): string =>
  range === '24h'
    ? `${new Date(b.from).toLocaleTimeString(undefined, { hour: 'numeric' })}–${new Date(b.to).toLocaleTimeString(undefined, { hour: 'numeric' })}`
    : new Date(b.from).toLocaleDateString(undefined, { weekday: range === '7d' ? 'short' : undefined, month: 'short', day: 'numeric' });

function ActivityChart({ buckets, range, onPick }: { buckets: Bucket[]; range: Range; onPick: (b: Bucket, label: string) => void }) {
  const [hover, setHover] = useState<number | null>(null);
  const max = Math.max(1, ...buckets.map((b) => b.completed + b.troubled + b.running));
  const total = buckets.reduce((n, b) => n + b.completed + b.troubled + b.running, 0);
  const shown = hover === null ? null : buckets[hover]!;
  return (
    <div class="activity">
      <div class="mini-head">
        {shown ? (
          <>
            <b>{bucketLabel(shown, range)}</b>
            <span class="muted">
              {' '}· {plural(shown.completed + shown.troubled + shown.running, 'run')}
              {shown.troubled > 0 && `, ${shown.troubled} with issues`}
              {shown.agentMs > 0 && ` · ${longSpan(shown.agentMs)} agent time`}
            </span>
          </>
        ) : (
          <>Activity <span class="muted">· {plural(total, 'run')} started</span></>
        )}
      </div>
      <div class={`bars r-${range}`} onMouseLeave={() => setHover(null)}>
        {buckets.map((b, i) => {
          const n = b.completed + b.troubled + b.running;
          const h = (k: number): string => `${(k / max) * 100}%`;
          return (
            <button
              class={`bar${n === 0 ? ' empty' : ''}${hover === i ? ' hot' : ''}`}
              onMouseEnter={() => setHover(i)}
              onFocus={() => setHover(i)}
              onClick={() => n && onPick(b, bucketLabel(b, range))}
              aria-label={`${bucketLabel(b, range)}: ${plural(n, 'run')}`}
            >
              <span class="stack">
                <i class="b-running" style={{ height: h(b.running) }} />
                <i class="b-troubled" style={{ height: h(b.troubled) }} />
                <i class="b-completed" style={{ height: h(b.completed) }} />
              </span>
            </button>
          );
        })}
      </div>
      <div class="axis">
        <span>{bucketLabel(buckets[0]!, range)}</span>
        <span>{range === '24h' ? 'now' : 'today'}</span>
      </div>
    </div>
  );
}

