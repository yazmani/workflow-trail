// Runs the extension inside a real, isolated VS Code window. Set VSCODE_EXECUTABLE to use a specific install;
// otherwise a stable VS Code is downloaded into .vscode-test.
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import { runTests } from '@vscode/test-electron';

// Set when launched from inside VS Code; it would make the test window start as plain Node.
delete process.env.ELECTRON_RUN_AS_NODE;

// fileURLToPath, not .pathname: on Windows a pathname keeps the leading slash and breaks paths with spaces.
const root = path.dirname(path.dirname(path.dirname(fileURLToPath(import.meta.url))));
const scratch = mkdtempSync(path.join(tmpdir(), 'workflow-trail-host-'));
try {
  await runTests({
    vscodeExecutablePath: process.env.VSCODE_EXECUTABLE || undefined,
    extensionDevelopmentPath: root,
    extensionTestsPath: path.join(root, 'test/e2e/suite.cjs'),
    launchArgs: ['--disable-extensions', '--disable-workspace-trust', '--user-data-dir', path.join(scratch, 'user'), '--extensions-dir', path.join(scratch, 'ext')],
    extensionTestsEnv: { TRAIL_FIXTURE_DIR: path.join(scratch, 'claude') },
  });
} finally {
  rmSync(scratch, { recursive: true, force: true });
}
