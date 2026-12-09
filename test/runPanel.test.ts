import { describe, expect, it, vi } from 'vitest';
import type * as vscode from 'vscode';
import type { ReaderClient } from '../src/host/readerClient';
import { RunPanel } from '../src/host/runPanel';
import type { AgentTrace, FromWebview, RunView, ToWebview } from '../src/shared/types';

/** A run panel on a fake webview and reader: what the webview says goes in, what the host posts is kept. */
function openPanel(run: Partial<RunView>, traceVersion: number) {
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
    call: async (method: string, args: string[]) => {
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
});
