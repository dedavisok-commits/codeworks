---
id: waitingonyou
title: Waiting On You window
kind: window
covers:
  - web/src/win/parts/WaitingOnYou.tsx
  - web/src/win/parts/waitingOnYou.ts
  - server/src/services/waitingOnYou.ts
  - server/src/routes/waitingOnYou.ts
  - server/src/lib/waitingOnYouText.ts
  - server/src/services/bridgeCaller.ts
  - web/src/win/views/waitingonyou.tsx
keywords: greyed out, waiting for Claude to pick it up, waiting on you, waiting, to do for me, my tasks, tasks for me, things to do, do it yourself, sign in, purchase, account step, device step, decision, links, steps, instructions, explain more, more detail, ask, question, done, check off, mark done, reopen, from the plan and checklists, Claude answered, question sent, asked for more, check the list, stale, out of date, clean up the list, is the list current, remove what's not, handle it for me, do it for me, have Claude do it, hand it over, reported back, closed by Claude, cleared from the plan, needs you, refuse, refused, turn it down, reject, decline, not what I want, change the task, rework it, rewrite it, Claude is reworking it, Claude reworked it
screenshots: v2-waiting-on-you.png, v2-waiting-on-you-ask.png, v2-won-step-row.png, v2-won-step-open.png, v2-won-step-buttons.png, v2-won-step-waiting.png, v2-won-step-ask.png, v2-won-step-done.png, v2-won-check.png, v2-won-check-sent.png, v2-won-handle.png, v2-won-handle-sent.png, v2-won-refuse.png, v2-won-refuse-box.png, v2-won-refuse-sent.png, v2-won-refuse-reworked.png
stamp: a58329b7769e
---
# Waiting On You window

Everything in this project that only you can do, in one list: what Claude asked you to do (a sign-in, a purchase, a step on a phone or an account, a decision, something to run on another machine, a prompt to paste into another session), each with its links, exact steps and a plain-words explanation, plus the PLAN.md items and checklist steps marked for you. Each task is one line that folds open. **Done** tells Claude it's done, **Explain more** asks Claude for a fuller explanation, **Ask…** opens a box to ask a question or give details, and **Handle it for me** has Claude do it for you when it can, and **Refuse…** opens a box to turn the task down and say why, or what you want changed. **Check the list**, at the top, has each item's Claude session go through its items and clear out what doesn't belong. Nothing is typed into the terminal: CodeWorks hands it to Claude at its next step. (New on 2026-10-16; **Check the list** and **Handle it for me** on 2026-10-26; **Refuse…** on 2026-10-29.)

## How to open it

- In the **Sessions** tab, with a session's [worksheet](help:glossary#worksheet) open, click **Add window** in the menu bar and choose **Waiting On You**. The new window floats in the middle of the worksheet with a wine-red header. Drag it by its header onto the edge of another window to dock it there (see [Windows and docking](help:windows)).
- Or turn a window you already have into it: click the name at the left end of that window's header (the name with ▾) and choose **Waiting On You**.
- From Home: a **Task** row in **Needs you** opens this window in a session of that task's project, with that task folded open and scrolled into view ([Everything waiting on you](help:waiting)).

It shows the list of the project the worksheet's session works in, so every session of that project shows the same list. A session started in a folder that isn't a project has no list: the window says "This folder isn't a project" and reads nothing.

## Walkthrough

