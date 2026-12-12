---
id: handoff
title: Handoff to a fresh session
kind: feature
covers:
  - web/src/win/parts/HandoffBanner.tsx
  - web/src/win/parts/handoff.ts
  - web/src/win/parts/Composer.tsx
  - web/src/win/parts/HandoffPicker.tsx
  - server/src/routes/handoffs.ts
  - server/src/services/handoffFresh.ts
  - web/src/win/pages/Home.tsx
  - server/src/services/contextGauge.ts
  - web/src/win/parts/ContextGauge.tsx
keywords: continue here fresh, clear and continue, /clear, same session, handoff, hand off, hand over, handed off, fresh session, new session, context full, context window, running out of context, context alert, compact, compact now, stopping point, handoff written, start the new session, from handoff, start from this, keep it running, carry on, continue in a new session
screenshots: v2-handoff-step-button.png, v2-handoff-step-asked.png, v2-handoff-step-written.png, v2-handoff-step-newsession.png, v2-handoff-step-continued.png, v2-handoff-step-card.png, v2-handoff-step-from.png
stamp: 4ea4c10ed8e3
---
# Handoff to a fresh session

When a session's conversation is getting long, **Handoff** has Claude stop at a safe point and write everything a new session needs into a [handoff](help:glossary#handoff) file. CodeWorks watches for that file. By default (**Continue here, fresh**) it then clears the same session and sends it the file, so you carry on in the same tab; with **Start a new session**, **Start the new session** opens New session filled in to carry on from it, and Home then offers to end the old one. Home › **From handoff** starts a session from any handoff file written earlier.

There are two ways to hand off, and one click on **Handoff** takes the first:

- **Continue here, fresh** (the default): once the file is written and Claude has finished its turn, CodeWorks clears the same session (it types `/clear` for you) and sends it the handoff as its first message. You stay in the same tab, with the same windows and step checklist, but the conversation behind it is almost empty. A long conversation costs more on every turn, because Claude re-reads all of it each time; a cleared one doesn't. The old conversation stays on disk, so **Resume** can still bring it back.
- **Start a new session** (the older way): CodeWorks offers **Start the new session**, which opens New session filled in from the file. The saving only happens once you move to the new tab.

## How to open it

