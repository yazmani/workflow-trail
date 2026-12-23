<p align="center">
  <img src="media/readme/banner.png" alt="Workflow Trail for Claude Code" width="100%">
</p>

<p align="center">
  <b>See what your Claude Code workflows are doing: every agent, every tool call, and how each one ended.</b><br>
  Follow a run while it works, or replay it afterwards, without reading raw JSON.
</p>

<p align="center">
  <img src="media/readme/badges.png" alt="VS Code 1.90+ · Made for Claude Code · Read-only · MIT license" width="540">
</p>

<p align="center">
  <img src="media/readme/hero.png" alt="Workflow Trail: the runs sidebar beside a finished run, with one lane per agent and a file edit shown as a diff" width="100%">
</p>

## Follow runs live

<p align="center">
  <img src="media/readme/live.png" alt="A running workflow in the dark theme, and the overview with runs worth a look in the light theme" width="72%">
</p>

- **Every running workflow gets a live card.** It shows its phases, which agents are working or thinking, what each one is doing right now, and calls that have run long enough to look stuck.
- **Worth a look** collects runs that failed, stopped early or hit a usage limit, and says when a cut-off run can resume.
- **The overview** covers the last day, week or month: runs, agent time, tool calls and tokens, by project.
- **Subagents count too.** Agents a session starts outside a workflow are grouped by the message that started them, and open on the same timeline.
- **The status bar** shows the running workflow's progress, and you get a notification when it ends.

## Replay every call

<p align="center">
  <img src="media/readme/replay.png" alt="A finished run with a failed test command open in the inspector" width="100%">
</p>

- **Each agent is a lane on one timeline.** Each tool call is a block as wide as it took, coloured by kind, so slow and failed calls stand out.
- **Click any call to inspect it.** Commands show their output, edits show as diffs, and files and search results are syntax-highlighted. File paths open in the editor.
- **See roughly what it cost.** A dollar estimate of each run's tokens at API list prices — a yardstick, since Claude Code bills through your subscription.
- **Copy a Markdown report** of a run for a pull request or a chat.

## Keep an eye on plan limits

Turn on **plan limits** to see how much of your 5-hour and weekly limits you have used and when each resets. A running workflow shows how much it has used so far, and Workflow Trail warns you before it is likely to hit a limit. This is off until you turn it on.

## Getting started

1. Install the extension.
2. Open **Workflow Trail** from the Activity Bar.
3. Start a workflow in Claude Code. It appears in the sidebar within a few seconds.

| Setting | Default | What it does |
| --- | --- | --- |
| `workflowTrail.claudeDir` | `CLAUDE_CONFIG_DIR`, or `~/.claude` | Where Claude Code keeps its data. |
| `workflowTrail.notify` | `all` | Get a notification when any watched run ends (`all`), only when one goes wrong (`failures`), or never (`off`). |
| `workflowTrail.planLimits` | `ask` | Show plan limits (`on`), offer to turn them on (`ask`), or never read them (`off`). |

## Privacy

- **Read-only.** Workflow Trail never writes to your Claude folder and never runs workflow scripts.
- **No network access by default.** With plan limits on, it uses the sign-in Claude Code already has to ask `api.anthropic.com` for your usage, as `/usage` does. The sign-in is read fresh each time and is never stored, logged or sent anywhere else.
- **Lightweight.** Files are read on a background thread, and only new lines are read, so even large transcripts don't slow VS Code down.

Claude Code's on-disk format is internal and can change between versions. When it does, Workflow Trail shows less detail rather than failing.

<sub>Unofficial community extension. Not affiliated with or endorsed by Anthropic.</sub>
