import { describe, expect, it } from 'vitest';
import { reportMarkdown } from '../src/core/report';
import type { AgentSummary, RunView } from '../src/shared/types';
import { T0 } from './fixture';

const agent = (over: Partial<AgentSummary> & { id: string }): AgentSummary => ({
  label: over.id, status: 'done', toolCalls: 1, outTokens: 1, failedCalls: 0, tally: {}, calls: [], attempt: 1, startedAt: T0, endedAt: T0 + 60_000, ...over,
});

describe('reportMarkdown', () => {
  it('writes a run as Markdown with its phases, trouble and result', () => {
    const run: RunView = {
      id: 'wf_r', name: 'ship-it', summary: 'Ship the thing', project: 'app', status: 'completed', startedAt: T0, updatedAt: T0 + 120_000, endedAt: T0 + 120_000,
      agents: { total: 2, finished: 1, failed: 1, running: 0 },
      phases: [{ title: 'Build', agents: [agent({ id: 'one' }), agent({ id: 'two', status: 'failed', line: 'limit reached' }), agent({ id: 'old', status: 'retried', replacedBy: 'two' })] }],
      logs: [], tally: {}, toolCalls: 12, failedCalls: 1, outTokens: 4200, scanning: false, result: 'All shipped',
      insights: { toolMs: {}, agentMs: 0, activeMs: 0, peakParallel: 2, retriedAgents: 1, retriedMs: 0, slowest: [], files: [{ name: 'src/a.ts', path: '/r/src/a.ts', edits: 3, agents: ['one'] }],
        failures: [{ message: 'Exit code 1', count: 2, agents: ['two'], first: { agentId: 'two', agent: 'two', stepId: 's', label: 'x', kind: 'command', at: T0, ms: 1 } }] },
    };
    const md = reportMarkdown(run);
    expect(md).toContain('## ship-it · Finished');
    expect(md).toContain('took 2m · 2 agents (1 failed) · 12 tool calls · 4.2k tokens out');
    expect(md).toContain('| Build | 2 | 1 | 1 | 1m |');
    expect(md).toContain('- **two**: failed. limit reached');
    expect(md).toContain('- 2× Exit code 1 (two)');
    expect(md).toContain('- `src/a.ts`: 3 edits');
    expect(md).toMatch(/### Result\n\nAll shipped\n$/);
  });
});
