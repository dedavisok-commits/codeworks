---
id: waiting
title: Everything waiting on you
kind: feature
covers:
  - web/src/win/parts/WaitingList.tsx
  - web/src/win/parts/waiting.ts
  - web/src/win/parts/consoleJobs.ts
  - server/src/routes/waiting.ts
  - server/src/services/waiting.ts
keywords: needs you, waiting on you, task row, everything waiting, what needs me, your plan item, your checklist step, ask claude answer, not seen yet, error came back, waiting at least
screenshots: v2-waiting-step-card.png
stamp: 2d0a18527ea3
---
# Everything waiting on you

Home's **Needs you** card is one list of everything only you can move forward, from every project: the sessions stopped on a question, and under them the Ask AI answers you haven't seen yet, the checklist steps and PLAN.md items marked for you, the errors that came back, the tasks Claude put in each project's Waiting On You window, and the console jobs waiting for your approval. Each row says what it is, where, and how long it has waited, and one click opens the window that shows it. The list only shows things: it never ticks, accepts or marks anything for you. When a row has been dealt with some other way, or you just don't want to see it, you can **clear** it: the row stays off the card until it happens again.

## How to open it

- Click **Home** in the menu bar. **Needs you** is the card at the top left ([The Home page](help:home)).

## Walkthrough

1. Look at the count beside **Needs you**: it counts every session and row in the card.
2. The sessions waiting for an answer come first, as before: their name ›, how long they have waited and for what, and answer buttons when the question is a simple choice.
3. Under them, one row for each other thing waiting on you, longest waiting first. A row shows a coloured label (what it is), where it is, how long it has waited, and the item itself. Point at the time to see how it was worked out.
   ![1: the count; 2: a session waiting for an answer, with its question; 3: the rows under it, one for each kind (Ask AI answer, Your checklist step, Your plan item, Error came back, Task), the ringed time you can point at; 6: Clear all and the X that clears one row. Made-up rows of the test project](shot:v2-waiting-step-card.png)
4. Click a row that ends in ›: CodeWorks switches to the Sessions page and brings the right window to the front.
5. Do what it asks there (accept the answer, do the step and tick it, fix the error, do the task and press Done). The row goes once its reason has gone.
6. **Clear a row you don't want to see.** Click the **X** at the right of a row (or of a session waiting for an answer): it leaves the card. **Clear all**, in the card's header, clears every row and every waiting session at once. Clearing only hides: it ticks nothing, accepts nothing, answers nothing and marks nothing, and a session's tab still flashes while it is waiting for you. A cleared row comes back only if it happens again: a newer answer to the question, an error that comes back once more, a task added again, a session that stops on a new question. Under the rows, **N cleared** with **Bring back** shows everything you cleared again. What you cleared is kept by CodeWorks, so it is cleared on every device you use and stays cleared across restarts; CodeWorks forgets a clear 30 days after the row it was for has gone.

## What each part does

**The rows**

- **Ask AI answer**: Claude answered one of your [Ask AI](help:askclaude) questions and you haven't seen the answer yet. Where: the session's name and its project. The time counts from when Claude answered ("waiting 6 min"). A click opens that session's Ask AI window; once that window has shown you the answer, the row goes. Seeing it doesn't accept it: that stays up to you.
- **Your checklist step**: an unticked step in a running session's [step checklist](help:glossary#step-checklist) whose Who line names you and not Claude (such as "Who: your name" or "**Who:** your name (in person)"; "Who: your name, with Claude" doesn't count). Where: the session and its project. A click opens that session's [To-do & plan window](help:todo). For an answer or a step whose session isn't running in CodeWorks, the row says "Its session is no longer running in CodeWorks." and a click does nothing.
- **Your plan item**: an unticked item in a project's PLAN.md (or docs/PLAN.md, when there is no PLAN.md) whose Who line names you and not Claude. Where: the project. A click opens the To-do & plan window of the session running in that project that was active most recently. With none running, the row says "No session is running in *project*: start one there to see this in its To-do & plan window." and a click does nothing.
- **Error came back**: an error you marked fixed in the [Error inbox](help:errors) that happened again. Where: its project. The time counts from when it came back. A click opens the Error inbox, in a session of that project when one runs, otherwise in the worksheet in front. With no session of that project running and no worksheet open, the row says "No session is open in CodeWorks: open one from Home, and its Error inbox window shows this." and a click does nothing.
- **Task**: an open task in a project's [Waiting On You window](help:waitingonyou): something Claude asked you to do. Where: the session that added it and its project. The time counts from when Claude added it ("waiting 20 min"). A click opens the Waiting On You window with that task folded open and scrolled into view, in the session that added it while that session runs, otherwise in the session of that project that was active most recently. A session counts for the project it was started in, even after Claude has moved into another folder; one started in a project inside it (a sub-project folder, say) doesn't count, because its Waiting On You window shows that inner project's list. With none running, the row says "No session is running in *project*: start one there to see this in its Waiting On You window." and a click does nothing. The row goes once you mark the task **Done** there, or when Claude closes it.

