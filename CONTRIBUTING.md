# Contributing

## Commands

```bash
npm install
npm run build          # bundle into dist/
npm run watch          # rebuild on change; press F5 for an Extension Development Host
npm test               # unit tests
npm run typecheck
npm run test:host      # run inside a real VS Code; set VSCODE_EXECUTABLE to use your install
npm run package        # build the .vsix
```

## Layout

Code is grouped by feature, one file per part of the UI or the host.

- `src/core` reads and folds Claude Code's on-disk data. It has no VS Code dependency, so it is unit-tested directly.
  - `reader.ts` finds runs and caches them. `assemble.ts` builds a run's view, and `outcome.ts` decides how runs and agents ended.
  - `subagents.ts` groups the agents a session starts outside a workflow and describes each group like a run. `sessionScan.ts` finds what the session's own transcript says about them.
  - `transcript.ts` follows an agent's transcript, `live.ts` reads what a working agent is doing now, `quota.ts` handles plan limits, and `cost.ts` prices a run's tokens at API list rates.
- `src/worker.ts` runs the core on a worker thread so large transcripts never stall VS Code.
- `src/extension.ts` wires the host features in `src/host` together: the sidebar, the run panel, the status bar, notifications and plan limits.
- `src/webview` holds the Preact UIs:
  - `sidebar/` is the Runs sidebar: the live card, plan limits, the overview and the run list.
  - `run/` is the run panel: the run bar, the timeline and its lanes, the summary, and the inspector, which renders each call in `run/calls/`.
  - `ui/` is shared by both: formatting, icons, syntax highlighting and fonts.
- `src/shared/types.ts` holds the messages and views the host and the webviews exchange.

`.local/` is ignored by git and holds local scripts.

## Packaging

VS Code's extension page only shows README images served over `https`. The README links its images by relative path, and `vsce` rewrites them to GitHub URLs from `package.json`'s `repository` while packaging. A new image therefore only shows on the extension page once it has been pushed to `main`.

## Releasing

Bump `version` in `package.json`, commit, then push a matching tag:

```bash
git tag vX.Y.Z && git push origin vX.Y.Z
```

The `Publish` workflow checks the tag matches `package.json`, runs the type check and tests, and publishes to the Marketplace. It uses Marketplace Trusted Publishing, so the repository stores no access token.

