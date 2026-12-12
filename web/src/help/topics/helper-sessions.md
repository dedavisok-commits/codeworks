---
id: helper-sessions
title: Helper sessions
kind: feature
covers:
  - web/src/win/parts/HelperTag.tsx
  - server/src/services/helperEnd.ts
  - server/src/services/idleHolds.ts
keywords: helper of, helper session, helper sessions, sessions claude opened, whose session is this, mine or claude's, closed when done, closed by codeworks, idle sessions, kept, helper tab
screenshots: v2-helper-sessions-row.png, v2-helper-sessions-running.png
stamp: 904c60474493
---
# Helper sessions

A helper session is a whole session that a Claude session opened through CodeWorks, not one you started. CodeWorks marks it so you can tell what is yours from what is Claude's, and closes it once it has finished, so finished sessions don't sit idle holding memory.

## How to open it

There is nothing to open: it works by itself. Helpers show on the [Home page](help:home) and on their [worksheet tab](help:sessions).

## Walkthrough

1. **Claude opens a session.** It shows on Home with **helper of cw-myapp-1** beside its name, where cw-myapp-1 is the session that opened it. Its worksheet tab, if you open it, says **· helper**.

   ![1: the Sessions card: a helper with its label boxed in pink, and a session of yours with no label (rows of a test project)](shot:v2-helper-sessions-row.png)
2. **It does its job.** Open it any time to watch. Looking at it doesn't make it yours, though it stays open as long as its Terminal window shows on one of your screens.
3. **It finishes.** Once its Claude has ended a turn and nothing has happened in it for 10 minutes, CodeWorks closes it the way the End button does.
4. **CodeWorks says so.** There are no pop-ups: its row in the Sessions card says **Ended · closed when done**, the Running now card lists it under **Closed in the last day, finished**, and its [Timeline](help:timeline) has a line for it.

   ![4: the Running now card: a helper's label, and the line under the cards listing the helpers CodeWorks closed, both boxed in pink (rows of a test project)](shot:v2-helper-sessions-running.png)
5. **Its work is still there.** It stays in History, and **Resume** reopens it.

## What each part does

- **helper of cw-myapp-1**: a Claude session opened this one. It shows in the Sessions card, Running now, Needs you and on session cards. Point at it for what CodeWorks will do with the session.
- **helper of cw-myapp-1, kept**: it was opened by Claude, and it has become yours, so CodeWorks will never close it.
- **helper of repeat Weekly check**: a [repeating job](help:repeats) opened this one for one of its runs. It closes like any helper, once it has reported back and sat idle.
- **· helper** on a worksheet tab: the short form, gone once the session is yours.
- **Ended · closed when done**: CodeWorks closed it as finished.
- **Closed in the last day, finished** under Running now: the helpers CodeWorks closed in the last 24 hours.

## Tips and limits

### What keeps a helper open

CodeWorks leaves a helper open while any of these is true, and it reads the session's screen last, so a working session is never taken for an idle one:

- Claude is working, a question or permission is waiting, or its last turn failed.
- It has a subagent, a background command, a scheduled wake-up or a helper session of its own still at work.
- It has an open item in Waiting On You, an Ask AI question not yet answered, a console job, or a job lined up in Up next.
- Its Terminal window shows on a screen, or there is unsent text in its input line.
- A handoff is under way in it.
- Its Claude hasn't finished a turn yet. A helper that was opened and never given anything to do stays until you end it.

If CodeWorks can't check one of these, the helper stays open.

These checks are shared: [Sleep and wake](help:sleep) asks the very same questions before it puts one of your own sessions to sleep (a pin and a few more are added there). Helpers themselves are never put to sleep; they close by the rule above.

### What makes a helper yours

A helper becomes yours for good when you type in it (Terminal window, Conversation window or the phone), answer a question in it, ask it something in Ask AI, line up a job for it, rename it, restart it or move it to the other account, reopen it with Resume, or attach a real terminal to it over SSH. Only looking at it, or writing a draft you don't send, doesn't make it yours, though a draft holds the 10 minutes back.

### What is never closed

Your own sessions and anything started outside CodeWorks. If CodeWorks can't tell who started a session, it counts as yours. Closing a tab still never ends a session.

## Related

- [The Home page](help:home)
- [Sessions and worksheet tabs](help:sessions)
- History
- [Helper session](help:glossary#helper-session)
