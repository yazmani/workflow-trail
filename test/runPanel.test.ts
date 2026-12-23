import { describe, expect, it, vi } from 'vitest';
import type * as vscode from 'vscode';
import type { ReaderClient } from '../src/host/readerClient';
import { RunPanel } from '../src/host/runPanel';
import type { AgentTrace, FromWebview, RunView, ToWebview } from '../src/shared/types';

/** A run panel on a fake webview and reader: what the webview says goes in, what the host posts is kept. */
function openPanel(
  run: Partial<RunView>,
  traceVersion: number,
  before?: (method: string, onProgress?: (run: RunView) => void) => Promise<void> | void,
) {
  const posted: ToWebview[] = [];
  let receive: (message: FromWebview) => void = () => undefined;
  const webview = {
    options: {},
    html: '',
    cspSource: 'csp',
    asWebviewUri: (uri: unknown) => uri,
    postMessage: async (message: ToWebview) => posted.push(message) > 0,
    onDidReceiveMessage: (listener: (message: FromWebview) => void) => (receive = listener),
  };
  const panel = { visible: true, webview, onDidChangeViewState: () => undefined, onDidDispose: () => undefined, reveal: () => undefined };
  const client = {
    call: async (method: string, args: string[], onProgress?: (run: RunView) => void) => {
      await before?.(method, onProgress);
      if (method === 'view') return { rev: 1, ...run };
      if (method === 'trace') return { runId: args[0], agentId: args[1], version: traceVersion, items: [] } as unknown as AgentTrace;
      return undefined;
    },
  };
  const host = { runs: () => [], refreshList: async () => undefined, changed: () => undefined, opened: () => undefined };
  const runPanel = new RunPanel({ path: '/ext' } as vscode.Uri, client as unknown as ReaderClient, host);
  runPanel.restore(panel as unknown as vscode.WebviewPanel, run.id);
  const traces = (): ToWebview[] => posted.filter((m) => m.type === 'trace');
  return { send: (message: FromWebview) => receive(message), posted, traces };
}

describe('RunPanel', () => {
  it('sends an agent its trace again when the webview asks after deselecting it', async () => {
    const { send, posted, traces } = openPanel({ id: 'wf_done', status: 'completed' }, 5);
    send({ type: 'ready', runId: 'wf_done' });
    await vi.waitFor(() => expect(posted.some((m) => m.type === 'run')).toBe(true));

    send({ type: 'trace', runId: 'wf_done', agentId: 'a1' });
    await vi.waitFor(() => expect(traces()).toHaveLength(1));
    // Closing the inspector drops the webview's copy; selecting the agent again asks for it.
    send({ type: 'trace', runId: 'wf_done', agentId: null });
    send({ type: 'trace', runId: 'wf_done', agentId: 'a1' });
    await vi.waitFor(() => expect(traces()).toHaveLength(2));
  });

  it('sends the run again when the page is rebuilt after its tab was hidden', async () => {
    const { send, posted } = openPanel({ id: 'wf_done', status: 'completed' }, 5);
    const runs = (): ToWebview[] => posted.filter((m) => m.type === 'run');
    send({ type: 'ready', runId: 'wf_done' });
    await vi.waitFor(() => expect(runs()).toHaveLength(1));
    // VS Code destroys a hidden page and loads it anew when shown, so its script says ready again.
    send({ type: 'ready', runId: 'wf_done' });
    await vi.waitFor(() => expect(runs()).toHaveLength(2));
  });

  it('answers a page that gets ready while a refresh is still finishing', async () => {
    let release: () => void = () => undefined;
    const held = new Promise<void>((resolve) => (release = resolve));
    const { send, posted } = openPanel({ id: 'wf_done', status: 'completed' }, 5, (method) => (method === 'trace' ? held : undefined));
    const runs = (): ToWebview[] => posted.filter((m) => m.type === 'run');
    send({ type: 'trace', runId: 'wf_done', agentId: 'a1' });
    send({ type: 'ready', runId: 'wf_done' });
    await vi.waitFor(() => expect(runs()).toHaveLength(1));
    // The run was posted, but that refresh is still waiting on the agent's trace.
    send({ type: 'ready', runId: 'wf_done' });
    release();
    await vi.waitFor(() => expect(runs()).toHaveLength(2));
  });

  it('sends the finished view after a partial one, even at a revision it sent before', async () => {
    const { send, posted } = openPanel({ id: 'wf_live', status: 'completed' }, 5, (method, onProgress) => {
      if (method === 'view') onProgress?.({ id: 'wf_live', status: 'completed', scanning: true } as RunView);
    });
    const last = (): ToWebview | undefined => posted.filter((m) => m.type === 'run').at(-1);
    send({ type: 'ready', runId: 'wf_live' });
    await vi.waitFor(() => expect(last()).toMatchObject({ run: { rev: 1 } }));
    const before = posted.length;
    send({ type: 'ready', runId: 'wf_live' });
    await vi.waitFor(() => expect(posted.length).toBeGreaterThan(before + 1));
    expect(last()).toMatchObject({ run: { rev: 1 } });
  });
});
