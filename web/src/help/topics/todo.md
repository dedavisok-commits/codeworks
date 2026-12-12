---
id: todo
title: To-do & plan window
kind: window
covers:
  - web/src/win/parts/TodoPlan.tsx
  - web/src/win/parts/todo.ts
  - web/src/win/views/todo.tsx
  - server/src/services/todo.ts
  - server/src/services/progress.ts
  - server/src/routes/todo.ts
  - server/src/lib/estimate.ts
  - server/src/lib/trackRecord.ts
  - server/src/lib/checklist.ts
  - server/src/lib/activity.ts
  - mods/codeworks-bridge/hooks/lib.ts
  - mods/codeworks-bridge/hooks/parts/core.tsx
slots: todo.section
keywords: to-do, todo, plan, PLAN.md, checklist, steps, step details, progress, eta, estimate, time left, when how who, current task, whole plan, meter, helpers, no stop signal, workflow, tokens, status line, step of, track record, how estimates hold, reminders
screenshots: v2-todo-details.png, v2-todo-step-meter.png, v2-todo-step-open.png, v2-todo-step-plan.png
stamp: 1e7e05e6ba41
---
# To-do & plan window

Shows what Claude is doing for the current task, step by step, and how far the project's whole plan has come. Click any step to see When it runs, How it is done, Who does it and how long it takes (ETA). Every estimate says how it was worked out, and counts only the time Claude actually works.

## How to open it

