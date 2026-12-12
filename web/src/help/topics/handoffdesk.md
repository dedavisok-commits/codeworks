---
id: handoffdesk
title: Handoff Desk window
kind: window
feature: handoff-desk
covers:
  - server/src/features/handoff-desk/
  - web/src/features/handoff-desk/
keywords: handoff desk, desk, handoff request, request, another project, other project, hand off, paste prompt, ready-to-paste prompt, send to another project, up next, cross project, inbox
stamp: e41e97690c05
---
# Handoff Desk window

When a session finds work that belongs to **another project** (a bug in a shared theme, a change a backend needs), it
doesn't fix it there. Besides telling you in its reply, it puts a **request** on the Handoff Desk:
the target project, a short title and the full prompt for that project's session. You read the whole prompt, change it if
you like, and press **Send**: it goes into the [Up next](help:upnext) list of a session of that project, so Up next's
timing and order apply. **Nothing is ever sent without your press.** It is part of the Sessions and cost features
(Settings › Features), on by default.

## How to open it

- When requests wait, the top bar shows **Desk** with how many; press it to open the Handoff Desk in the worksheet in front.
- Each request also waits on Home's Needs you as a **Handoff request** row; a click opens the Desk.
- Or add a **Handoff Desk** window from Add window (it is also a tab of the ready-made **Inbox** group).

## Walkthrough

1. A session calls its `handoff_request` tool. Its reply says the request is on the Desk (for example h1).
2. Open the Handoff Desk. Each request shows where it came from, which project it is for, how long it has waited, the
   title and the **whole prompt**, never a summary.
3. Read all of it. It is one session's own text, and it reaches the other session as a prompt, as if you typed it. A
   session that read a hostile web page could have written something harmful: you are the check.
4. Edit the title or the prompt if you want, and press **Save edits** (Send also sends what the boxes show, and the line
   it puts in front, shown above the prompt, follows the Title box as you type).
5. Pick the session under **Send to** (the one you last typed in comes first) and press **Send**. The request leaves the
   Desk and shows as a job in that session's Up next, starting with one line that says which project it came from and that
   you pressed Send.
6. Or press **Dismiss** to take it off without sending it.

## What each part does

- **Send to / Send**: the sessions listed are the ones CodeWorks started in that project and that run now on this server.
  Before anything goes, CodeWorks checks everything again: both projects, the text, and the session. If anything fails,
  nothing is sent and the request stays.
- **Start a session there**: shown when no session runs in the target project. It opens New session for that project
  (starting it is your second press). Once the new session runs, it appears under **Send to**: send the request to it
  then, with the same checks as any Send.
- **Save edits**: keeps your changes to the title and prompt. Changes are masked as they are saved.
- **Dismiss**: takes the request off. Nothing is sent.

## The checks

- **No place is refused by name.** Any project's own session may make a request, for any other project, and its title and
  prompt may name any place. The Desk and the line Send puts in front always give the project it came from by its name.
- **Hands-off sessions.** Sessions machines run, and CodeWorks' own test project, never get a request. A waiting request
  whose project has since become hands off disappears from the Desk and can't be sent; it no longer counts toward the
  limits below or the same-title check, and it leaves the Desk's file the next time a session adds a request.
- **The source is the session itself.** Which project a request came from is the project CodeWorks started that session
  in, never what the request says.
- **Keys and passwords** are masked before a request is kept, shown or sent. Control characters and the invisible marks
  that turn text around are taken out. A title over 200 characters or a prompt over 19,500 is refused, never cut, and so
  is a prompt that masking makes longer than 19,500 (a masked password can be longer than the password).
- **Limits.** A session may have 10 requests waiting, the Desk 100 in all. The same title for the same project can't be
  added twice. A request nobody sends or dismisses goes after 7 days. Up next's own limits still apply (50 jobs waiting).
- **A file CodeWorks can't read.** If CodeWorks can't read the Desk's file (a link, a second name, over 8 MB, or a broken
  body), the Desk shows empty, and new requests and put-backs are refused until it can: nothing waiting is lost. If Up next
  refuses a Send and the request can't go back on the Desk, the message says it is gone and asks you to have the session
  add it again.
- **Only you.** Reading, editing, sending and dismissing are refused to Claude sessions: only your own browser can. Each
  press names the request as the Desk showed it, so a request that changed meanwhile (edited in another window, say) is
  never acted on. Unsaved text in the boxes stays when another window's edit arrives, so Save edits, Send or Dismiss with
  that text is refused rather than writing over the other edit. The card then says the request was edited in another
  window and offers **Load the newer text** (a refused press, or **Reload**, brings it in): it puts the newer text in the
  boxes, and the buttons work again. Copy anything of yours you want to keep first. Typing the boxes back to match the
  newer text does the same.
- **One send.** Send takes the request off the Desk before it goes; if Up next refuses the job (its list is full, say),
  the request is put back as it was and the window says why.
- **Its own project.** A session can't hand work to its own project: it does that work itself.

## Tips and limits

- The Desk covers only requests made through it. Claude Code's own messages between sessions don't pass through here.
- A session reads its tools when it starts: sessions that were already running when the Handoff Desk was turned on get the
  tool when they are restarted.
- Requests are kept in CodeWorks' own private folder, never in a project, so a session can't forge or change one. Sent and
  dismissed requests are not kept.
- Turning the feature off hides the window, the top bar button and the Needs you rows at once, and the tool refuses new
  requests. Requests already waiting are kept for when it is turned on again (or until they expire).
- After **Save edits**, the boxes show the request as it was kept, so anything masked shows masked.

## Related

- [Up next window](help:upnext): where a sent request lands, and when it goes.
- [Everything waiting on you](help:waiting): the Handoff request rows on Home.
- [Waiting On You window](help:waitingonyou): what a session asks you to do yourself.
- [Window groups](help:window-groups): the Inbox group, which holds the Handoff Desk as a tab.
- [Glossary: Handoff Desk](help:glossary#handoff-desk).
