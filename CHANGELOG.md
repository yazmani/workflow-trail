# Changelog

## Unreleased

- Subagents your sessions start outside a workflow now show up too, grouped by the message that started them.
  Working ones get a live card, finished ones have their own section in the sidebar, and each opens on the same
  timeline and inspector as a workflow. The status bar, notifications and overview still follow workflows only.
- A working agent shows what it last wrote about its work, with its current call under it, and names get a full line
  in the sidebar.
- Commands an agent did not describe read better: waiting loops, files written or edited and commits are named as such,
  launchers and redirects are dropped, and a long chain shows its main steps.
- Fixed: in a narrow panel, the timeline covered the start of each agent's tool count.
- The overview takes one line when no workflow ran in the chosen period.
- Fixed: a finished run's panel stayed on "Opening run…" after switching to another tab and back.
- Fixed: selecting an agent could hold its newest calls back from the timeline until something else in the run changed.
- Fixed: an agent's name, or a run's, that was written after the panel opened could stay missing.
- Fixed: copying a live run's report during a refresh could leave the panel a step behind.
- Fixed: an agent selected as it finished could keep showing no result.
- Fixed: while agents sat in long calls, their time was counted as idle in the run summary.

## 0.6.5

- Fixed: copying a live run's report while its panel refreshed could count new journal entries twice,
  showing an agent as retried by itself and hiding its lane, and could list a call twice in the inspector.
- Fixed: closing the inspector and selecting the same agent again left it stuck on "Loading this agent's steps…".

## 0.6.4

- A rough dollar estimate of what a run's tokens would cost at Anthropic API list prices, on the run bar,
  the summary, each agent and the copied report. Claude Code bills through your subscription; this is a yardstick.
  An agent whose model is not priced is left out of the sum, and the estimate is then marked "+" and called a floor.
  Notices Claude Code writes for itself — a slept machine, an API error — are not counted as usage.
- When the run list can't be read — a missing Claude folder, or a failed read — the sidebar says why
  instead of showing nothing, and keeps trying.
- Tool-call blocks on the timeline are keyboard-navigable: Tab reaches each lane, arrow keys walk its
  calls, Enter opens one.
- Live refreshes do far less work when nothing has moved: the run journal is read only as it grows,
  an unchanged run view is never rebuilt or re-sent, and a selected agent's trace is only sent when it changes.
- The timeline scans only the calls that can appear on screen, so long runs stay smooth while a run is live.
- The minimap redraws only when the picture changes: a new revision of the run, or a time scale that moved.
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
