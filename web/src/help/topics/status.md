---
id: status
title: Status & helpers window
kind: window
covers:
  - web/src/win/views/status.tsx
  - server/src/lib/state.ts
  - server/src/lib/helperRules.ts
  - web/src/win/theme.ts
  - server/src/lib/normalize.ts
  - web/src/win/parts/HeardLine.tsx
  - server/src/services/hearing.ts
  - web/src/win/parts/statusLine.ts
  - web/src/win/parts/ContextGauge.tsx
slots: status.section
keywords: status, state, working, idle, needs you, finished, error, doing, what is claude doing, model, mode, permission mode, folder, context, tokens, how full, helpers, subagents, agents, running, task, helper task, stuck helper, no stop signal, workflow, last error, heard, hooks heard, bridge, silent, refused, wrong key, status line, how long, waiting for your answer, step of, time left
screenshots: v2-status.png, v2-status-step-parts.png, v2-status-step-helpers.png
stamp: 9b6b05330660
---
# Status & helpers window

The session at a glance: whether Claude is working, waiting for you or idle, what it is doing this moment, which model and permission mode it runs with, how full its [context window](help:glossary#context-window) is (the working memory that holds this conversation), and which helpers it has running right now.

![The Status & helpers window: Idle, Waiting for your next prompt, the model (haiku), Ask me first and how full the context is](shot:v2-status.png)

## How to open it

- The standard layout has one as the second tab of the Watch group, under the Terminal in the second column. Sessions ribbon › **Layout** › **Reset to standard layout** puts that layout back.
- To add one: Sessions ribbon › **Add window** › **Status & helpers**. It appears floating in the middle; drag it by its indigo header onto another window's edge to dock it.
- To turn a window you already have into this one: click the window's name at its top left (the name with ⌄) and pick **Status & helpers**.

## Walkthrough

1. **Is Claude busy?** Look at **State**: a coloured badge and how long it has been that way, like "Working for 3m".

   ![1: State, the badge and how long it has been that way; 2: Doing, the status line; 3: Model and Mode; 4: Context, and its colour bar under the list; 6: Heard](shot:v2-status-step-parts.png)

2. **Doing what, and for how long?** **Doing** is the session's [status line](help:glossary#status-line), the same words as on its tab, on Home and in the top bar: the step Claude is on and how long it has run ("Running: npm test · 6 min"), "Working 12 min" between steps, how long it has waited for you and for what ("Waiting for your OK 3 min: Running: npm install", "Waiting for your answer 2 h 10 min: Which layout?"), or when it finished ("Finished 2:10 PM"). With a step checklist, its step and the work left follow: "Step 3 of 7 · about 25 min left (by Claude's estimates)".
3. **Check the set-up** before a big job: **Model** (which Claude model) and **Mode** (how much it may do without asking you).
4. **Watch how full it is.** **Context** reads the same as the Context meter at the top of the Conversation window: how many tokens the conversation holds against the point where Claude compacts it by itself ([auto-compact](help:glossary#auto-compact)), that share, and in the meter's colours the bar under it (green, then yellow from 70%, red from 90%).
5. **See the helpers.** Under **Helpers running (<n>)** each helper Claude has started is listed with its type, how long it has run, the task Claude gave it, and the step it is on. "None right now." when there are none.

   ![5: the Helpers running list, one row per helper with its type, how long it has run, its Task and the step it is on; 7: Last error, in red, with the newest failure message](shot:v2-status-step-helpers.png)

6. **Is CodeWorks hearing it?** **Heard** says when CodeWorks last heard this session's hooks and its bridge, such as "hooks heard 4 s ago · bridge 12 s ago". A red line under it means one of them has stopped getting through.
7. **Spot problems.** If something failed, **Last error** (in red) shows the newest failure message.

## What each part does

The window only shows things; it has no buttons. It updates by itself as Claude works.

- **State**: the badge, then "for <time>":
  - **Working** (green): Claude is in the middle of a turn, or a helper is running.
  - **Needs you** (yellow): a permission prompt or a question is waiting for your answer.
  - **Idle** (grey): Claude finished its turn and waits for your next message.
  - **Finished** (blue): the session has ended.
  - **Error** (red): Claude stopped with an error, or Claude Code itself quit unexpectedly (Doing then says "Claude exited unexpectedly" with the last lines it showed).
- **Doing**: the [status line](help:glossary#status-line), in one line:
  - **Working**, on a step: the step and how long it has run, as in "Running: npm test · 6 min" or "Editing web/src/App.tsx · 40 s". The time counts from when Claude started that step (CodeWorks hears it start and finish). Between steps: "Working 12 min" (since it last started working) and how many helpers are running, if any.
  - **Needs you**: "Waiting for your OK <time>: <what it wants to do>" for a permission prompt, "Waiting for your answer <time>: <the question>" for a question. A question Claude asks you (with clickable answers) is always a question, though Claude Code asks permission for it too: "Claude is asking you a question" when its text isn't known. A question from an MCP connector (a form to fill in, or a sign-in link to open) is a question too, with the connector's name: "Waiting for your answer 40 s: asker asks: Which colour?" (Claude Code 2.1.76 or later tells CodeWorks the moment it is asked; it goes back to what it was doing when the question is answered or dropped: working while a tool call runs, otherwise idle). The time counts from when it started waiting.
  - **Idle**: "Finished <time>" (when its last turn ended), or "Idle since <time>" before its first turn.
  - **Error**: "Error at <time>: <what went wrong>". **Finished** (ended): "Ended <time>".
  - Then, when the session has a step checklist (or Claude's own to-do list): "Step 3 of 7 · about 25 min left (by Claude's estimates)", or "(at the recent pace)" when the number comes from how long recent steps took, "(by Claude's estimates and the recent pace)" when it is some of each, "under 1 min left" near the end, "no estimate yet" when there is none, and "All 7 steps done" once every step is ticked. These are the To-do & plan window's own numbers, asked again every 10 seconds while CodeWorks is showing (not while it is minimised or behind another browser tab; it asks at once when it shows again).
- **Model**: the model's name without "claude-" at the front, for example "opus-5-5". "—" until CodeWorks has heard it.
- **Mode**: the [permission mode](help:glossary#permission-mode), in the words of the Conversation window's Mode menu: **Ask me first**, **Accept edits**, **Plan only**, **Auto** or **Bypass**.
- **Folder**: the folder Claude is working in. It follows Claude when it moves to another folder.
- **Context**: the same reading as the Context meter: "<n> of <n> before auto-compact · <n>% · plenty of room" (or "getting full", "close to auto-compacting"). [Tokens](help:glossary#tokens) are the pieces Claude reads text in, a little less than a word each. The percentage is of the point where Claude Code auto-compacts, not of the whole window, so a 200k-token model at 160k reads 96% and red here, just as on the meter. "not measured yet (shows after Claude replies)" before the first reply, "Compacted 2 min ago: measuring after Claude's next reply" right after a compaction, and "<n> tokens (window size unknown)" while the size of its context window isn't known yet (then there is no percentage or bar). The bar under it shows once there is a percentage: green below 70%, yellow from 70%, red from 90%.
- **Heard**: when CodeWorks last heard this session's [hooks](help:glossary#hook) (the reports Claude Code sends at each prompt and tool call) and its [bridge mod](help:glossary#bridge-mod) (the add-on that sends the step checklist, Ask AI and usage, and checks in every 15 seconds even while the session is idle): "hooks heard 4 s ago · bridge 12 s ago", or "not heard yet" for either. It asks CodeWorks again every 5 seconds. A red line under it flags a session where one of the two has gone silent while the other keeps coming (only calls that were let in count; refused calls show in the title bar for CodeWorks as a whole, never for one session):
  - "No hooks for 4 min while the bridge keeps calling.": the bridge says Claude is working (a tool call, a prompt, a turn ending), yet no hook has come for 3 minutes or more.
  - "The bridge has been quiet for 3 min while hooks keep coming. If the title bar says calls are refused for a wrong key, restart this session…": hooks arrive, but the bridge heard earlier in this session has gone silent. When CodeWorks' key changed, that is a session whose bridge still has the key it started with: restart it (after Reinstall in Settings › Claude Code hooks, if Settings says the key there is wrong too). See [Can CodeWorks hear Claude?](help:hearing).
- **Helpers running (<n>)**: each helper ([subagent](help:glossary#subagent)): a separate Claude that Claude starts to do one piece of work, such as searching the code, while it carries on. Each shows a badge with its type (for example Explore, Plan or general-purpose) and how long it has run, then:
  - **Task**: the job Claude gave it, in Claude's own short words from the request that started it, for example "Task: Count lines in PLAN.md". "Task: not seen (CodeWorks didn't see the request that started it)" for a helper whose request CodeWorks missed, such as one a workflow started or one already running when CodeWorks restarted; if Claude Code names its task at the end of the turn, it shows from then on.
  - its latest step ("Starting" until it does its first one, then lines like "Reading server/src/app.ts").
- **Last error** (red, only when there is one): the newest failure, either a tool that failed ("Bash failed: …") or Claude stopping with an error ("Stopped with an error: …").

## Tips and limits

- Everything here comes from the reports Claude Code sends as it works ([hooks](help:glossary#hook)), so it is as fresh as the last report.
- **Heard** starts afresh when CodeWorks restarts: until the next report from a session, it says "not heard yet". A session started outside CodeWorks has no bridge, so its bridge stays "not heard yet" and is never flagged.
- The times in **State** ("for 3m") and a helper's run time are worked out whenever news arrives from any session, not on a clock, so while nothing is happening they stand still: an "Idle for 0s" can stay up for a while. The times in **Doing** move on by themselves every 15 seconds.
- **One context number.** **Context** here and the Context meter at the top of the Conversation window show the same reading. Click that meter for the fuel gauge, its history and Compact now.
- **Last error stays** until a newer error replaces it, even after Claude has dealt with the problem. An old one may be harmless (a command that failed once and was then fixed).
- Only helpers (subagents) are listed. Commands Claude left running in the background are not.
- **Helpers that stopped without saying so.** A helper normally sends a "stopped" signal when it finishes, and leaves the list then. That signal sometimes never comes. So at the end of every turn, CodeWorks checks the list of background work Claude Code gives then: a helper that list no longer names has stopped, and leaves **Helpers running** (the To-do & plan window marks it "no stop signal seen"). A [workflow](help:glossary#workflow)'s helpers aren't named one by one in that list, so while a workflow is still running, every helper stays listed; they are checked again at the first turn end after it finishes. A helper started by another helper running in the background is never named in that list either, so it can leave the list at a turn's end while it still works: the moment it does something (its next tool call), it comes back under **Helpers running** with its task, counted from when it first started. The helper count on the session card and **Restart with Bypass** (greyed out while a helper runs) follow the same list.
- To see each step a helper took, pick it in the Activity window's **All agents** filter. To see which helpers worked on which step of a task, click the step in the To-do & plan window (its **Who** line).
- Answer a **Needs you** in the Conversation window (its question card or permission buttons), with **Allow** or **Deny** in the Sessions ribbon, or in the Terminal window.

## Related

- [Conversation window](help:conversation)
- [Activity window](help:activity)
- [To-do & plan window](help:todo)
- [Permission prompts, Mode, Effort and Bypass](help:permissions)
- [Ask AI window](help:askclaude)
- [When CodeWorks can't hear Claude](help:hearing)
- [Windows in a worksheet](help:windows)
