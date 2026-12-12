---
id: timeline
title: Timeline & notes window
kind: window
covers:
  - web/src/win/views/timeline.tsx
  - server/src/routes/events.ts
  - server/src/routes/mod.ts
  - mods/codeworks-bridge/hooks/parts/core.tsx
  - mods/codeworks-bridge/hooks/parts/kit.ts
  - server/src/services/projects.ts
  - server/src/lib/db.ts
  - web/src/store/app.ts
  - server/src/lib/normalize.ts
  - server/src/services/agents.ts
  - web/src/win/parts/actions.ts
slots: timeline.row
keywords: timeline, notes, note, pin, pin a note, cw-note, /cw-note, milestones, history, what happened, prompts, errors, events, session log, bookmark, marker
screenshots: v2-timeline-window.png, v2-timeline-step-rows.png, v2-timeline-step-pin.png, v2-timeline-step-pinned.png, v2-timeline-step-slash.png, v2-timeline-step-activity.png
stamp: ab20ba016f66
---
# Timeline & notes window

The session's milestones, newest first: your prompts, the session being launched, starting and ending, errors, permission requests, commands auto mode refused, settings files changing under the session, helpers starting, the conversation being compacted, Ask AI questions and answers, Waiting On You tasks and answers, artifacts it published, errors Claude marked fixed in the Error inbox, and notes. You can pin your own one-line notes to it, from the window or by typing /cw-note.

![The Timeline & notes window: the Pin a note box at the top, then the milestones, newest first: notes with pink dots, a failed step in red, prompts in blue](shot:v2-timeline-window.png)

## How to open it

- It isn't in the standard layout. Sessions ribbon › **Add window** › **Timeline & notes**: it appears floating in the middle; drag it by its grey header onto another window's edge to dock it.
- Or turn a window you already have into this one: click the window's name at its top left (the name with ⌄) and pick **Timeline & notes**.

## Walkthrough

1. **Open it.** The newest milestone is at the top. Each row has a coloured dot, how long ago it happened ("just now", "5 min ago", "2 hr ago", "yesterday", "3 days ago") and what happened. New milestones appear at the top as they happen.

   ![1: each row has a coloured dot, how long ago it happened and what happened; the newest is at the top (red here is a failed step, blue a prompt you sent)](shot:v2-timeline-step-rows.png)

2. **Pin a note.** Click the box that says "Pin a note to this session…", type, and press Enter or **Pin**. It appears at the top as "Note: …" with a pink dot. Use it to mark a moment: "deployed to test", "started the payment rework", "layout approved".

   ![2: the note typed in the box (click the box and type); press Enter or click Pin](shot:v2-timeline-step-pin.png)

   ![2: after Pin, the note is the top row, "Note: …", with a pink dot](shot:v2-timeline-step-pinned.png)

3. **Pin a note without leaving Claude's prompt.** Type the [slash command](help:glossary#slash-command) `/cw-note <your note>` in the Conversation window's message box, or in the Terminal, and send it. The CodeWorks [bridge mod](help:glossary#bridge-mod) in the session pins it to this session's timeline and answers "Pinned to the CodeWorks timeline: "…"". This works in sessions CodeWorks started on this server, since those load the bridge mod.

   ![3: in the Conversation window's message box, type /cw-note and your note, then click Send](shot:v2-timeline-step-slash.png)

4. **Read a long note in full.** A row shows the first 200 characters of a note. The whole note (up to 10,000 characters) is kept: open the Activity window and click the note's row (marked ✍); its **Details** hold all of it.

   ![4: in the Activity window, the note's row (✍) and, opened with a click, its Details](shot:v2-timeline-step-activity.png)

## What each part does

- **Pin a note to this session…**: the note box. Enter pins what you typed.
- **Pin**: pins it. Greyed out while the box is empty.
- The dot's colour says what kind of milestone it is:
  - blue: a prompt you sent ("Prompt: …", its first 140 characters), or a job Claude ran in the background reporting back ("Background task completed: …")
  - pink: a note ("Note: …")
  - red: an error ("Bash failed: …", "Stopped with an error: …"), or a command auto mode refused ("Auto mode refused: Running: … — [Irreversible Local Destruction]")
  - amber: a permission request ("Asking permission: Running: …"), or a settings file changing under the session ("Settings changed under this session: this project's local settings (…)", with Claude Code 2.1.49 or later; CodeWorks' own writes of the settings don't show)
  - indigo: a helper started ("Subagent started: Explore")
  - purple: an Ask AI question or answer ("Asked Claude (q3): …", "Claude answered q3: …")
  - wine red: a task Claude added to your [Waiting On You window](help:waitingonyou), or its answer to your Explain more or Ask… there
  - warm grey: an artifact the session published on claude.ai, kept in the [Artifacts window](help:artifacts) ("Published artifact "Sales report" (version 2)")
  - green: a commit (see Tips: these don't show up today), or Claude marking errors of its project fixed or ignored in the [Error inbox](help:errors) after you pressed **Error cleanup** ("Marked 2 errors fixed in the Error inbox: #12, #15 (what fixed them)")
  - grey: everything else: "Launched session cw-myapp-2 (opus, auto)", "Session started (startup)", "Session ended (…)", "Closed by CodeWorks: this helper had finished …", "Claude exited unexpectedly: …", "Restart failed: …", "Left out the launch part of …" and "Feature launch parts clashed: …" (a feature's [launch part](help:glossary#launch-part) that was refused or clashed with another's), "Compacting context (auto)", "Context compacted", "Created design board …" or "Opened design board …", and a background session's state ("Background session "…" is working")
- "Prompts, commits, errors and notes for this session appear here.": shown while the session has none yet.
- Typing `/cw-note` with nothing after it answers "Usage: /cw-note <text>  pins a note to the CodeWorks timeline." If CodeWorks can't be reached it answers "CodeWorks note failed: …".

## Tips and limits

- **Commits don't show up here today.** The window has a colour for them, but CodeWorks records each commit for its project, not for a session, so a session's timeline never receives one. A project's commits are on the **Commits** tab of the Changes and Files windows, and in the Activity page's feed.
- Notes can't be edited or deleted once pinned.
- The window shows at most the newest 200 milestones, and only from the events this browser window has received (the newest 3,000 for all sessions together; after a reload, the newest 500 to begin with). A long session's oldest milestones can be missing; CodeWorks still keeps them for 30 days.
- **After /clear** the timeline starts over (its first row is "Session started (clear)"): Claude carries on in the same terminal under a new session, and the earlier milestones, your notes too, stay with the old one. The Activity page (all sessions) still shows them.


- The "how long ago" times are worked out whenever a new event arrives from any session, not on a clock, so while everything is quiet "just now" can stay up for a while.
- Notes also show in the Activity window and on the Activity page, as ✍ rows.
- A timeline note is a short marker in the session's history. For longer notes you want to keep, edit or hand to Claude, use the Notepad window: its notes are files in the project.
- Pinning a note from the window tells Claude nothing. To tell Claude something, send it a message.

## Related

- [Activity window](help:activity)
- [Notepad window](help:notepad)
- [Status & helpers window](help:status)
- [Ask AI window](help:askclaude)
- [Changes window](help:changes)
- [Conversation window](help:conversation)
