import * as vscode from 'vscode';
import type { FromSidebar, ToSidebar } from '../shared/types';
import { webviewHtml } from './webviewHtml';

export const SIDEBAR_VIEW = 'workflowTrail.runs';

/** The Runs sidebar: a webview so it can show live work, insights and actions a tree cannot. */
export class SidebarProvider implements vscode.WebviewViewProvider {
  view: vscode.WebviewView | undefined;

  constructor(
    private readonly root: vscode.Uri,
    private readonly onMessage: (message: FromSidebar) => void,
    private readonly onVisible: () => void,
  ) {}

  resolveWebviewView(view: vscode.WebviewView): void {
    this.view = view;
    view.webview.options = { enableScripts: true, localResourceRoots: [vscode.Uri.joinPath(this.root, 'dist')] };
    view.webview.html = webviewHtml(view.webview, this.root, 'sidebar');
    view.webview.onDidReceiveMessage((message: FromSidebar) => this.onMessage(message));
    view.onDidChangeVisibility(() => view.visible && this.onVisible());
    view.onDidDispose(() => {
      if (this.view === view) this.view = undefined;
    });
  }

  post(message: ToSidebar): void {
    void this.view?.webview.postMessage(message);
  }

  get visible(): boolean {
    return Boolean(this.view?.visible);
  }
}
