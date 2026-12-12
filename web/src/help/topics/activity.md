---
id: activity
title: Activity window
kind: window
covers:
  - web/src/panels/Activity/
  - web/src/win/views/activity.tsx
  - web/src/store/app.ts
  - server/src/lib/normalize.ts
  - server/src/lib/db.ts
  - web/src/panels/Dashboard/dashboard.css
keywords: activity, feed, refused, session guard, blocked, log, events, steps, tool calls, what is claude doing, what did claude do, commands, bash, output, stdout, stderr, edits, diff, read, write, filter, search, pause, resume, helpers, subagents, agents, errors, failed, duration
screenshots: v2-screens-screen2.png, v2-activity.png, v2-activity-step-rows.png, v2-activity-step-open.png, v2-activity-step-edit.png, v2-activity-step-filters.png, v2-activity-step-pause.png
stamp: a83a2c00bf90
---
# Activity window

A live, step-by-step log of what this session does: each message you send, each tool Claude uses (reading a file, running a command, editing a file), helpers starting and finishing, and the results. Click any row to see exactly what happened: the command and what it printed, or the lines an edit removed and added.

![The Activity window, floating, filtered to its session](shot:v2-screens-screen2.png)

## How to open it

- The standard layout has one in the second column, as the front tab of the Watch group under the Terminal. Sessions ribbon › **Layout** › **Reset to standard layout** puts that layout back.
- To add one: Sessions ribbon › **Add window** › **Activity**. It appears floating in the middle; drag it by its teal header onto another window's edge to dock it.
- To turn a window you already have into this one: click the window's name at its top left (the name with ⌄) and pick **Activity**.
- The same log for every session at once, beside this server's health, is the Activity page: **Activity** in the top menu.