- In the standard layout it is the front tab of the Plan group, at the top of the third column (and in the Classic 4 × 2 layout, the third column, bottom).
- Or, on the **Sessions** tab, click **Add window** › **To-do & plan**, or switch any window to it from the name in its header.
- Its two meters, **Current task** and **Whole plan**, also run along the top of the Conversation window, one line each (hover a line to read all of it).
- The step being worked on and the **Current task** meter's time left also show in the session's [status line](help:glossary#status-line), on its worksheet tab's tooltip, on Home, behind the top bar's **… needs you** button and in Status & helpers: "Step 3 of 7 · about 25 min left (by Claude's estimates)" (or "(at the recent pace)", "(by Claude's estimates and the recent pace)", "under 1 min left", "no estimate yet", "All 7 steps done"). It is asked again every 10 seconds while one of those shows and CodeWorks is showing (not while it is minimised or behind another browser tab; it asks at once when it shows again).

## Walkthrough

1. Give Claude a task with more than one step. Before it starts, Claude writes its [step checklist](help:glossary#step-checklist): a short list in a [Markdown](help:glossary#markdown) file, `.codeworks/task-<first 8 characters of the session id>.md` in the folder the session started in (a [folder session](help:glossary#folder-session) keeps it as `task.md` in its own CodeWorks folder instead), with a When, How, Who and ETA line under each step. Every session CodeWorks starts is told to do this. The steps appear in the window within a few seconds.
2. Read the **Current task** meter: "1 of 3 · 33%", the blue bar, "About 15 min of work left", and under it how that was worked out, for example "By Claude's estimates for the 2 steps left". The line under that says where the list comes from: "From the step checklist task-dd4d1be0.md, changed just now".

   ![2: the Current task meter (its count, the blue bar, the time left and how that was worked out) and the line that says which checklist file it comes from; 4: the steps under it, each with an icon, its number, its text and a note on the right. In a real window the track-record line of step 3 sits between the source line and the steps; it is left out of this picture, because it is made from real sessions)](shot:v2-todo-step-meter.png)

3. Under it, read Claude's track record: one line such as "Claude's last 20 timed steps took 1.6 times their estimates; 7 of 20 finished within their estimate". Click it to see the timed steps, each with its estimate beside the time it really took, and the times CodeWorks had to remind Claude about its checklist in this session. Once there are enough timed steps, a second figure sits under Claude's own estimate, for example "At Claude's track record: about 1 h 4 min (its estimates × 1.6)". It never replaces Claude's figure.
4. Look down the steps. Each one has an icon, its number, its text and a short note on the right, for example "done 01:39 PM", "running 12 min (estimated 10)" or "next · in about 10 min · takes 5 min".
5. Click a step (or press Enter or Space on it) to open its details; click it again to close them. You can open several at once.

   ![5: a step clicked open: when it runs, how, who does it and its ETA. (In a real window, the ETA line can also say how long the step takes at Claude's track record, from step 3; that part is cut from this picture because it is made from real sessions)](shot:v2-todo-step-open.png)

6. Below the steps, the **Whole plan** meter shows the project's PLAN.md: how many items are done, the time left, each section's count, and the items still open.

   ![6: the Whole plan meter, each section's count and the items still open (an item marked for you says waits on you); 7: Tokens used on the project](shot:v2-todo-step-plan.png)

7. At the bottom, "Tokens used on" and the project's name (for example "Tokens used on myapp") totals what the project's sessions have used.

![The To-do & plan window: the Current task meter, step 2 opened to show When, How, Who and ETA, and the steps after it still to come](shot:v2-todo-details.png)

## What each part does

### Current task

- "N of M · P%" and the blue bar.
- The time left: "About 25 min of work left", "Under 1 min of work left", "Done", or "No estimate yet" when there is nothing to go on.
- How it was worked out, for example:
  - "By Claude's estimates for the 2 steps left";
  - "3 steps left × about 12 min each, the pace of the last 5 steps";
  - "Claude's estimates for 1 of the 3 steps left; the other 2 at the pace of the last 4 steps (about 9 min each)";
  - "The 2 steps left have no ETA line, and no step has been timed yet";
  - with "; step 3 is past its estimate (40 min of work, estimated 10 min), so this may run longer" or "; 1 more waits on you (not counted)" added when they apply.
- "no checklist yet" and "Appears when Claude lists its steps" before there is a list.
- "At Claude's track record: about 16 min (its estimates × 1.6)", in grey under the meter: the same work left, worked out from how long Claude's steps have really taken against its estimates (hover it to read how). Claude's own figure above stays as it is. It shows once there are at least 5 timed steps in the record and every step left (that isn't waiting on you) has an ETA line.
- Claude's track record, one line: "Claude's last 20 timed steps took 1.6 times their estimates; 7 of 20 finished within their estimate", with "· CodeWorks reminded Claude about its checklist 2 times in this session" added when it did. Before any step has been timed: "No track record yet: it starts when Claude ticks a step that has an ETA line". Click it ("show all"; "hide" closes it) for the full list:
  - **Timed steps**, newest first (up to 50): each step's text (in red when it took longer than its estimate), then "Estimated 10 min, took 16 min (1.6 times)", the day and time it was ticked, and its project. Steps ticked together say "with 2 more steps ticked together". The ones below "Older (not counted)" are kept, but are older than the 20 the record counts.
  - **Reminders CodeWorks gave Claude about its checklist in this session**, newest first (up to 50), for example "Oct 15, 02:05 PM · During a turn: The checklist hadn't changed for 12 min of work (1 of 3 steps ticked)" or "At the end of a turn (sent back to update it): The turn changed files but didn't update the checklist". These reminders go to Claude only, so this is the one place you see them. "None." when there were none.
- Where the list comes from: "From the step checklist task-dd4d1be0.md, changed 2 min ago" (its file name and when it last changed), or "From Claude's own to-do list" (the to-do list built into Claude Code, used when it changed more recently than the checklist file; it has no detail lines).
- An amber "The list hasn't changed for N min of work" (only while Claude is working): Claude has worked 10 minutes or more without touching its list.

### The steps

- Icons: ✅ done (its text struck through), ▶️ running (Claude is working on it now), ⏳ on hold (Claude is waiting for your answer), ⏸️ paused (the current step, but Claude isn't working right now), ⬜ later.
- The note on the right:
  - done: "done 01:39 PM";
  - running: "running 12 min (estimated 10)", or "running 12 min" when the step has no estimate; in bold red once it is past its estimate (see Tips);
  - on hold: "on hold, needs you · 3 min so far";
  - paused: "paused · 4 min so far", or "up next" before any work on it;
  - later: any of "next" (the step after the current one), "waits on you", "in about 25 min" (when it should start, in minutes of Claude's work) and "takes 10 min".
- The details of a step (click it):
  - **When**: "Done at 01:39 PM" (plus "(ticked together with step 3)" when several were ticked at once), "Running now, since 01:39 PM", "On hold: Claude is waiting for your answer (see the Conversation window)", "Up next, when Claude works again (it isn't working right now)", "Next, after step 4", "After step 2" or "First".
  - **How**: what Claude is building or doing, in its own words from its How line; otherwise "Claude didn't say how (no How line for this step)."
  - **Who**: who really worked on the step, as CodeWorks saw it happen: "Claude itself (no helper ran during this step)", or "Claude, with a helper:" followed by each helper ([subagent](help:glossary#subagent)) with its model, type, job and time, for example "An Opus helper (general-purpose): "build the route", took 12 min". A helper whose own "stopped" signal never came is closed out at the end of the first turn whose list of background work no longer names it (while that list shows a [workflow](help:glossary#workflow) still running, every helper counts as still running, since it may be the workflow's), and says so: "…, ended by 02:40 PM at the latest (no stop signal seen)" (that turn's end; it may have finished earlier). One that shows it was still working after all (a tool call of its own, as a helper started by a background helper does: the list never names those) loses the mark and shows as running again; one whose stopped signal turns up late loses the mark and shows how long it took. "Not started yet" for a step still to come.
  - **ETA**: for example "Took 12 min of work (estimated 10 min), 01:39 PM to 01:51 PM", "Estimated 10 min (Claude's estimate) · 4 min of work so far since 01:39 PM", or "Starts in about 25 min of work (by Claude's estimates), then takes about 10 min (Claude's estimate)". It turns red when the step runs past its estimate. Once the track record has enough steps, a step still to do also shows the record's figure beside Claude's: "Estimated 10 min (Claude's estimate) · at Claude's track record: about 16 min", or "…then takes about 10 min (Claude's estimate; at its track record: about 16 min)".
  - Claude's own plan lines show in grey as "Claude's plan: …", next to what CodeWorks saw.
- The hint under the list: "Click a step to see when, how, who and how long. Times count Claude's working time only: not time waiting for you, and not nights."

### Whole plan

- The green meter for the project's PLAN.md (or docs/PLAN.md, when there is no PLAN.md): done of total, the time left, and how it was worked out (from the ETA lines on the items, else from the pace of the last 8 items finished).
- Sections: each heading in the plan with its count, like "Phase 2 · 3/5".
- Open items: up to 30, each with "waits on you" or "about 2 h" when its lines say so. An item that has detail lines under it can be clicked to read them. "…and N more open items in PLAN.md" for the rest.
- "no checklist yet" and "Add PLAN.md to the project" when the project has no plan file, or one without any `- [ ]` items.

### Tokens used

- "Tokens used on" and the project's name, counted in [tokens](help:glossary#token) (the units Claude's usage is measured in): Total, all sessions; Last 24 hours; This session (including its helper agents); Output (Claude writing); New input; Re-read from cache (Claude re-reading its own context each turn, which counts far less against your limits than new tokens). Under them, for example: "214 sessions since Oct 9 · updates every minute".
- A [folder session](help:glossary#folder-session) has no totals: "Token totals are kept per project, and this session's folder isn't in one."


## Tips and limits

### How the estimates are worked out

- Only Claude's working time counts: while a turn is running, or one of its helpers is, or a [workflow](help:glossary#workflow) Claude started is still running after its turn ended (until a later turn's end no longer lists it). Time waiting for your answer (a question, a permission or an MCP connector's form), time between turns and nights don't count. A turn that goes quiet counts only up to 30 minutes after its last sign of life, and so does a running workflow or helper that sends nothing.
- A step starts when the step before it is ticked (the first step: when the list appeared), and ends when it is ticked itself.
- A step counts as past its estimate once its work time is more than 5 minutes over it, or half the estimate over it when that is more (a 10-minute step at 16 minutes, a 60-minute step at 91). Its note and ETA line then turn red.
- ETA lines are read as minutes: "10 min", "1 h 30 min", "1h30", "1.5 h" and "90" all work. A range counts its top end ("10-15 min" is 15), a day counts as 8 working hours, and anything after a "(", ";" or "," is ignored. A line with no number in it ("soon") is no estimate, and the window says so.
- A step without an ETA line is estimated from the pace of the last 5 timed steps. If neither exists, the meter says "No estimate yet" rather than make up a number.
- Steps and plan items whose Who line names you and not Claude (like "Who: your name") wait on you: they are left out of the time and named separately.
- Steps already ticked when CodeWorks first saw the list are not timed, and plan items added to PLAN.md already ticked never count as finished work.

### How the track record is worked out

- A step joins the record when Claude ticks it, if it has an ETA line and CodeWorks saw it start (so it has a time of its own). It keeps Claude's estimate beside the working time the step really took, counted the same way as the step's own time above.
- Left out: steps without an ETA line, steps that wait on you (that is your time, not Claude's), steps already ticked when CodeWorks first saw the list, steps from Claude's own to-do list (it has no ETA lines), and CodeWorks' own automatic test sessions. Steps ticked together count as one, with their estimates added up. A step unticked again leaves the record until it is ticked again.
- The record outlives the checklist: each new task's list replaces the file, but the timed steps stay. It is one record for all sessions and projects (each step says which project it came from), and it keeps the last 200 timed steps and the last 200 reminders.
- The line counts the latest 20 timed steps (fewer while there are fewer): all their work time divided by all their estimates, to one decimal ("1.6 times"), and how many took no longer than their estimate.
- The second figure multiplies Claude's estimate for each step left by that number, and takes off the work the running step has had so far. It needs at least 5 timed steps in the record, and is left out while any step left has no ETA line (Claude's own figure then uses the recent pace for those steps, which the record says nothing about).
- Time a [workflow](help:glossary#workflow)'s helpers spend working in the background while Claude itself waits counts as working time (see How the estimates are worked out), in the record too.
- The reminders listed are the ones Claude had to be given: during a turn (the list hadn't changed for 10 minutes of work, it wasn't written, or a step ran well past its estimate) and at the end of a turn that changed files without touching the list. The short line that goes with every message you send isn't counted.

### Keeping the list current

- The list is Claude's job. Its instructions from CodeWorks make the checklist required, and CodeWorks reminds it: with every message you send, mid-turn when the list hasn't changed for 10 minutes of work or a step runs well past its estimate, and once at the end of a turn that changed files without touching the list. The mid-turn reminders and the end-of-turn ones are listed under the track record line (click it). A turn the [Hard fuel stop](help:fuel-stop) has ended because a usage ceiling was reached is not sent back for the list.
- A session started outside CodeWorks doesn't get those instructions until you bring it in (Home › **Bring into CodeWorks**). Until then it has no step checklist of its own: the window shows Claude's own to-do list if Claude keeps one, or the project's shared `.codeworks/task.md` if that file changed since the session started.
- A checklist file older than the session (left by an earlier session in the same folder) is ignored, a file over 256 KB is skipped, and only the first 60 steps are shown.
- You can write PLAN.md items yourself: `- [ ] item` lines under `##` headings, optionally with indented `When:`, `How:`, `Who:` and `ETA:` lines under an item. `Who: your name` marks one that waits on you, and an item becomes done when its box is ticked (`- [x] item`).
- The window asks CodeWorks for fresh numbers every 5 seconds.
- While the checklist has an unticked step (one that waits on you too), the session's [Up next](help:upnext) jobs wait: they go only once every step is ticked.
- Back after 15 minutes or more away, the Conversation window's [catch-up card](help:catch-up) lists the steps ticked meanwhile and the helpers that ran, with the same times this window shows.


## Related

- [Conversation window](help:conversation)
- [Ask AI window](help:askclaude)
- [Up next window](help:upnext)
- [Status & helpers window](help:status)
- [Activity window](help:activity)
- [Handoff to a fresh session](help:handoff)
- [Catching up after time away](help:catch-up)
