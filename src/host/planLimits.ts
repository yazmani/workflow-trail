import type * as vscode from 'vscode';
import { quotaCredits, quotaWindows, recordSamples, type QuotaSample } from '../core/quota';
import type { QuotaState } from '../shared/types';
import { fetchUsage } from './quotaSource';
import { claudeDir, planLimitsMode } from './settings';

const HISTORY_KEY = 'workflowTrail.quotaHistory';
/** Plan usage moves slowly; read it every few minutes, more often while a workflow is spending it. */
const REFRESH_MS = 5 * 60_000;
const LIVE_REFRESH_MS = 2 * 60_000;
const RETRY_MS: Record<string, number> = { expired: 2 * 60_000, 'signed-out': 15 * 60_000, denied: 30 * 60_000, unexpected: 30 * 60_000 };

/** Plan limits: polls usage while the setting is on and keeps a short history to project from. */
export class PlanLimits implements vscode.Disposable {
  private readonly quota: Omit<QuotaState, 'mode'>;
  private tick: NodeJS.Timeout | undefined;

  constructor(
    private readonly memento: vscode.Memento,
    private readonly isLive: () => boolean,
    private readonly onChange: () => void,
  ) {
    this.quota = { windows: [], checking: false, history: memento.get<Record<string, QuotaSample[]>>(HISTORY_KEY, {}) };
  }

  get on(): boolean {
    return planLimitsMode() === 'on';
  }

  state(): QuotaState {
    return { ...this.quota, mode: planLimitsMode() };
  }

  /** Reads usage now, then schedules the next read. */
  async poll(): Promise<void> {
    this.stop();
    const quota = this.quota;
    if (!this.on || quota.checking) return;
    quota.checking = true;
    this.onChange();
    try {
      const result = await fetchUsage(claudeDir());
      const now = Date.now();
      if (result.ok) {
        const windows = quotaWindows(result.payload);
        if (windows.length) {
          quota.windows = windows;
          quota.credits = quotaCredits(result.payload);
          quota.at = now;
          quota.problem = undefined;
          quota.history = recordSamples(quota.history, windows, now);
          void this.memento.update(HISTORY_KEY, quota.history);
        } else quota.problem = 'unexpected';
      } else quota.problem = result.problem;
    } finally {
      quota.checking = false;
    }
    this.onChange();
    const wait = (quota.problem && RETRY_MS[quota.problem]) || (this.isLive() ? LIVE_REFRESH_MS : REFRESH_MS);
    this.tick = setTimeout(() => void this.poll(), wait);
  }

  /** Reads usage again when the last read is more than a minute old. */
  pollIfStale(): void {
    if (this.on && Date.now() - (this.quota.at ?? 0) > 60_000) void this.poll();
  }

  /** Stops polling and forgets what was read, keeping the history. */
  reset(): void {
    this.stop();
    this.quota.windows = [];
    this.quota.credits = undefined;
    this.quota.problem = undefined;
    this.quota.at = undefined;
  }

  private stop(): void {
    if (this.tick) clearTimeout(this.tick);
    this.tick = undefined;
  }

  dispose(): void {
    this.stop();
  }
}