- **Handoff**: in the toolbar above the Conversation window's message box, right after **Upload**. It is there for every session running in CodeWorks. It is a split button: clicking the button itself is **Continue here, fresh**; the small arrow beside it opens a menu with **Continue here, fresh** and **Start a new session**.
- **The context alert's menu**: when a session's context turns red, click the flashing red "*name*: context N% full" button in the menu bar for **Handoff** (continue here, fresh), **Handoff to a new session**, **Compact now…** and **Open**. A session you hid on Home never lights this alert ([The Home page](help:home)).
- **Start the new session**: in the line that shows above the message box once Claude has written the file (and in the context alert's menu).
- **From handoff**: on Home, in the Projects card's header, between **Interview me** and **New session**.

## Walkthrough

1. **Notice the conversation filling up.** Claude can only hold so much of a conversation at once (its [context window](help:glossary#context-window)). The Context meter, at the top right of the Conversation window, and the small gauge on the session's tab show how full it is, measured against the point where Claude Code shrinks the conversation by itself: yellow from 70%, red from 90%. At red, the menu bar also flashes "*name*: context N% full" (or "N sessions nearly full"), and with notifications on, Windows shows "CodeWorks: context nearly full" ([CodeWorks as an app on the PC](help:installed-app)). CodeWorks' own [test sessions](help:glossary#test-session) never flash it or notify.
2. **Press Handoff**, in the Conversation window or in the context alert's menu. It sends its message straight away, without asking. Whatever you had half-typed stays in the box. The message always goes to Claude itself, even when the Agent menu is set to one of Claude's helpers.
   ![1: the Context meter; 2: the Handoff button in the toolbar](shot:v2-handoff-step-button.png)
   ![2: the arrow beside Handoff offers Continue here, fresh (what the button does) and Start a new session](shot:v2-handoff-choice.png)
3. **Let Claude write it.** Claude finishes the step it is on if that takes only a few minutes, otherwise pauses it cleanly; leaves no half-edited files or helpers running; writes the handoff file; brings its step checklist up to date; and ends its reply with the file's full path and, in a code block, the exact first message for the new session. Meanwhile a line above the message box says "Handoff asked at 3:05 PM · waiting for Claude to write handoff-2026-10-13-1505.md" (with "then this session clears and continues here" added for Continue here, fresh). For Continue here, fresh the request says so: the work carries on in this same session after a `/clear`, so Claude is asked to stop after its reply, start nothing new and not clear anything itself, and it doesn't need to write a first message.

   ![3: the line above the message box while Claude writes the file](shot:v2-handoff-step-asked.png)
4. **Handoff written.** CodeWorks looks for the file every few seconds. Once it is there, the line turns into **Handoff written** with the time and the file's name, **Show** (reads the file right there; **Hide** folds it) and **Start the new session**.

   ![4: Handoff written, with Show and Start the new session](shot:v2-handoff-step-written.png)
5. **Click Start the new session.** CodeWorks goes to Home and opens New session filled in from the old session: the folder it ran in, its model, mode, effort, Remote Control, Claude account (and Coordinator, if it was a Coordinator session), and the first message: "Read *file* first: it is the handoff from the session before this one. Carry on from where it stops, starting with its next steps." A box at the top says "Carries on from the handoff *file*" (with its own **Show**) and "Filled in from *name*: its model, mode, effort and Remote Control.", plus "Its 2 open Ask AI questions move to the new session when it starts." when it has some. The old session is still running, so New session also shows its yellow box, "Another session is running in this folder" ([Two sessions in one folder](help:same-folder)).

   ![5: New session filled in from the handoff: the "Carries on from the handoff" box and the first message](shot:v2-handoff-step-newsession.png)
6. **Check the rest and start.** Change anything you like (the first message too), name it if you like, and click **Start session**. The new session reads the handoff and carries on, with a fresh, empty context. The old session's open [Ask AI](help:askclaude) questions move to the new one, and so do its [Up next](help:upnext) jobs that haven't gone yet (in their order; one that didn't send goes across still marked Didn't send, and the jobs behind it wait until you look at it). Jobs you lined up yourself stay yours in the new session (only your browser can change them there too), and they move only when the new session is started from your own browser; if anything else links the two sessions, your jobs stay in the old session's list, unchanged. In the new session they go once CodeWorks has heard from it (its hooks and its bridge), so it can tell when a turn ends. Nothing from Up next is typed into the old session once it has been asked for its handoff: until you start the new session its jobs wait ("Handed off: start the new session first…"), and any that stayed behind keep waiting there afterwards ("Handed off: this session's work carries on in the new session, so nothing more is typed here by itself.").
7. **End the old session.** The old session's line now says "Handed off: carried on in *name*. End this one on Home once you're done with it." with **Open it**, and it no longer lights the context alert. On Home, a **Handed off** card says "*old* handed off to *new* ›" (click the new name to open it) with **End *old*** and **Keep it running**. End it when you're happy, so two sessions don't work in the same folder at once; its conversation is kept and can be resumed.

   ![7: the old session's Conversation window after the new one was started: the "Handed off: carried on in …" line, with Open it](shot:v2-handoff-step-continued.png)

   ![7: Home's Handed off card, with End the old session and Keep it running](shot:v2-handoff-step-card.png)

**From handoff instead**: on Home, click **From handoff**. "Start a session from a handoff" lists the handoff files, newest first. Click **Start from this** on one: New session opens with the **Folder** set to that project (or the folder the session worked in) and the same first message filled in. When the file is one CodeWorks asked a session for and it still knows that session, New session takes that session's model, mode, effort, Remote Control and [Claude account](help:accounts) too, and moves its open Ask AI questions, as above; otherwise it starts from your usual defaults.

![From handoff: a handoff in the list, with Show (reads the file) and Start from this (opens New session from it)](shot:v2-handoff-step-from.png)

## What each part does

**Continue here, fresh, step by step** (what CodeWorks does after the file is there): it waits until Claude's turn has ended (not while Claude is working or asking you a question), until nothing of yours is waiting unsent in the input line, and until you haven't typed for a minute. Then it types `/clear`, waits (up to 60 seconds) for the new, empty conversation to start, and sends "Read *file* first: it is the handoff from the session before this one. Carry on from where it stops, starting with its next steps." With [Handoff check](help:handoff-check) on (it starts on), it first reads the file: one with no goal or no next steps, or only a few lines, is not cleared; the line above the message box says why and offers **Ask Claude to fix it** and **Clear anyway**. It does this once per handoff. If words of yours are waiting unsent in the input line, or Claude has a question open, it doesn't clear: the line above the message box says "Handoff written — waiting to clear" and why ("unsent text in Claude's input line", "Claude is asking you something"), and it goes the moment that is cleared up. If you say something to Claude after pressing Handoff, CodeWorks does not clear at all (a `/clear` would wipe what you just said): the line says "Couldn't continue here: you carried on in the session after the handoff was asked for…" and offers **Start the new session**. That counts a message you send while Claude is still writing the file (even one Claude only answers in a later turn), a message typed in the Terminal window, and any typing in the session after Claude's handoff turn ended. It doesn't count answering a question or permission Claude asks while it writes the file, typing a draft in the message box without sending it, or clicking in the Terminal window. CodeWorks keeps what it needs for this with the session, so a CodeWorks restart in between doesn't make it forget. If you type in the Terminal window while CodeWorks is clearing (after the `/clear`, before the handoff goes in), it stops there and doesn't send the handoff on top of what you typed: the line says "Couldn't continue here: you typed in the session while CodeWorks was clearing it…" with the exact words to send yourself ("Read *file* first…"), and **Start the new session** is offered too. If CodeWorks itself restarts part-way, the line says so after about a minute and a half instead of staying on "clearing…", and says whether the `/clear` had already gone in. If you press Handoff again meanwhile, or the session is gone, it does nothing. These two messages are CodeWorks' own: they don't count as you typing (they don't hold back [Up next](help:upnext) jobs and don't make this the session **Continue last** reopens). While it waits, the session's Up next jobs wait too; once it went through, they carry on in the cleared conversation.

**Handoff** (Conversation window toolbar): "Ask Claude to stop at a safe point and write a handoff file, so a new session can carry on with a fresh context". It is greyed out while a message is being sent. It sends this request:

- stop at a safe point (finish the current step only if it takes a few minutes, otherwise pause it cleanly; no half-edited files, no builds or helpers left running that nobody will check);
- write the handoff file, in plain words, for a new session that knows nothing about this one: the goal in your own words, what is done (commits with their ids, what is deployed, what was tested and how), what is in progress or uncommitted and exactly where it stands, the next steps as a checklist with When / How / Who / ETA, the decisions made and why, your rules that matter here and anything that must not be touched, open questions for you, known problems and risks, and how to check the work;
- bring the step checklist up to date, and list what is uncommitted rather than commit it just for the handoff;
- end the reply with the file's full path and the new session's first message in its own code block (the Conversation window gives every code block a Copy button).

Like **Send**, it goes in even while Claude is asking you something: the question is closed first ("Chat about this", or Esc; a ready-made request is never typed in as the question's answer), and a green note under the box says so. The one exception is Claude Code's question whether to trust the folder: answer that first, or nothing is typed. Only a request that went in starts the "waiting for Claude to write" line: if it couldn't be typed (CodeWorks was busy typing in the session, or the session's terminal was gone), the note says why and CodeWorks forgets that handoff again, so nothing waits a day for a file Claude was never asked for. (A request that is in Claude's input line but didn't go is kept: press Enter in the Terminal window to send it.)

**The context alert's menu** (menu bar, while a session's context is red): one group per red session, headed "*name* · context N% full":

- **Start the new session**, once its handoff is written: the same as the button above the message box. (Not shown while a Continue here, fresh is on its way: it reads "Handoff written: clearing and continuing here…" (or "waiting to clear") instead, greyed out. If the fresh start failed, it comes back.) The alert is left out for the hour after a fresh start; after that the continued conversation lights it again when it fills up.
- **Handoff**: sends the same request as the toolbar's button, the Continue here, fresh one. **Handoff to a new session** sends the older request. Greyed out while Claude is asking you something ("Claude is asking you something: answer it first (Open)"), since typing the request would cancel that question unseen. Once a request is out it reads "Handoff asked at *time*: waiting for the file" (greyed out). Once a file is written, **Handoff** asks for a fresh one instead ("Ask for a fresh handoff instead of the one written at *time*").
- **Compact now…**: "Compact *name* now?", the same question as the Context meter's **Compact now** (what the summary should keep, optional), then **Compact** or **Cancel**. Greyed out while Claude is working ("Wait until Claude is idle (or press Stop)").
- **Open**: opens that session's worksheet.

**The handoff line** (above the Conversation window's message box), only after a Handoff:

- "Handoff asked at *time* · waiting for Claude to write *file*", while the file isn't there yet.
- For Continue here, fresh: "Handoff written — clearing and continuing here…" (with **Show**, and no Start the new session) while it waits for Claude's turn to end and does the clearing, then "Continued fresh in this session" for an hour. If it couldn't (the new conversation didn't show up within 60 seconds, `/clear` stayed in the input line, you typed after the file was written, or CodeWorks restarted part-way), the line says "Couldn't continue here: *why*", and **Start the new session** is offered as before; nothing is retried by itself. The reason is also logged as a "Handoff: couldn't continue here, fresh" event in the session's activity.
- **Handoff written** · *time* · *file*, with **Show** / **Hide** (the file's text, up to its first 256 KB: "Only the first 256 KB is shown. Open the file in the Files window for the rest.") and **Start the new session** ("Opens New session on Home, filled in from this session: its folder, model, effort, mode and Remote Control, with the handoff as the first message"). On an [extra screen](help:screens) it is greyed out: "Sessions start on Home: use this button on the main screen".
- "Handed off: carried on in *name*. End this one on Home once you're done with it.", with **Open it**, once a session was started from it.

**The handoff file**: named handoff-*year*-*month*-*day*-*hourminute*.md, for example handoff-2026-10-13-0912.md, from the time on your PC when you pressed it. It goes in the same folder as the session's step checklist: the .codeworks folder of the folder the session started in (for a project session started in the project itself, *project*/.codeworks), or, for a [folder session](help:glossary#folder-session), its own folder in ~/.local/state/codeworks/folder-sessions/.

**Handed off** (Home, under Needs you): one row for each old session still running whose handoff a new, running session carries on from: "*old* handed off to *new* ›", "The new session is running. End the old one once you're done with it; its conversation is kept.", **End *old*** (asks first, like End anywhere on Home) and **Keep it running** ("Stop offering to end it here (in this browser)"). The card goes once there is nothing left in it.

**From handoff** (Home, Projects card): "Start a new session that carries on from a handoff a session wrote". The list, "Start a session from a handoff", shows up to 50 handoffs, newest first. Each has:

- its title (the file's first heading, else its first line);
- the project's name, or the folder for a folder session; how long ago it was written; the file's name;
- **Show** / **Hide**: the file's text, right in the list;
- **Start from this**: opens New session for it.

With none yet: "No handoffs yet. Press Handoff in a session's Conversation window to write one." **Cancel** closes the list.

A handoff with a second name (a hard link) isn't listed, and **Show** won't read it.

**New session, filled in**: the same New session as always ([New session](help:new-session)), with the "Carries on from the handoff" box at the top. Nothing starts until you click **Start session**, and you can change anything first, the first message included. It always starts on this server. If more of the old session's Ask AI questions are waiting than fit in the new list (20 can wait at once), the rest stay with the old session. Its Up next jobs can stay behind too: when the new session's Up next list is full (50 can wait at once), when CodeWorks couldn't save the move, or when a job began to go in the old session at that moment. Once the new session has started, one message names what stayed and why, for example "The new session started. 2 of the old session's Up next jobs didn't fit in the new session's Up next list (50 can wait at once) and stayed with the old session. Look at them in the old session's Up next window." (or "… couldn't be moved (CodeWorks couldn't save the Up next lists) and stayed with the old session.", or "… began to go in the old session as the others moved, so it stays there."). If the jobs couldn't be moved at all, it says "The Up next jobs couldn't be moved; they stayed with the old session." If CodeWorks couldn't link the two sessions at all, it says so, and the questions and jobs all stay with the old session.

## Tips and limits

- Handoff only asks; Claude does the writing. Read the end of its reply to make sure the file was written and where.
- Continue here, fresh needs a session running in CodeWorks on this box.
- Handoff doesn't end the old session, and it asks Claude not to commit just for the handoff. Ending the session is up to you (Home › End, or **End** in the Handed off card); the conversation stays and can be resumed.
- CodeWorks watches for a requested file for a day. A request that never produced its file drops its line after that, and so does a written handoff nobody started a session from (you kept going, or compacted instead): the context alert then offers a plain **Handoff** again. Resuming or restarting the session starts over too: an old request, file or "carried on in" belongs to the run before.
- From handoff looks in each project's own .codeworks folder, and in the own folder of each folder session CodeWorks still remembers. CodeWorks forgets an ended folder session about a day after its last activity; its handoff file stays on disk, but it drops off the list.
- A session started in a subfolder of a project keeps its checklist, and so its handoff, in that subfolder's .codeworks folder, which From handoff doesn't look in. For those, use **Start the new session** in its Conversation window, or copy the first message from Claude's reply and start the new session yourself with New session.
- CodeWorks never deletes handoff files; they collect in .codeworks. Delete old ones yourself when you no longer need them.
- The other way to make room is **Compact now** (in the Context meter's details, or the context alert's menu): it shrinks this same conversation into a summary and carries on in the same session. A handoff starts clean, from a file you can read and keep.

## Related

- [Conversation](help:conversation)
- [The Home page](help:home)
- [New session](help:new-session)
- [Claude accounts](help:accounts)
- [To-do & plan](help:todo)
- [Ask AI window](help:askclaude)
- [Sessions and worksheets](help:sessions)
