---
id: repeats
title: Repeating jobs
kind: feature
feature: repeats
covers:
  - server/src/features/repeats/
  - web/src/features/repeats/
keywords: repeating jobs, repeat, repeats, schedule, scheduled, every weekday, weekdays at 6am, cron, recurring, overnight, nightly, weekly check, security updates, run again, timer, token limit, skipped, missed, helper session, up next
stamp: 617a852e96aa
---
# Repeating jobs

A message you write once and CodeWorks sends again on a schedule, for example "every weekday at 6am, check for security updates and report". Each run opens a new Claude session in the project (a [helper session](help:helper-sessions)), stops it at a token limit you set, and closes it once it has reported back. The list shows the next time, the last run's result and what it cost. It runs on CodeWorks' own timer, so nothing is added to the server's cron or systemd, and it works with no browser open, as long as CodeWorks is running.

A repeating job is your standing word for that one message, sent each time without asking you. So only you can make one, from your own browser, and the screen shows exactly what will be sent and when before it is added.

## How to open it

- The switch is in Settings › **Features**, under **Sessions and cost** (Repeating jobs). It is on to start with; with no job added, nothing ever runs. Turning it off stops the timer at once and leaves the jobs saved.
- The jobs are the **Repeating jobs** section of the [Up next window](help:upnext). They belong to the project, so every session of that project shows the same list.

## Walkthrough

1. In the Up next window, find **Repeating jobs** and press **New repeating job**.
2. Give it a **Name**, pick **When** (type words like "weekdays at 6am" or a cron line such as `0 6 * * 1-5`, or pick one of the common times), write the **Message to send**, and set the model, the permission mode, the **Token limit per run** and the levels of your 5-hour window (50% to start with) and weekly window (90%) at or above which a run is skipped. Runs use the **Main** account.
3. Press **Preview what it will send**. The preview lists the next times and the full text, and warns you about any guard that will not act (below), which is your message with one line before it that tells the session this is a scheduled run and nobody is watching.
4. Tick the box saying you have read it, then press **Add this job**. If you change anything after the preview, the preview and the tick go away: you approve exactly what is added.
5. The job shows its next time. When a run happens, the job's line shows the result: **Running now**, **Done**, **Skipped** (with the reason), **Stopped at its limit**, **Missed** or **Failed**, and about how many tokens it used.
6. **Pause** holds a job (it comes back from its next due time when resumed; a time that passed is not run). **Delete** removes it and presses Escape in a run that is open; that session stays for you to end. Turning the feature off stops the timer and leaves runs already open alone: they finish on their own and close like any helper. When you turn it back on, a run whose session reported back and closed meanwhile is marked **Done**.

## What each part does

**The schedule.** Plain words or a cron line, read on the server's clock. At most once an hour: faster schedules are refused. The shift to and from daylight saving never makes a run vanish or double.

**A run.** A new session in the project, as a helper of the job ("helper of repeat Weekly check" on Home). It never types into, resumes or wakes a session that already exists. It starts without a restore point (a read-and-report job needs none), in the mode you picked: Manual, Accept edits or Plan, never Bypass. Manual means a tool that needs permission waits for you rather than doing something. The session closes about 10 minutes after it reports back, like any helper, and stays in History.

**Skipped, never stacked.** A run is skipped, with the reason on the job's line, while the job's last run is still open, while any other repeating job is running (one at a time), while the [Hard fuel stop](help:fuel-stop) is over its ceiling for the account, while the account's 5-hour window or its weekly window is at or above the job's level, and, for the [Security lane](help:security-lane)'s weekly pass, while the Security lane is off. **Two of these guards may do nothing for you:** a level is only checked when the account reports that window (some accounts report no 5-hour window at all, only the weekly one), and the Hard fuel stop is off unless you turned it on. The preview says so in each case (and, for a job in accept-edits mode, that nobody is there to look at its run and Claude may edit files without asking); with no readings, the token limit and the one-at-a-time rule are what hold. A time that passed while CodeWorks was not running, or while this feature was switched off, is marked **Missed** (the reason says which), not run late.

**The token limit.** CodeWorks counts the run's tokens from its transcript every 30 seconds. The count goes on after the session first reports back, until its pane closes. At the limit it presses Escape in the session (after checking the pane is still that job's helper, also after a /clear) and marks the run **Stopped at its limit**. The count includes cache reads and can miss usage that doesn't reach the transcript, so it is an estimate.

**When a run sticks.** Three failed runs in a row also pause a job. A run still open after 3 hours with no report is marked failed and the job pauses itself, since it may be waiting on a question; the session stays open for you.

**Limits.** At most 5 jobs per project and 20 in all, a message of at most 8,000 characters, and a token limit between 100,000 and 50,000,000. A job can't be made for a folder that holds a machine's session (an always-on desk or a test copy). The project folder is checked again before each run: if its real path is no longer the one you approved, the run doesn't start.

**Where it is kept.** In CodeWorks' own database, never in the project: a file in a project is writable by the project's sessions, which would let a session hand itself scheduled messages typed as you.

## Tips and limits

- **Usage.** Plan limits assume ordinary, individual use. Keep jobs few and small; the design allows no faster than hourly, one at a time. Whether heavy unattended use fits your plan has not been checked: if in doubt, ask Anthropic.
- **Read and report.** Write jobs that look and report. A run started with Accept edits can change files; say so in the message only if you mean it.
- **Not changed after adding.** To change a job's message or time, delete it and add a new one, so what you approved is always what runs.
- **Up next is separate.** Up next's jobs go into one running session in order; a repeating job opens a session of its own each time.
- **Not built yet.** The top-bar alert for a late job. A repeating job's session is a helper, so it has its own place in the [Finished work](help:finished) list only if it changed files. A run's result is on its job's line and in the session's [Timeline](help:timeline) as a "cw_repeat_done" moment.

## Related

- [Up next window](help:upnext)
- [Helper sessions](help:helper-sessions)
- [Hard fuel stop](help:fuel-stop)
- [Features and switches](help:features)
