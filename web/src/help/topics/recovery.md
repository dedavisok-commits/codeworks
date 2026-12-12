---
id: recovery
title: Whole-box recovery
kind: feature
feature: recovery
covers:
  - server/src/features/recovery/
  - web/src/features/recovery/
keywords: recovery, recover, reboot, restart, crash, power cut, lost sessions, vanished, resume all, resume selected, what was running, cost of resuming, tokens to re-read, cold cache, stagger, one after another, stop, not now, after the server restarts
stamp: 5000eeefacc6
---
# Whole-box recovery

After a reboot, a power cut or a crash of tmux (the program that keeps your sessions alive), several sessions can disappear together. This puts the answer to "what was running, and what do I get back?" in one card on [Home](help:home): every session that was lost, what it was doing, how big its conversation is, and what resuming it would cost. You tick the ones you want, or press **Resume all**, read what will happen, and confirm. Nothing resumes by itself.

## How to open it

It shows by itself, as a card at the top of the [Home page](help:home), whenever sessions were lost with their tmux session and have not been resumed or cleared. When nothing is waiting there is no card. The switch is in Settings › **Features**, under **Server** (Whole-box recovery); it starts on in both editions.

## Walkthrough

1. **See what was lost.** The card appears by itself and goes by itself once the list is empty. The card says how many sessions, and why: the server restarted, or tmux stopped listing them (which may be a crash or tmux stopped by hand). After a restart it also gives the date and time the server started.
2. **Read each row.** The session's name and project, when it was last active, what it was doing when it was lost, the size of its conversation file (or **size unknown**) and about how many tokens (the units Claude reads in) its first request would send again (or **tokens unknown**), and notes: a session already running in the same folder, a helper that Claude opened, or **no saved conversation** (that one cannot be resumed).
3. **Read the cost line.** It adds up what the ticked sessions (or all of them, when none is ticked) would re-read, and shows your use now for each Claude account by the name you gave it: its 5-hour window, or its weekly one when there is no live 5-hour reading (a window that has already reset is not shown). The conversations' cache is probably cold after this long, so all of it is read again once. It is the reading only, not the work Claude then does.
4. **Pick.** Tick some sessions and press **Resume selected**, or press **Resume all**. Resume all leaves out helpers and sessions with no saved conversation. At most 50 sessions start at a time: with more, the button says **first 50 of** the number, the window says how many stay on the list, and you press it again once those have started.
5. **Confirm.** A window says exactly what will happen: which sessions, one after another about 15 seconds apart, each with the model, mode, folder and account it was launched with. Press **Resume** to go on, or **Cancel**.
6. **Watch it go.** A row shows **waiting** until its turn, then **starting**. A session that starts leaves the card (it is running again, with its own tab), and once every one has started the card goes, since nothing is left on it. A row that **failed**, was **stopped**, or was **skipped** while still lost (for example, no saved folder) stays on the card with its state and why. **Stop** ends the rest after the one being started.
7. **Or let go.** **Not these** (with some ticked) or **Not now, clear the list** takes sessions off the card. They stay in History and Resume still works there.

## What each part does

- **Resume selected / Resume all**: starts the sessions one after another, not all in the same second. Each start is the ordinary resume of its saved launch settings, with the same checks any start has (the folder must still be usable, the account signed in, the launch parts of features that are on).
- **Stop**: ends the batch after the session being started. The ones already started keep running.
- **Not these / Not now**: clears the lost marker for those sessions; it asks nothing of Claude.
- **Got it** on the "sessions vanished" alert in the top bar clears the alert only. The card stays until you resume or clear.

## Tips and limits

- There is no Resume button on a row: tick the boxes and use **Resume selected**, or use **Resume all**.
- If you turn Whole-box recovery off while a recovery runs, it stops before the next session starts.
- A session lost more than a day before CodeWorks looked is still listed for a day after the loss; after that CodeWorks forgets it (History still has it).
- Only you can resume, stop or clear from the card; a Claude session cannot.
- It never lists always-on background sessions or hidden sessions (turn on Show hidden to see those). Helpers are listed but not ticked by Resume all.
- Older losses from before this feature have no kept status: the card says **unknown** and invents nothing.
- If you end a session yourself with End, it is not lost and not listed.
- A session that comes back in tmux by itself (the same tmux session) is linked back and leaves the card.
- Before you resume, make sure the conversation is not still running somewhere else, or two Claudes could work on one conversation.
- A CodeWorks restart (a deploy) is the same kind of event: sessions CodeWorks started keep running in tmux and are not lost by it.
- Not built: resuming by itself after a boot (it would spend usage without you), a warning when a batch would pass a fuel-stop ceiling, and the SessionStart cost report after a resume. Whether your backup covers CodeWorks' own data folder is not checked here: ask whoever looks after the backups.

### Assumptions this was built on

- A session lost together with tmux is one that tmux stopped listing at two checks in a row; that is what marks it lost.
- The size and tokens come from the end of the conversation file (its last reply's input side); a file that does not say shows "unknown" for that half (for example "1.8 MB, tokens unknown" for a session lost before Claude's first reply).
- A "restart" is told from a tmux-only loss by the server's uptime: a loss within 20 minutes after the server started counts as a reboot.

## Related

- [The Home page](help:home)
- [Sessions and worksheet tabs](help:sessions)
- [The top bar](help:top-bar)
- [Sleep and wake](help:sleep)
- [Features and switches](help:features)
