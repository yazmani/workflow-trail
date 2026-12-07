# Changelog

## Unreleased

- Live refreshes do far less work when nothing has moved: the run journal is read only as it grows,
  an unchanged run view is never rebuilt or re-sent, and a selected agent's trace is only sent when it changes.
- The timeline scans only the calls that can appear on screen, so long runs stay smooth while a run is live.
- The minimap redraws only when the run's shape changes.

## 0.6.4

- Windows paths in transcripts are shortened, resolved and opened correctly.
- The data folder defaults to `CLAUDE_CONFIG_DIR` when it is set.
- Clearer Marketplace description and tags.

## 0.6.3

- First Marketplace release.
- Live card for each running workflow: phases, progress and what every agent is doing.
- Run panel with one timeline lane per agent, and an inspector for every tool call: command output, diffs, file reads and search results.
- Worth a look: runs that failed, stopped early or hit a usage limit.
- Overview of runs, agent time, tool calls and tokens by project.
- Optional plan limits for the 5-hour and weekly windows.
- Status bar progress and a notification when a run ends.
- Markdown report of a run.