![Docked in a worksheet (drag its header onto another window's edge): launch, start, prompt, Finished responding, and the turn's context report](shot:v2-activity.png)

## Walkthrough

1. **Open it.** It starts showing only this session: the first dropdown has the session's name in it.
2. **Watch Claude work.** New rows appear at the bottom as they happen, and the list follows them. Each row shows an icon for the kind of step, the time (24-hour clock), the session's name, the helper's type when a helper did it, and a one-line summary such as "Reading web/src/App.tsx", "Running: Run the unit tests" or "Editing server/src/app.ts". When the step has finished, its run time shows at the right ("1959ms"), or "failed".

   ![2: a row is an icon for the kind of step, the time, the session's name, a one-line summary and, once the step has finished, its run time; a failed step is red and says failed at the right](shot:v2-activity-step-rows.png)

3. **Open a row.** Click it (▸ turns into ▾); click again to fold it. What you see depends on the step:
   - A command (Bash): **Command** (the exact command, with Claude's description of it under it), then **Output (stdout)**, what it printed, and **Errors (stderr)**, what it printed as errors. "No output." when it printed nothing.
   - An edit: **Change: <file>** with the lines taken out (red, marked -) and put in (green, marked +). An edit with several parts has **Change 1**, **Change 2**, and so on. Then **Output**: what the tool reported back.
   - A new or rewritten file (Write): **Content written to <file>**, the whole content, then **Output**.
   - Any other tool: **Input** (what Claude asked the tool for) and **Output** (what came back).
   - A failed step: **Error**, with the message.
   - A command the [session guard](help:session-guard) refused: **Refused by the session guard (it did not run)**, with the reason Claude was given.
   - Not a tool (a prompt, a note, a session starting): **Details**, everything CodeWorks received about it.
   - A line from the newer hook events (with Claude Code 2.1.49 or later, see [When CodeWorks can't hear Claude](help:hearing)): **MCP question** ("asker asks: Which colour?"), **Auto mode refused** (the command and the reason, in red; it joins the step it refused, which says "refused" and gives the reason under **Refused by auto mode (it did not run)**), **Rules loaded** (one row for all the CLAUDE.md and rules files a session loaded at start), **Settings changed** (which settings file changed under the session) and **Watched file** (CLAUDE.md or .mcp.json changed).

   ![3: a command row opened: Command (with Claude's description of it under it), then Output (stdout)](shot:v2-activity-step-open.png)

   ![3: an edit row opened: Change, with the lines taken out in red and put in in green, then Output](shot:v2-activity-step-edit.png)

4. **Narrow it down.** Pick a helper in **All agents** ("main (Claude)" is Claude itself), a tool or kind of event in **All tools** (Bash, Edit, Read, prompt, …), or type in **Search text…**. **Clear filters** removes every filter, the session one too, so you then see every session's steps.

   ![4: the filters: All agents, All tools (here narrowed to Bash), Search text… and Clear filters (which also removes the session filter)](shot:v2-activity-step-filters.png)

5. **Stop it moving while you read.** Click **⏸ Pause**: the list freezes. What arrives meanwhile is counted on the button ("▶ Resume (3 new)") and on a "3 new — jump to latest" button at the bottom. That count is of everything CodeWorks received, from every session and including what your filters hide, so it can be bigger than the number of new rows you get. Either button brings the list up to date and follows new rows again. Scrolling up also stops the list from jumping to the newest row; scroll back to the bottom and it follows again.

   ![5: after Pause the list is frozen; the button says Resume with how many new events came meanwhile, and a jump to latest button waits at the bottom](shot:v2-activity-step-pause.png)

## What each part does

**Toolbar**

- First dropdown: **All sessions**, or one session by its short name. Starts on this session.
- **All agents**: Claude itself ("main (Claude)") or one helper ([subagent](help:glossary#subagent)), listed by its type and id.
- **All tools**: one tool (Bash, Read, Edit, Write, Grep, Agent, …) or one kind of event (prompt, stop, notification, …).
- **Search text…**: keeps the rows whose one-line summary (or helper, project or tool name) contains what you type.
- **Clear filters**: shown while any filter is set; puts all four back to "everything".
- "<n> events", or "showing last 400 of <n>" when more rows match than the window shows.
- **⏸ Pause** / **▶ Resume (<n> new)**: freezes and unfreezes the list.

**Rows**

- Icon. Its colour: green for prompts, finished turns and commits; yellow for edits, written files, notices and permission requests; red for anything that failed; blue for commands, helpers, web lookups, connectors and notes; grey for reading, searching, tasks, sessions and compacting. The icons:
  - ❯ a prompt you sent · ✓ Claude finished its turn ("Finished responding")
  - $ a command · ✎ an edit · ✚ a file written · a page icon: a file read · ⌕ a search (Grep, Glob)
  - ◈ Claude starting a helper · ▶ a helper started · ■ a helper finished
  - a globe: a web page fetched or a web search · ⚙ a connector's tool (MCP) · ☑ the to-do list or tasks changing
  - a bell: a notice, or a permission request · ✖ Claude stopping with an error, or Claude Code quitting unexpectedly or failing to restart (a tool step that failed keeps its tool's icon, in red)
  - ⇲ the context being compacted · ◉ the session launched, started or ended · ⎇ a commit · ✍ a note · • another tool · · another event
- Time, session name, the helper's type (only on a helper's rows), the summary (red when it failed), the run time in milliseconds or "failed" (once the step has finished), or "refused" when the session guard stopped the command (that row's icon and summary turn red), and ▸ / ▾.
- ⛔ "Session guard refused: <command>": the session guard's refusal on a row of its own, when it couldn't be joined to the command's own row.
- Rows such as "Context 54k of 1000k (5%) · turn out 108" are the report sent after each of Claude's turns: how full the conversation is, and how much Claude wrote that turn. When that report doesn't come (a session CodeWorks didn't start), CodeWorks reads the numbers from Claude Code's own record of the conversation instead, and the row reads like "Context 54k tokens · out 1.2k".
- Rows starting "Up next" are the session's [Up next](help:upnext) jobs: "Up next: lined up j1: …" when you add one, "Up next: j3 moved here by the handoff (it didn't send in the old session): …" when a handoff brings one that didn't send, "Up next sent j1: …" when it goes, "Up next: j1 didn't send" (or "… may not have gone (CodeWorks restarted while typing it)") when it didn't go, and "Up next: 2 jobs paused because the session ended" (or "… was resumed") when the session's waiting jobs were paused for that. They have the · icon; the job itself then shows as a prompt you sent (❯).
- "Still running, or no result was reported." inside a row that has no result yet.
- **<n> new — jump to latest**: at the bottom while paused.
- "No activity yet", or "No events match these filters" with "Clear the filters to see everything."

## Tips and limits

- It shows what this browser window has received: the newest 3,000 events of all sessions together (after a reload, the newest 500 to begin with), and at most 400 rows at a time. A long session's oldest steps drop off the top. CodeWorks still keeps them for 30 days, but this window doesn't scroll back to them.
- **Search text…** looks only at the one-line summaries and names, not inside commands' output or file contents.
- Very long outputs are cut. When one record (a step's start, or its result) passes 64 KB, each long text in it is cut to its first 8,192 characters and ends with "…[truncated <n> chars]".
- Claude's written replies aren't here; they are in the Conversation window. This window is the steps between them.
- The filters and Pause are forgotten when you switch to another worksheet tab and back and, for a docked Activity window, when the docked windows are rearranged (a window docked, or a docked window moved or closed): it starts again on this session.
- **After /clear** Claude carries on in the same terminal under a new session, but an Activity window that was already open keeps showing the old one, so new steps don't appear in it. Pick the session again in the first dropdown (it is listed by its terminal name, like myapp-2), or switch to another worksheet tab and back.
- To see everything a helper did, pick it in **All agents**. To see all of a project's uncommitted changes at once, rather than edit by edit, use the Changes window.
- CodeWorks learns about each step from Claude Code's [hooks](help:glossary#hook): short reports Claude Code sends as it works. A step that Claude Code didn't report doesn't show.


## Related

- [Activity page](help:activity-page)
- [Status & helpers window](help:status)
- [Timeline & notes window](help:timeline)
- [Changes window](help:changes)
- [Conversation window](help:conversation)
- [Windows in a worksheet](help:windows)
