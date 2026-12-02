import { randomBytes } from 'node:crypto';
import * as vscode from 'vscode';

/** The page both webviews load: one bundle, its stylesheet and a strict content security policy. */
export function webviewHtml(webview: vscode.Webview, root: vscode.Uri, bundle: 'webview' | 'sidebar'): string {
  const nonce = randomBytes(16).toString('base64url');
  const asset = (file: string): vscode.Uri => webview.asWebviewUri(vscode.Uri.joinPath(root, 'dist', file));
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src ${webview.cspSource}; font-src ${webview.cspSource}; script-src 'nonce-${nonce}'; img-src data:;">
<meta name="viewport" content="width=device-width, initial-scale=1">
<link rel="stylesheet" href="${asset(`${bundle}.css`).toString()}">
<title>Workflow Trail</title></head>
<body><div id="app"></div><script nonce="${nonce}" src="${asset(`${bundle}.js`).toString()}"></script></body></html>`;
}
