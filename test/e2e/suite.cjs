// Checks what only a real host can: activation, the worker bundle loading, and the panel opening.
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const vscode = require('vscode');

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
async function until(check, what) {
  for (let i = 0; i < 100; i++) {
    const value = await check();
    if (value) return value;
    await sleep(100);
  }
  throw new Error(`Timed out waiting for ${what}`);
}

function writeFixture(claudeDir) {
  const session = path.join(claudeDir, 'projects', '-repo', 'session-1');
  const dir = path.join(session, 'subagents', 'workflows', 'wf_host');
  fs.mkdirSync(dir, { recursive: true });
  const at = new Date().toISOString();
  fs.writeFileSync(
    path.join(dir, 'journal.jsonl'),
    `${JSON.stringify({ type: 'started', key: 'k', agentId: 'a1', label: 'build:one', phase: 'Build' })}\n` +
      `${JSON.stringify({ type: 'result', key: 'k', agentId: 'a1', result: 'All good' })}\n`,
  );
  fs.writeFileSync(
    path.join(dir, 'agent-a1.jsonl'),
    `${JSON.stringify({ type: 'user', timestamp: at, message: { content: 'Build it' } })}\n`,
  );
  // A subagent the session started itself, long done.
  fs.writeFileSync(
    path.join(session, 'subagents', 'agent-s1.jsonl'),
    `${JSON.stringify({ type: 'user', promptId: 'p1', timestamp: at, message: { content: 'Look around' } })}\n` +
      `${JSON.stringify({ type: 'assistant', timestamp: at, message: { stop_reason: 'end_turn', content: [{ type: 'text', text: 'Looked' }] } })}\n`,
  );
  fs.writeFileSync(path.join(session, 'subagents', 'agent-s1.meta.json'), JSON.stringify({ description: 'Look around', finished: true }));
  fs.mkdirSync(path.join(claudeDir, 'sessions'), { recursive: true });
  fs.writeFileSync(path.join(claudeDir, 'sessions', `${process.pid}.json`), JSON.stringify({ pid: process.pid, sessionId: 'session-1' }));
}

exports.run = async function run() {
  const claudeDir = process.env.TRAIL_FIXTURE_DIR;
  writeFixture(claudeDir);
  const extension = vscode.extensions.getExtension('yazmani.workflow-trail');
  assert.ok(extension, 'extension is present');
  const api = await extension.activate();

  await vscode.workspace.getConfiguration('workflowTrail').update('claudeDir', claudeDir, vscode.ConfigurationTarget.Global);
  await vscode.commands.executeCommand('workflowTrail.refresh');
  // Activation already listed the default folder, so wait for the list from the fixture folder.
  const runs = await until(async () => {
    await vscode.commands.executeCommand('workflowTrail.refresh');
    return api.runs()[0]?.id === 'wf_host' ? api.runs() : null;
  }, 'the worker to list the fixture run');
  assert.strictEqual(runs[0].status, 'running');
  assert.strictEqual(runs[0].agents.finished, 1);
  assert.deepStrictEqual(runs.filter((r) => r.kind === 'subagents').map((r) => [r.name, r.status]), [['Look around', 'completed']]);

  // Opening the Runs sidebar and its search must work in a real host.
  await vscode.commands.executeCommand('workflowTrail.focusSearch');
  await vscode.commands.executeCommand('workflowTrail.run.copyId', { runId: 'wf_host' });
  assert.strictEqual(await vscode.env.clipboard.readText(), 'wf_host');

  await vscode.commands.executeCommand('workflowTrail.openLatest');
  const tab = await until(() => {
    const active = vscode.window.tabGroups.activeTabGroup.activeTab;
    return active && active.input instanceof vscode.TabInputWebview ? active : null;
  }, 'the run panel to open');
  assert.ok(tab.input.viewType.includes('workflowTrail.run'), `unexpected view type ${tab.input.viewType}`);

  // The host only sends a run after the webview's script has started and asked for it, so this proves it ran under the real CSP.
  await until(() => api.shownRun() === 'wf_host', 'the webview to load and request its run');
  await sleep(500);
  await vscode.commands.executeCommand('workbench.action.closeActiveEditor');
  await vscode.commands.executeCommand('workflowTrail.openRun', 'wf_host');
  await until(() => vscode.window.tabGroups.activeTabGroup.activeTab?.input instanceof vscode.TabInputWebview, 'the panel to reopen');
};
