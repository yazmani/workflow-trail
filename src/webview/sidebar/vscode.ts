/** Talking to the extension host, and the view state VS Code keeps between sessions. */
import type { FromSidebar, SidebarAction } from '../../shared/types';
import type { Grouping, Range, RunFilter } from './model';

interface VsCodeApi {
  postMessage(message: FromSidebar): void;
  getState(): Saved | undefined;
  setState(state: Saved): void;
}
export interface Saved {
  query: string;
  filter: RunFilter;
  grouping: Grouping;
  range: Range;
  collapsed: string[];
  project?: string;
  window?: [number, number];
  windowLabel?: string;
  expanded?: string;
}
declare function acquireVsCodeApi(): VsCodeApi;
export const vscode = acquireVsCodeApi();
export const send = (message: FromSidebar): void => vscode.postMessage(message);
export const act = (action: SidebarAction, runId: string): void => send({ type: 'run', action, runId });

export const DEFAULTS: Saved = { query: '', filter: 'all', grouping: 'time', range: '7d', collapsed: [] };
