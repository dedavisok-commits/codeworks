---
id: upnext
title: Up next window
kind: window
covers:
  - web/src/win/parts/UpNext.tsx
  - web/src/win/parts/upNext.ts
  - server/src/services/upNext.ts
  - server/src/routes/upNext.ts
  - server/src/lib/legacyOwnerFields.ts
  - server/src/services/typing.ts
  - web/src/win/views/upnext.tsx
slots: upnext.section
keywords: up next, queue, job queue, line up, lined up, next job, jobs, later, after this, wait, waits, set time, schedule, 5-hour limit, limit reset, reset, usage credits, pause, reorder, move up, move down, sent, didn't send, try again
screenshots: v2-upnext-step-box.png, v2-upnext-step-time.png, v2-upnext-step-list.png, v2-upnext-step-sent.png
stamp: accf56221d57
---
# Up next window

Line up jobs for one session while it works. Each job waits until the session is free, then CodeWorks sends it through the normal Send, one at a time and in order, and marks it "Sent 2:05 PM". Until a job goes you can edit it, move it up or down, pause it or delete it, and a job can wait for a set time or for your 5-hour limit to reset.

## How to open it

- On the **Sessions** tab, click **Add window** in the ribbon and pick **Up next**. It floats in front; drag it by its navy header to dock it.
- Or switch any window to it: click the window's name in its header and pick **Up next**.
- Each session has its own list. The Up next window on a session's worksheet shows that session's jobs.

## Walkthrough

1. Type the job in the box ("Line up a job for Claude… (Enter adds · Shift+Enter new line)"), exactly as you would type it in the Conversation window.

   ![1: the job typed in the box; 2: the Goes line, set to as soon as the session is free; 3: the Add button](shot:v2-upnext-step-box.png)

2. Under the box, **Goes** says when it may go:
   - **as soon as the session is free** (the usual);
   - **at a set time**: a date and time field appears; the job won't go before then (at most 7 days ahead);
   - **after the 5-hour limit resets**: shows the reset time CodeWorks last read, like "(3:30 PM)". The job goes a minute after that reset, when a fresh 5-hour window starts. It waits only for the 5-hour limit: if your weekly limit is used up, the job still goes after the 5-hour reset and runs on usage credits. Greyed out as "(not known yet)" until CodeWorks has read your limits (it reads them while a session works), and as "(your plan has no 5-hour limit)" when your plan has only a weekly limit; pick a time instead.

   ![2: with at a set time chosen, a date and time field appears next to Goes](shot:v2-upnext-step-time.png)

3. Press Enter or click **Add**. The job joins the end of the list, numbered in the order the jobs go (1., 2., 3. …), with its id (**j1**, **j2** …) and "Added 10:42 AM".
4. The bold line above the list says why the next job is waiting, or "Ready: the next job goes within a few seconds."

   ![3: each job in the list, numbered in the order it goes, with its id (j2, j3) and when it was added; 4: the bold line above the list, which says why the next job is waiting (here, j2 was set for a later time, so the jobs behind it wait too)](shot:v2-upnext-step-list.png)

5. Once the session is free, CodeWorks pastes the job into Claude's input line and presses Enter, just as Send does. The job moves into "Show sent (n)" with "Sent 2:05 PM", and the Conversation window shows it as your message.

   ![5: once the job went, it moved into the Show sent list (opened here, so its button reads Hide sent (1)), with the time it was sent](shot:v2-upnext-step-sent.png)

6. The next job waits for the turn that job started to really end, and for the session to be free again.

## When a job goes

A job goes only when all of these are true. CodeWorks checks them in this order, and the line above the list names the first one that isn't:

