---
id: park
title: Park the fleet
kind: feature
feature: park
covers:
  - server/src/features/park/
  - web/src/features/park/
keywords: park, park the fleet, bring back, before a deploy, before a reboot, going to bed, handoff, stop at a safe point, all sessions, commit on a branch, stragglers, skip, wrap up
stamp: 289cf1cd610c
---
# Park the fleet

One button before a deploy, a reboot or bed: every working session of yours is asked to stop at a safe point, write a handoff file and, only where it is safe, commit its unfinished work on a branch of its own. A second button, **Bring back**, resumes the sessions that ended and points each at its file. It is a request, not a force: nothing is cut off in the middle of a command.

## How to open it

A **Park the fleet** card on the [Home page](help:home), whenever there are sessions it could ask. The switch is in Settings › **Features**, under **Sessions and cost** (Park the fleet); it starts on in both editions and does nothing until you press a button.

## Walkthrough

1. **Press Park the fleet…** The card itself only counts (it runs nothing on your folders); pressing the button reads each folder's git state, once, and opens a sheet that lists the sessions it will ask, each with a tick, how many files changed in its folder (read only, nothing is touched) and whether it will be asked to commit. Below it, **Left alone** lists the sessions it will not ask and why.
2. **Read the line about usage.** Every session it asks spends a turn, and Bring back spends another.
3. **Press Park N sessions.** Each ticked session gets one request in its [Up next](help:upnext) list, at the front, and the other jobs waiting in that list are held (not deleted) so nothing else runs right after it. It goes in only when that session has finished its turn and nobody is typing, so a session in the middle of work simply waits its turn.
4. **Watch the card.** Each row shows waiting for its turn, parked, ended before it answered, or failed. A parked row says how big the handoff file is and when it was written (with the day, when it isn't today), or that none was found where it was asked to write it, so you can open it and judge. A file left from an earlier park of the same session, not written since this park asked, counts as none found, and Bring back then tells the session that no handoff was written.
5. **Deal with a straggler.** A request still waiting after 10 minutes is marked: it may be in a long command or waiting on a question. Wait, press **Skip** (the request comes off its list), or look at it by hand. CodeWorks never interrupts a running command.
6. **Deploy, reboot, go to bed.** The list is kept in CodeWorks' own database, so it survives a CodeWorks restart.
7. **Press Bring back.** Sessions that ended are resumed with the model, mode, folder and account they were launched with, about 10 seconds apart; a session still running just gets the message. Each gets its message first in its list, before anything else and whatever its checklist says, and is told to read its handoff file (or, if none was written, to check the checklist and the folder) and say where it is before it starts. Then the jobs that were held go again for a session that was still running. For a session Bring back had to resume or wake, they stay paused (shown as ended, as for any session that ended): press **Resume** on each one you still want in its [Up next](help:upnext) list. **Stop** ends the rest. **Clear the list** forgets it.

## What each part does

- **Park N sessions**: the request, in plain words: stop at a safe point, write the file, bring the checklist up to date, do not clear the session. It never asks the session to clear itself.
- **The commit request** is made only when the folder is a git repository and no other session works in it (switching branches would change the other session's files). Otherwise the request asks for the handoff only, and says what is uncommitted. Git is read for the first 40 sessions on the sheet; any after that say "Git was not checked for this one" and are asked for the handoff only. When git could not be read in time (git failed or took over 10 seconds), the sheet says CodeWorks could not read the folder's git state instead of calling it not a repository, and only a handoff is asked for. A commit is Claude's own act: CodeWorks cannot check it, only the file and the folder afterwards.
- **Left alone**: sessions waiting on your answer (a request would never reach them), helpers Claude opened, sessions with background work running (a subagent, a background command or a scheduled wake-up, which parking could cut off), sessions with a handoff under way or written and waiting for you, sleeping sessions, ones already parked. Always-on background sessions, test sessions and hidden sessions (unless Show hidden is on) are not listed at all.

## Tips and limits

- A session lost with its tmux session (a reboot) is left to [Whole-box recovery](help:recovery): resume it there, then press Bring back again.
- If CodeWorks restarts while sessions are being brought back, the rows that were still coming back show as parked, with the reason; press Bring back again.
- Skip and Clear wait while a Bring back runs.
- Only you can park, skip, bring back, stop or clear; a Claude session cannot.
- It spends usage: one turn per parked session and one per session brought back. If a ceiling of the [Hard fuel stop](help:fuel-stop) is reached, the request simply waits.
- A thin handoff or a skipped commit is possible: Claude decides. The card shows the file so you can check it.
- A Coordinator session with helpers still running is left alone, as it is for Restart and Sleep.
- A deploy does not end sessions (they live in tmux), but a restart in the middle of a turn can break a job being typed. Park first, and deploy when you say.
- Not built: a Needs you item for stragglers (the card says so instead), and a check that each handoff file is complete.

### Assumptions this was built on

- A parked session is one whose request was sent and whose turn then ended; the file's presence is shown separately and never assumed.
- Resuming the conversation is better than starting fresh from the file for Bring back. This was not tested per session.

## Related

- [Up next window](help:upnext)
- [Handoff to a fresh session](help:handoff)
- [Whole-box recovery](help:recovery)
- [The Home page](help:home)
