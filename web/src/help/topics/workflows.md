---
id: workflows
title: Workflows and goal
kind: feature
feature: workflows
covers:
  - server/src/features/workflows/
  - web/src/features/workflows/
keywords: workflow, workflows, goal, /goal, finish condition, background workflow, saved workflows, subagents, helpers, long running, what is claude doing, how long has it run, meta, status and helpers
stamp: 68b09c31775a
---
# Workflows and goal

Claude Code can run two things for a long time without you typing: a [workflow](help:glossary#workflow) (a script Claude writes that takes a team of helpers through a big job) and a [goal](help:glossary#goal) (a finish condition checked after every turn). This section of the [Status & helpers window](help:status) shows what Claude Code documents about them. It is a switch in [Settings](help:settings) › Features, in the **Sessions and cost** group, on to start with.

## How to open it

It sits at the bottom of the Status & helpers window, under the list of helpers, and shows up only when the session has something to show: a running workflow, a goal, or a saved workflow. To add the window: Sessions ribbon › **Add window** › **Status & helpers**.

## Walkthrough

1. Ask Claude to run a workflow, or type `/goal` followed by a condition in the session.
2. Open **Status & helpers**. Under **Workflows and goal**:
   - **Running workflows** lists each one with its name, its status and the description Claude Code gave it, and how long it has been listed ("listed for 12m"), or "listed at the last turn end" when only the latest turn end names it.
   - **Goal** shows "Goal last set 5m ago; it may already be met", with the condition. CodeWorks can't see the checker's verdict, so a goal that has been met still shows until a newer `/goal` or `/goal clear` is in the log.
   - **Saved workflows in this project** and **for this account** list the `.js` files in the project's `.claude/workflows` folder and the account's `workflows` folder, by the name and description on the first lines of each file.
3. A line under each says what is not shown.

## What each part does

- **Running workflows** are read from the list of background work that Claude Code attaches to every turn end. So the list is as of the **last turn end**: a workflow that starts or ends in the middle of a long turn shows up when that turn ends. A session that is working on a workflow with nothing else going on may therefore show an older list.
- **The goal** is read from the end of the session's log (the last 2 MB), where `/goal <condition>` is stored. `/goal clear` removes it; `/goal` alone only asks for the status and changes nothing. A goal set so long ago that it is not in the part read does not show.
- **Saved workflows** are read as text: only the name and description are taken from the file's first lines. CodeWorks never runs one.

## Tips and limits

- **Not shown:** the phases of a workflow, each helper's status and tokens, and the goal checker's turns, tokens and reasons. Claude Code keeps these in files whose layout it does not document, and a wrong number would be worse than none. The section says so beside the lists. Claude Code's own `/workflows` view in the terminal has them.
- **No Pause or Stop here.** Those are keys inside the terminal's view, and sending a key to the wrong screen could stop the wrong thing. Use the terminal for them.
- **A newer Claude Code.** The goal is read from a log line whose wording Anthropic does not promise. When the Claude Code on this server is newer than the one CodeWorks was tested with ([Compatibility check](help:claude-compat)), the goal card says it may be missing or wrong.
- **Only you.** The section is for your own browser: a call from a Claude session's programs is refused, even with a valid login.
- **Masked.** Names, descriptions and conditions have anything that looks like a key or password taken out, and are cut to a short length.
- Cost: reading costs nothing. CodeWorks makes no AI call of its own for this; the goal checker is Claude Code's.

## Related

- [Status & helpers window](help:status): where the section sits.
- [Tools & connectors](help:tools): counts the Workflow calls a session made.
- [Compatibility check](help:claude-compat): the tested-version warning.
