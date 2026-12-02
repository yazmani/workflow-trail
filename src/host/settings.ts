import * as os from 'node:os';
import * as path from 'node:path';
import * as vscode from 'vscode';
import type { NotifyMode, PlanLimitsMode } from '../shared/types';

/** The extension's settings, read fresh each time so changes apply without a reload. */
const config = (): vscode.WorkspaceConfiguration => vscode.workspace.getConfiguration('workflowTrail');

export const claudeDir = (): string =>
  config().get<string>('claudeDir')?.trim() || process.env.CLAUDE_CONFIG_DIR?.trim() || path.join(os.homedir(), '.claude');
export const notifyMode = (): NotifyMode => config().get<NotifyMode>('notify', 'all');
export const planLimitsMode = (): PlanLimitsMode => config().get<PlanLimitsMode>('planLimits', 'ask');

export const setSetting = (key: 'notify' | 'planLimits', value: string): Thenable<void> =>
  config().update(key, value, vscode.ConfigurationTarget.Global);