- **Over budget** (only while the [Hard fuel stop](help:fuel-stop) is on): a session CodeWorks held or stopped because a usage ceiling you set was reached. Where: the session and its project (one row per account when the ceiling is the account's). The time counts from when it was paused. A click opens that session's Up next window, which has the Raise buttons. The row goes when you raise the ceiling or the 5-hour window resets. If the session is no longer running in CodeWorks, the row says so; raise the ceiling from the pill in the top bar.
- **Risky command held** (only while [Risk-tiered approvals](help:risk-approvals) is on): a command a session wants to run that is held for your typed approval. Its text says the word to type and the command. The time counts from when it was held. A click opens that session's Conversation window, where the card with the typed box is. The row goes when you approve or refuse it, or when nobody answered in time (the command is then refused). The [New-package check](help:package-check) puts its held commands on the same kind of row ("Type new-package to let it add packages: …").
- **Console job**: a developer console job a session asked to do, waiting for your approval (see [Dev Console window](help:devconsole)). Where: the session and its project. The time counts from when the session asked ("waiting 3 min"). A click opens that session's Conversation window, where the job's card has **Approve** and **Decline**; the row goes once you answer it. A console row has no X: approving or declining settles it, and **Clear all** leaves it. If the session is no longer running in CodeWorks, the row says "Its session is no longer running in CodeWorks." and a click does nothing. The session's worksheet tab flashes while the job waits, as it does for a question.
- **Handoff request** (only while the [Handoff Desk](help:handoffdesk) is on): a request a session made for another project, waiting for your Send. Where: the project it is for. It shows the project it came from and its title (the prompt stays in the Desk). The time counts from when the session made it. A click opens the Handoff Desk window in the worksheet in front; with no worksheet open, the row says so and a click does nothing. The row goes once you send or dismiss the request, or after 7 days when it expires.

**The times**

- "waiting 6 min", "waiting 2 h 10 min": how long it has waited.
- "waiting at least …" (steps and plan items): a file has no time for each item, so CodeWorks counts from the file's last change before it first saw the item there. The tooltip says both times, for example "CodeWorks first saw it in PLAN.md at 2:50 PM. PLAN.md had last changed at 12:50 PM, so it has waited at least since then." That time is kept while the item stays unticked, through CodeWorks restarts, and for a day after the item drops out of the list (its session ended, its file couldn't be read for a moment), so it comes back with its old time; after a day away it counts afresh; a file dated in the future counts from the moment CodeWorks first saw it.

## Tips and limits

- The list asks CodeWorks for its rows when Home opens, every 30 seconds, when you press Refresh, when an Ask AI answer comes in or is accepted, when a Waiting On You task is added, done or reopened, when an error comes back or is marked, and when the Projects card changes (a PLAN.md ticked, for example). While CodeWorks is minimised or behind another browser tab it asks nothing; when it shows again it asks once straight away, if anything called for an ask meanwhile. An answer you see in the Ask AI window leaves the list at once in the same CodeWorks window, and within 30 seconds on your other devices.
- An answer counts as seen once the Ask AI window has shown it while it was really in front of you: CodeWorks in front on your screen, the Sessions page open (not Home or another page) on that session's worksheet, and the window itself showing. A minimized CodeWorks, one behind another program, the Sessions page while you are on Home, or another worksheet in front doesn't count. A newer answer to the same question, after **Dig deeper** or **Edit & resubmit**, is listed again until you see it.
- Answers Claude gave before CodeWorks started keeping the "seen" mark (2:06 AM on October 16, 2026) count as seen, so they aren't listed; only answers after that wait for you to see them.
- Clear and Bring back are the one thing here that changes anything, and it changes only what the card shows (the cleared list CodeWorks keeps), never a file, a checklist or an answer. Other devices pick a clear up within 30 seconds. The count beside **Needs you**, and the **need you** number in At a glance, count only what isn't cleared.
- Up to 50 rows of each kind are listed, the longest waiting first.
- Left out: [test sessions](help:glossary#test-session) and their test project, sessions you hid on Home (a hidden folder hides sessions only; the project's own checklist steps, plan items and errors still show), and sessions that have ended (an ended session's answers and steps return when it runs again).


- Files are read carefully: CodeWorks never opens a plan or checklist that is a link itself or a second name for a file elsewhere (a hard link: any such file is skipped), and takes a project's plan only from inside that project's own folder (never through a linked folder, such as a project's `docs` folder that is a link).
- Nothing here changes a file: no step or item is ticked, no answer accepted, no error marked, no task marked done. The only marks are Clear's (what the card hides) and the Ask AI window's "seen", kept in the session's Ask AI list.

## Related

- [The Home page](help:home)
- [Ask AI window](help:askclaude)
- [To-do & plan window](help:todo)
- [Error inbox](help:errors)
- [Waiting On You window](help:waitingonyou)