- **No job is stuck**: a job that didn't send holds the rest. "j2 didn't send. Try it again or delete it; nothing else goes until then." (See "A job that didn't send" below.) If every job left is paused: "Every job left is paused." If the session ended while they waited: "The session ended, so its jobs were paused …" (see "When the session ends" below).
- **The session is running**: "This session isn't running. Jobs wait here and go when it runs again." (This shows for a job you lined up or resumed after the session ended.)
- **Its set time or the reset has come**: "j2 waits until 6:00 PM." or "j2 waits for your 5-hour limit to reset (goes after 3:31 PM)." If the newest reading still shows the 5-hour limit used up with a later reset, it waits for that one too.
- **Over budget** (only while the [Hard fuel stop](help:fuel-stop) is on): when a ceiling you set on your 5-hour usage has been reached, no job goes. "j2 waits: over budget. Your 5-hour limit is at 91%; your ceiling is 90%. It goes after 3:30 PM, when the window resets, or sooner if you raise the ceiling." Raise is in the Fuel stop section of this window, on the top bar's pill and on the Needs you row. The hold lifts by itself when the window resets.
- **The last turn didn't end with an error**: when Claude's last turn stopped on an error while CodeWorks' newest reading shows your 5-hour limit used up, every job waits for that limit to reset ("j2 waits for your 5-hour limit to reset (goes after 3:31 PM)."), not only one set to wait for it, since typed now it would only hit the same limit. After any other error (an API error, say), the jobs wait until you send something yourself: "j2 waits: Claude's last turn ended with an error, so it would likely fail the same way. Send something yourself when it's fixed; the jobs carry on after that." Your own message starts a new turn, and that ends this wait.
- **The session isn't handing off**: once you've pressed Handoff (asked for the handoff, or it has been written), the session's jobs wait for the new session: "Handed off: start the new session first. This session has written its handoff, so its jobs wait; they move to the new session when you start it from the handoff." After you've started the new session from it: "Handed off: this session's work carries on in the new session, so nothing more is typed here by itself." A handoff asked for or written that nobody started from stops holding a day later. With **Continue here, fresh** (the Handoff button's default) the jobs wait only until the session has been cleared and carries on: from then on they go as usual in the same session, with nothing moved. If the fresh start doesn't happen (you carried on in the session, say), nothing is held either: you are working in that session, so the usual rules below decide. And if the Handoff request itself never got to Claude (CodeWorks was busy typing there, say), the handoff is forgotten straight away, so no job waits for it.
- **CodeWorks can hear the session**: everything CodeWorks knows about when a turn ends comes from Claude Code's hooks and the bridge. While this session's own hooks or bridge have gone quiet (as the title bar's "Can CodeWorks hear Claude?" alert flags it), nothing goes: "Waiting: CodeWorks can't hear this session properly (No hooks for 4 min while the bridge keeps calling), so it can't tell when its turn ends. Jobs go once it hears it again (see Settings › Claude Code hooks)." Only this session's own signals count. Calls refused for a wrong key don't hold any list: any program on the box can make them without CodeWorks' key, so they could otherwise hold every list for as long as they kept coming.
- **A new session has been heard**: a session just started (or resumed, or started from a handoff) waits until CodeWorks has heard both its hooks and its bridge: "Waiting to hear from this new session: CodeWorks hasn't heard its hooks and its bridge since it started, so it can't yet tell when a turn ends." That normally takes a few seconds (the bridge checks in every 15 seconds while Claude is idle).
- **No question is on screen**: no question card, permission prompt or other choice in the terminal. "Waiting: Claude is asking you something. Answer it first." A job never answers or closes a question; it only waits.
- **Claude's turn has ended**: "Waiting for Claude's turn to end." Whoever started the turn (you, a job, or an Ask AI question), a moment when Claude seems to stop but is sent straight back (to update its checklist, or to answer an open Ask AI question) doesn't count. A turn has ended when Claude stopped and then:
  - the bridge's end-of-turn report came (it comes once the turn is really over, so this is the quick way), or
  - nothing at all came from the session for a minute. That covers a turn that ends without the report: you pressed Esc, or it stopped on an API error or your usage limit. After Esc, Claude Code says it is waiting for your input about a minute later, and that counts as Claude stopping. The terminal is still checked last, so if Claude was sent back and is thinking quietly, its working line keeps the job waiting.

  Until then: "Waiting for Claude's turn to end: CodeWorks hasn't seen the end of the turn that began at 2:02 PM. A turn ends with the bridge's end-of-turn report, or a minute after Claude stops with nothing more from the session (Claude has stopped: that minute is up at 2:05 PM). If it looks stuck, send Claude a message yourself (the end of that turn counts), or restart or resume the session." A turn from another day shows its date ("began on Oct 15 at 10:00 AM"). A session that is started again (Resume, Restart with Bypass, or a Resume after a crash) runs no turn yet, so a turn left open by the run before no longer holds. A turn that ended on an API error or the usage limit leaves the session marked failed, but its Claude is still at its prompt, so the session doesn't count as not running (see "The last turn didn't end with an error" above for what its jobs wait for). This holds through a CodeWorks restart too.
- **The job sent before it has finished**: "Waiting for the job just sent to finish (at most until 2:10 PM, then only once Claude isn't working)." A job that starts no turn (a /command) has no report of its own, so after 10 minutes the next job may go, still only once every other check here passes.
- **Nothing was typed there in the last minute**: keys or clicks in the Terminal window, typing in the Conversation window's message box, a Send, an answer to a question card, or a file from the phone typed into the terminal. "Waiting: you typed in this session in the last minute (goes after 2:06 PM at the earliest)." Moving the mouse over the terminal or scrolling it doesn't count (the wheel, a swipe on a tablet, the Page up, Page down and Bottom keys of its touch strip, or the PgUp, PgDn and Ctrl+End keys pressed on their own), and neither do the terminal's own automatic answers to Claude Code (its replies to "what are you?" and "where is the cursor?" questions), which look like keystrokes but aren't. A request CodeWorks wrote itself, such as the Handoff button's, still counts here for this wait. So do typing in the message box (a draft) and a click in the Terminal window, though neither counts as you carrying on in the session (they don't stop a [Handoff](help:handoff)'s fresh start, and don't make it the session **Continue last** reopens): only keys, a Send, an answer or a file from the phone do.
- **The step checklist is all ticked** (the To-do & plan window's list): "Waiting: the step checklist has 2 unticked steps." When one of those steps is yours (its Who line names you), the line names it: "Waiting on you: the checklist step "Test the build on the phone" is yours (Who: your name), and Claude can't tick it. Do it and tell Claude in the Conversation window; once Claude ticks it, the jobs go."
- **The terminal shows Claude is free**: CodeWorks looks at the terminal last. While Claude's working line ("esc to interrupt") shows: "Waiting for Claude's turn to end." If something is left unsent in Claude's input line, the job won't be added to it: "Waiting: there's unsent text in Claude's input line (Terminal window). Send or clear it there." If the input line isn't on screen at all: "Waiting: Claude's input line isn't showing in the terminal."

While CodeWorks is typing a job (or something else is typing in that session), the line says "CodeWorks is typing in this session right now."

CodeWorks looks every 5 seconds. A job that waits for a time holds the jobs after it too: they go in order.

## What each part does

### The top

- The job box and **Add**.
- **Goes**: as soon as the session is free, at a set time, or after the 5-hour limit resets (see the walkthrough).
- The hint: "Jobs go one at a time through the normal Send once the session is free: its turn has ended, no question is on screen, nothing was typed there for a minute, and its checklist is all ticked."
- Red text under the box: why the job couldn't be added (no time picked, a time already past or more than 7 days ahead, the 5-hour reset not known yet, 50 jobs already waiting).

### Each job still to go

- Its place (1., 2. …), its id, **Paused** or **Didn't send** or **Sending…**, what it waits for ("Waits until 6:00 PM", "Waits for the 5-hour limit to reset (3:30 PM)") and "Added …".
- **↑** and **↓**: move it one place sooner or later.
- **Pause** ("Hold it back: the jobs after it go first") and **Resume** ("Let it go again in its place"). A paused job keeps its place; the next job that isn't paused goes instead.
- **Edit**: change the text and when it goes, then **Save** (or Enter). Esc or **Cancel** leaves it as it was.
- **Delete**: takes it off the list.

### A job that didn't send

If the job's text reached Claude's input line but didn't go (Claude opened a question at that moment, say), it is marked **Didn't send**, with "It's in Claude's input line but didn't send …". Nothing else goes until you deal with it: look at the Terminal window, send or clear the text there, then click **Try again** (it goes back in its place) or **Delete**.

If CodeWorks restarted while typing a job, that job is marked the same way ("CodeWorks restarted while typing this job, so it may or may not have gone. …"), and it is never typed again by itself. This happens even if the session has stopped since, so you can still Delete it.

### When the session ends

[Park the fleet](help:park) lines up one request per session at the front of its list (marked as Park's own, and not held by unticked checklist steps); it still waits for the turn to end and for nobody to be typing. While it waits, the other jobs in that list are held (shown as paused, because the session was parked) and go again once the session has been brought back (a job held this way shows "Held by Park the fleet. Press Resume to let it go."). A session that Bring back had to start again keeps those jobs paused, as for any session that ended: press Resume on each you still want. A job you add while its session is parked is held the same way.

A session that is **asleep** ([Sleep and wake](help:sleep), when you have turned it on) has not ended: its jobs stay as they were and none is paused. A job that you line up from your own browser while it sleeps wakes the session first, and the job goes once Claude is ready. A job that anything else wrote does not wake it: the session says a job is waiting, and you press Wake. Wake re-reads the whole conversation once, which uses some usage.

Jobs still waiting when the session ends (it was closed, crashed or its terminal went away) are paused (every job you let go before CodeWorks saw the end, even one lined up a moment before a crash), and each says "Paused: the session ended. Press Resume to send it once the session runs." So when you resume that conversation later, even days later, none of its old jobs is typed into it by itself. Press **Resume** on each job you still want: it goes once the session runs and is free. A job you line up, resume or try again while the session isn't running is your go-ahead, so it goes when the session runs again. A /clear doesn't count as an end: the list carries on in the cleared session. Nor does **Restart with Bypass allowed**: it relaunches the same session with the same checklist, so its jobs stay as they were, even after a /clear (they wait a few seconds until the restarted session has been heard). Resuming a conversation that really ended still leaves its old jobs paused.

### Sent jobs

"Show sent (n)" / "Hide sent (n)": the jobs that went, newest first, each with "Sent 2:05 PM", **Copy** and a delete button. The last 100 are kept.

## Tips and limits

- **Dependency updates and Repeating jobs.** Two sections below the list come from features you can switch on and off: [Dependency updates](help:dep-updates) (outdated packages, planned and updated one at a time on your typed go) and [Repeating jobs](help:repeats) (a message sent again on a schedule into a new session).
- **Up next or Ask AI?** A job here goes as a normal message once the session is free. A question you want answered mid-task goes in the [Ask AI window](help:askclaude).


- **Sessions CodeWorks didn't start** have no list: "Up next works in sessions CodeWorks started. This one was started outside CodeWorks: use Home › Bring into CodeWorks to line up jobs for it here."
- A session that ends keeps its jobs, paused (see "When the session ends" above).
- **Two Claude accounts**: "after the 5-hour limit resets" and the hold after a turn that stopped on a used-up limit follow the limit of the account that session runs on. A job in a claude2 session waits for claude2's reset, not Main's. A job that waits for the reset follows the account its session is on now: if you move the session to the other account ([Claude accounts](help:accounts)), the job stops waiting for the old account's reset and goes as soon as the session is free, unless the account it is on now has its 5-hour limit used up, and then it waits for that account's reset.
- **Your jobs are yours.** A job you lined up from your own browser (or that a feature lined up on your press, such as Park the fleet's request) can be edited, paused, resumed, tried again, moved or deleted only from your own browser. A Claude session that tries is refused: "Only you can change a job you lined up, in the Up next window, from your browser." So is any call CodeWorks can't prove came from your browser. Sessions can still line up jobs of their own and change those.
- The list is kept in CodeWorks' own private folder (`up-next` in its state folder, `~/.local/state/codeworks`), not in the project. Claude sessions write in the project's `.codeworks` folder, so a list kept there could be changed by a session, and CodeWorks would then type that text as if you had sent it. The list stays through /clear, Resume and a CodeWorks restart. Lists from before this change (`.codeworks/next-<id>.json` in the project) are never read; line those jobs up again.
- A checklist step that waits on you (Who: your name) is still unticked, so it holds the jobs too, and the line above the list names it: do it and tell Claude, who then ticks it.
- Control characters in a job (invisible keys such as Esc) are dropped when you add or edit it, so a job can only ever type its own text.
- **Handing off to a new session** ([Handoff](help:handoff)), the older way (with **Continue here, fresh** the same session carries on, so no job moves): when you start the new session from the old one's handoff, the old session's jobs that haven't gone move to the new session's list, in their order, with their pause and what they wait for. A job that didn't send goes across still marked **Didn't send** ("Moved here by the handoff. In the session it came from: …"), so the jobs behind it wait in the new list too until you look at it and click **Try again** or **Delete**. Sent jobs, and a job being typed at that moment, stay with the old session. If the new list hasn't room for them all (50 can wait at once), the rest stay with the old session, and once the new session has started, New session tells you how many stayed behind and why (no room, the move couldn't be saved, or one began to go at that moment).
- **Hold its queue** (the [Fuel forecast](help:fuel-forecast) pill's card): pauses every waiting job of the session at once, as the Pause button does one by one. Press **Resume** on a job to let it go again.
- **Requests from the Temp space list**: **Clean up** there lines its request up in this list ([Temp space gauge, list and Temp cleanup](help:temp-space)). It goes in front of your other jobs and waits for everything above except the step checklist: a session mid-way through its steps can still clear its temp files. It names that session's own folders, so a handoff drops it rather than carry it over, and CodeWorks drops it, rather than type it, if it has waited over a day or no longer fits the session.

## Related

- [Conversation window](help:conversation)
- [Ask AI window](help:askclaude)
- [To-do & plan](help:todo)
- [Terminal window](help:terminal)
- [Top bar](help:top-bar) (the usage limits)
- [Security scan](help:security-scan) (its patch requests go into a session's Up next)