1. Open the window in a worksheet of the project. With nothing to do, it says "Nothing is waiting on you in this project. When Claude needs you to do something, it adds it here with the links and steps."
2. When Claude needs you to do something, it adds a task (and still tells you in its reply). The task shows as one line: its title, and under it "added by *session* · *how long ago*".

   ![2: the task's one line, its title and who added it when; 3: the arrow in front of it (click the line to fold it open)](shot:v2-won-step-row.png)

3. Click the line (the arrow in front of it turns down) to fold it open. You see Claude's explanation, a **Links** list, the numbered **Steps**, and, once you and Claude have gone back and forth, the messages between you, each with its time. Click the line again to fold it shut. The rows you leave open stay open the next time you open CodeWorks on this computer.
4. Do the task. Click a link to open it in a new browser tab; a code block (a command, a prompt for another session) has its own **Copy** button.

   ![3: the arrow turned down (the row is open), with Claude's explanation, the Links and the numbered Steps under it; 4: the code block's Copy button, and the links, which open in a new tab](shot:v2-won-step-open.png)

5. Not sure what to do? Click **Explain more**: Claude is asked for more detail, exact steps and the why. The row shows "Asked for more · waiting for Claude" until it answers. Its answer shows in the row's messages, and the row shows "Claude answered" until you open it.

   ![The row's three buttons, numbered by the step that uses them: 7: Done, 5: Explain more, 6: Ask…](shot:v2-won-step-buttons.png)

   ![After Explain more. 5: the badge "Asked for more · waiting for Claude" beside the title; 8: the line under the buttons that says what happened and where it went](shot:v2-won-step-waiting.png)

6. Want to ask something, or tell Claude something about the task? Click **Ask…**. A box drops open under the buttons. Type, then click **Send** (or press Ctrl+Enter). **Cancel** (or Esc) closes the box without sending. The row shows "Question sent · waiting for Claude" until Claude answers.

   ![6: the Ask… box with a question typed in, and under it Send and Cancel](shot:v2-won-step-ask.png)

7. When you've done it, click **Done**. The task moves to **Done** at the bottom of the window, and Claude is told. A note at the top says what happened.

   ![After Done. 7: the note at the top that says what happened, and the Done group at the bottom (click it to see the tasks you marked done)](shot:v2-won-step-done.png)

8. Think the list is out of date, or full of things Claude could do itself? Click **Check the list** at the top right. Every open item goes to its Claude session (one message per session, listing all of its items), which goes through each one: it closes what's stale or not yours (with a one-line reason), does itself what it can and then closes it, and rewrites what stays so it is complete: what it is and why, the exact clicks, what happens after. A note at the top says how many items went to which session, and a box under it shows each session's progress until it has **reported back** (dealt with every one of its items).

   ![8: the Check the list button at the top right of the window](shot:v2-won-check.png)

   ![After Check the list. 8: the note that says where the items went, and the box under it with each session's progress](shot:v2-won-check-sent.png)

9. Rather Claude did a task for you? Open it and click **Handle it for me**. Claude is asked to do it itself, if at all possible, and then mark it done with what it did. If it truly needs you in person (a sign-in, a purchase, a check only a person can make, a device in your hand), Claude says why in one answer and leaves it in your list. Until then the row shows "Handed to Claude · waiting for what it did".

   ![The row's buttons. 9: Handle it for me](shot:v2-won-handle.png)

   ![After Handle it for me. 9: the badge "Handed to Claude · waiting for what it did" beside the title, and the line under the buttons that says where it went](shot:v2-won-handle-sent.png)

10. Don't want a task the way it is (it isn't yours, it is wrong, or it asks for the wrong thing)? Open it and click **Refuse…**. A box drops open under the buttons, like **Ask…**'s. Type why you refuse it, or what you want changed, then click **Send refusal** (or press Ctrl+Enter); **Send refusal** stays greyed out until you type something. **Cancel** (or Esc) closes the box without sending. The task stays in your list with the badge "Refused · Claude is reworking it", and its messages show "You refused it" with your words. Claude reads them and either rewrites the task the way you asked (its title, explanation, steps and links change, and the badge turns to "Claude reworked it" until you open the row) or closes it with a one-line reason (it then shows under **Closed by Claude**). An answer from Claude alone doesn't count: the task stays marked refused until Claude has rewritten or closed it.

   ![The row's buttons. 10: Refuse…](shot:v2-won-refuse.png)

   ![10: the Refuse… box with your words typed in, and Send refusal under it](shot:v2-won-refuse-box.png)

   ![After Send refusal. 10: the badge "Refused · Claude is reworking it" beside the title, your words in the task's messages, and the line under the buttons that says where it went](shot:v2-won-refuse-sent.png)

   ![After Claude rewrote it. 10: the new title, with the badge "Claude reworked it"](shot:v2-won-refuse-reworked.png)
11. What Claude closes after **Check the list**, **Handle it for me** or **Refuse…** shows under **Closed by Claude** for a day, each with Claude's reason or what it did ("Done for you 5 min ago · Turned on the API and saved the key."), so you see what went from your list and why. Plan and checklist items it ticked or reworded show under **Cleared from the plan and checklists**.

12. After each button, a short line says what happened, for example "Question sent. Sent to Claude in cw-myapp-1; it arrives at Claude's next step." When that session isn't running, it says so, for example "Question sent. That session (cw-myapp-1) isn't running: it gets this when it runs again." When CodeWorks hasn't heard from Claude there in the last minute, it says it was saved and arrives once Claude checks in again.

![The Waiting On You window with a task folded open: Claude's explanation with a code block and its Copy button, two links, three numbered steps, and the Done, Explain more and Ask… buttons](shot:v2-waiting-on-you.png)

![The Waiting On You window after Claude answered Explain more: its answer in the task's messages, and the Ask… box open under the buttons with a question typed in](shot:v2-waiting-on-you-ask.png)

## What each part does

### Top

- The count: how many tasks wait on you, and how many items come from the plan and checklists, like "2 tasks waiting on you · 1 from the plan and checklists".
- **Check the list** (at the right): sends every open item to its Claude session to check that it still belongs here (see the walkthrough, step 8). It is greyed out while the list is empty. When no session of the project is running to take an item, the note at the top says so: start a session in the project (or resume one), then click it again. An item that already waits for Claude's answer to your **Explain more**, **Ask…**, **Handle it for me** or **Refuse…** is left out, and the note says how many.
- The check box under it (for a day after you click **Check the list**): "Check the list sent *time*", then one line per session, like "*session*: 3 items · going through them (2 left)", "*session*: 3 items · reported back *time*" (in green), or, in orange, that the session isn't running any more. Clicking **Check the list** again doesn't repeat an item a running session is still working on, and never hands it to a second session. A session gets its items 15 at a time; the next ones follow as it deals with those.
- "This session isn't running. What you send from here goes to a session of this project that runs; when none does, it waits for this one to run again." shows when the worksheet's session has ended.
- After **Done**, a note says '"*title*" moved to Done.' and how Claude gets it. It clears itself after a few seconds.

### A task

- **The line**: the arrow (right when folded, down when open), the title (cut short with … when it is long; point at it for the whole title), and "added by *session* · *how long ago*" (it keeps counting while the window stays open).
- **The badge** beside the title, when there is one:
  - "Asked for more · waiting for Claude": you clicked **Explain more** and Claude hasn't answered yet.
  - "Question sent · waiting for Claude": you sent a question with **Ask…** and Claude hasn't answered yet.
  - "Claude answered": Claude answered or updated the task since you last had it open. It goes once you open the row.
  - "Handed to Claude · waiting for what it did": you clicked **Handle it for me** and Claude hasn't said what it did yet.
  - "Claude says this needs you": after **Handle it for me**, Claude answered that it can't do it for you, and why. Open the row to read it. It goes once you open the row.
  - "Being checked by Claude": you clicked **Check the list**, and the session hasn't dealt with this item yet.
  - "Refused · Claude is reworking it": you clicked **Refuse…**, and Claude hasn't rewritten or closed the task yet.
  - "Claude reworked it": after **Refuse…**, Claude rewrote the task. It goes once you open the row.
- **Opened**: Claude's explanation (with its web addresses as links and its code blocks with **Copy**), **Links** (each one's name, or its address), **Steps** (numbered, in order), then the messages: "You asked for more", "You asked «…»", "You refused it «…»" (only your own words are ever shown inside « »), "Claude answered in *session*", "Claude updated the task in *session*", "Claude marked it done in *session*", "You marked it done", "You reopened it", each with its time.
- **Done**: marks the task done and tells Claude.
- **Explain more**: asks Claude for a fuller explanation. It is greyed out while one is already waiting, and the row says "Already asked for more: waiting for Claude."
- **Handle it for me**: asks Claude to do the task itself instead of you, if at all possible, and mark it done with what it did; or, if it truly needs you in person, to say why in one answer and leave it open. Claude is shown what the task says now (its explanation, steps and links), so a session that didn't add it can still do it. It goes to the session that added the task while that one runs; otherwise to the worksheet's session, or the project's most recently busy running session (never one you've hidden). When no session of the project is running, it isn't sent and the line under the buttons says to start one. While it is handed over, **Handle it for me** and **Explain more** are greyed out, and **Ask…** adds your words to it.
- **Ask…**: opens the box for a question or details, with **Send** and **Cancel**. Ctrl+Enter sends; Esc cancels. Up to 4,000 characters. What you typed stays in the box when you click **Cancel** or fold the row shut, until you send it.
- **Refuse…**: opens a box for why you turn the task down, or what you want changed, with **Send refusal** and **Cancel** (Ctrl+Enter sends; Esc cancels; up to 4,000 characters; you must type something). Only one box is open at a time: **Ask…** and **Refuse…** swap. The task stays in your list, marked refused, until Claude rewrites it the way you asked or closes it with a one-line reason. It goes to the session that already has a request of yours on the task (a question, **Handle it for me**, an earlier refusal) while that one runs, otherwise as **Handle it for me** does; when no session of the project is running, it isn't sent, the line under the buttons says to start one, and your words stay in the box. The line under the buttons says where it went, for example "Refusal sent to Claude in *session*; it gets it at its next step. Claude rewrites the task the way you asked, or closes it with a one-line reason. It stays in your list, marked refused, until then." While it is refused and that session runs, **Explain more** and **Handle it for me** are greyed out; **Ask…** and **Refuse…** add your new words to what you said (all of it together can be up to 16,000 characters; past that, wait for Claude first). A question you sent before that Claude hasn't answered goes along with the refusal. Words you add after Claude picked up the refusal go to it at its next step, and the task stays marked refused until Claude has rewritten it with those words in front of it. If the session your refusal went to stops running, the row says "Your refusal waits for a session that isn't running. Refuse… or Ask… sends it on to a session of this project that runs." A done task can't be refused: **Reopen** it first.
- What you type in the **Ask…** and **Refuse…** boxes is also kept in this browser, so it is still there after a reload or a restart of CodeWorks, until you send it or clear the box. While the box is closed, the row says "Not sent yet: your words are still in the Refuse… box." (or the Ask… box). While it is being sent, the box can't be typed in.
- **Explain more** and **Ask…** wait while your last request hasn't reached Claude yet (for example while its session isn't running): a task holds one request at a time, and a second would replace the first before Claude saw it. The row says so, for example "Your question is waiting for Claude to pick it up. Explain more and Ask… open again once it has." **Done** and **Refuse…** never wait. When the session your request went to isn't running any more, nothing waits for it: the row says "Your last request waits for a session that isn't running. Explain more, Ask… or Handle it for me sends it on to a session of this project that runs.", and any of them (or **Refuse…**) moves it there (**Ask…** and **Refuse…** add your new words to the waiting ones).
- The line under the buttons: what the last button did, or "That didn't work: …" with the reason.

### From the plan and checklists

Under the tasks, the project's PLAN.md (or docs/PLAN.md) items, and the steps in running sessions' checklists, whose Who line names you. Each is one line: the item's text, and "from PLAN.md" or "checklist step · *session*". Open it to see the file it is in and its full text. It has the same buttons: **Done** tells Claude it's done so that it ticks it in the file, and shows "Marked done · Claude is told to tick it" until Claude has been told; **Handle it for me** asks Claude to do it and tick it; **Refuse…** asks Claude to rework it in its file the way you said (reword it, take your name off its Who line when it isn't yours, or tick it) and say what it did. The item stays in this list until it is ticked in its file (or its Who line no longer names you).

### Closed by Claude, and Cleared from the plan and checklists

For a day after **Check the list**, **Handle it for me** or **Refuse…**: **Closed by Claude** lists the tasks Claude closed, each with "Done for you" (after **Handle it for me**), "Closed" (after **Check the list** or **Refuse…**; after **Refuse…** it adds "after you refused it"), how long ago, and the first line of Claude's reason. Open one to read everything; **Reopen** puts it back in your list. **Cleared from the plan and checklists** lists the plan and checklist items that are no longer open in their files since (ticked, reworded, or their session ended). An item shows there once it has been gone from its file for a minute, so a file caught half-saved never clears it.

### Done

**Done (*n*)** at the bottom, folded shut: click it to see the tasks you (or Claude) marked done, newest first, each with "Done *how long ago* · by you" (or "by Claude"). Open one to read it again. **Reopen** puts it back in your list; Claude isn't told. If Claude hadn't been told yet that it was done, it never is; a question (or **Explain more**) you sent just before **Done** that Claude hadn't seen yet waits for it again as it was, and the line under the button says where it goes, for example "Reopened. Your earlier question still goes to Claude. Sent to Claude in cw-myapp-1; it arrives at Claude's next step."

## Tips and limits

- The window keeps itself up to date: it reloads the moment Claude adds, answers or closes a task, and checks for changes every 5 seconds while CodeWorks is showing.
- Claude gets your **Done**, **Explain more**, **Ask…**, **Handle it for me**, **Refuse…** and **Check the list** at its next step, even in the middle of a task, the same way [Ask AI](help:askclaude) questions reach it, and it can't end its turn while an **Explain more**, **Ask…**, **Handle it for me**, **Refuse…** or **Check the list** still waits on it. A session that is idle gets them as a message of their own and works on them right away. Each goes to one session only: the session that added the task while it runs (for a checklist step, the session whose checklist it is), else the session whose worksheet holds this window; when that one has ended too, the session of the project that was busy most recently and still runs.
- The window shows the list of the project its session was started in, even after Claude moves into another folder (a subfolder inside the project, for example): that is where the session's tasks go, and where your buttons reach it.
- Only that session's answer settles your request (for a refusal, only that session's rewrite; any session closing the task ends it). If another session of the project answers or rewrites it, its answer shows in the messages (with its name), and the badge keeps saying it waits for Claude until the session it went to answers. When Claude reads the list, only that session is told you are waiting for its answer; the others are told you asked another session.
- Only sessions CodeWorks started, running now on this computer, can add, change or answer tasks: a session that has ended, or one started outside CodeWorks, is refused. A session whose last turn failed (a usage limit, for example) still counts as running. Every session uses the same key to reach CodeWorks, so this stops an ended, unknown or made-up session id; a running session that learns another running session's id could still act as that one.
- Links open only when they are web addresses (http:// or https://); anything else shows as plain text.
- CodeWorks keeps the list outside the project folder, so no Claude session can tick a task off for you or pretend to be you.
- Up to 200 tasks can be open at once; past that, Claude is told nothing more was added and tells you in its reply instead. Done tasks are kept for 30 days (at most 100).


- For your own questions that aren't about a task, use the [Ask AI window](help:askclaude); for jobs you want the session to do next, the [Up next window](help:upnext); for ideas for later, [Future ideas](help:ideas).

## Related

- [Finished work window](help:finished): the third list. Needs you is "Claude is blocked", this window is "only you can do it", and Finished work is "Claude is finished and nobody has looked". Nothing from Finished work goes into this window.
- [Everything waiting on you](help:waiting)
- [Ask AI window](help:askclaude)
- [To-do & plan window](help:todo)
- [Future ideas](help:ideas)
- [Windows and docking](help:windows)
