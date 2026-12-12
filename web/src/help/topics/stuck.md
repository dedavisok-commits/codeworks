---
id: stuck
title: When a session may be stuck
kind: feature
covers:
  - web/src/win/parts/StuckAlerts.tsx
  - web/src/win/parts/stuck.ts
  - server/src/services/stuck.ts
  - server/src/routes/stuck.ts
  - server/src/lib/promptAtlas.ts
keywords: may be stuck, stuck, stalled, hung, hang, frozen, going round in circles, loop, quiet, silent, nothing from claude, same command failed, failed 3 times, api error, retrying, overloaded, past its estimate, 3 times its estimate, over estimate, stop claude, not stuck, tab mark, warning sign
screenshots: v2-stuck-step-alert.png, v2-stuck-step-box.png
stamp: 190877e6a0bf
---
# When a session may be stuck

With several sessions working, one that has hung or is going round in circles looks just like one working hard. CodeWorks watches every working session for five signs of a stall and tells you in the [top bar](help:top-bar) when it sees one, with a small mark on that session's worksheet tab. It only ever tells you: it never stops, answers or changes a session by itself.

## How to open it

- It comes to you: a flashing red **…: may be stuck** (or **N sessions may be stuck**) button in the top bar while a working session shows a sign.
- The session's worksheet tab shows a small **⚠** after its name at the same time ([Sessions and worksheet tabs](help:sessions)).
- With **Browser notifications** on in [Settings](help:settings) (and notifications allowed for CodeWorks in the browser), a desktop notification titled "CodeWorks: a session may be stuck" comes once for each new sign, with the session's name and what was seen.

## Walkthrough

1. **See the alert.** For example "myapp-2: may be stuck". Point at it for every session and what was seen, with the time it started.

   ![1: the alert in the top bar, shown here with a made-up sign](shot:v2-stuck-step-alert.png)
2. **Click it.** A box lists each session with its signs, such as "Nothing from Claude for 17 min, and no command running (since 2:05 AM)".

   ![2: the box that opens, with the signs and when each started; 3: Open; 4: Stop Claude; 5: Not stuck](shot:v2-stuck-step-box.png)
3. **Look at the session**: **Open** takes you to its worksheet, where the Terminal and Conversation windows show what Claude is doing.
4. **Stop it if it really is stuck**: **Stop Claude** sends Esc, the same as **Stop Claude** in the menu bar. Claude stops what it is doing and waits for your next message; the session keeps running. "Esc sent" shows beside the buttons.
5. **Or say it's fine**: **Not stuck** hides what is shown now for that session, on every device, until CodeWorks sees a new sign (a long build you know about, say).

## What each part does

The signs, each only while the session is working (not while it is idle, waiting for your answer, or ended; the "stopped at a screen" sign also covers a session still at its first-run screens):

- **Nothing from Claude for 15 min, and no command running**: no step, reply or tool call has been heard from the session for 15 minutes, and no command it started is still running. A helper started with the Agent tool doesn't count as a command, since its own steps are heard too; a long command that is still running doesn't count as quiet.
- **The same command failed 3 times in a row: …**: the same command (or the same call of another tool, with the same input) failed three times with nothing finishing well in between. A helper's run counts on its own and says "A helper: …". A failure because you pressed Esc doesn't count, and neither does a command auto mode refused (it never ran: it isn't "still running" and isn't a failure), and a new message from you starts the count again.
- **An API error, retrying, has sat on its screen for …**: Claude Code's "API Error … Retrying in … (attempt …)" line has stayed at the bottom of the session's screen for a minute, with nothing heard from Claude since. CodeWorks only looks at the screen of a session that has been silent for half a minute, and only reads it.
- **Claude Code stopped at a screen CodeWorks doesn't know, … / Claude Code is waiting at: …**: the bottom of the session's screen is a dialog waiting for an answer (it ends in a hint such as "Esc to cancel" or "Enter to confirm", or in a marked option list, and Claude's input box is gone) and nothing but you can answer it, and it has sat there for a minute with nothing heard from Claude (a hook arriving meanwhile only restarts the minute; the screen is looked at again first, so an answered dialog never raises it). This is the one sign that also shows for an idle session: one CodeWorks started in the last 10 minutes that has not been heard from at all is still at the first-run screens before Claude Code's first hook (the Bypass Permissions warning, the text style screen where nothing presses Enter for you, login), which nothing else can tell of. A session that has been heard from and sits idle never gets it. CodeWorks keeps a checked-in list of the screens Claude Code can stop at, the [prompt atlas](help:glossary#prompt-atlas): the ones with their own card (a permission prompt, Claude's own question, the folder-trust question) are never reported here; the ones it lists as notices (today the Bypass Permissions mode warning, and an MCP connector asking for input) are named; any other dialog is "a screen CodeWorks doesn't know", so a new Claude Code release can't silently strand a session. The box has **Show the screen**, a copy of the bottom of the screen with anything that looks like a key taken out line by line, and **Open** (its worksheet, where its Terminal window is) to answer it there. If Claude Code also sent a notice of its own about it, the sign adds its type ("Claude Code also sent a "…" notice"). It only tells: CodeWorks presses nothing for it, and the copy of the screen is not saved anywhere. The one key CodeWorks presses by itself (Enter on the first-run text style screen) is the atlas's only such entry.
- **Step N has had … of work, 3 times its estimate of …: …**: the step being worked on in the session's [step checklist](help:todo) has had three times its ETA in working time (the same working time the To-do & plan window counts, so nights and waiting for you don't add to it). It never shows for a step whose Who line names you ("Who: your name", "your name picks, Claude applies"): such a step may be waiting on you, and a session chatting with you while it waits isn't Claude running over.

- **The tab mark (⚠)**: in the tab's own text colour. Your tab colours stay exactly as they are: it adds no background, flash or colour of its own. Pointing at the tab adds "May be stuck: …" to its tooltip.
- **Open** and **Stop Claude** are greyed out for a session that runs outside CodeWorks (in another terminal): open it from Home instead.

## Tips and limits

- CodeWorks looks every 30 seconds, so a sign can take up to half a minute to show or to go. A session that goes idle or asks you something drops off the alert at once.
- What it knows of a session's running commands it learns while it runs: after CodeWorks restarts, a session that hasn't sent anything since gets no "Nothing from Claude" sign until Claude's next step is heard (a command may have been running from before). The other signs still show.
- **Not stuck** lasts until CodeWorks restarts; a sign that comes back after that shows again.
- [Test sessions](help:glossary#test-session) never show it, and neither do sessions you hid on Home (CodeWorks doesn't even watch them for signs while they are hidden; [The Home page](help:home)).


## Related

- [The top bar](help:top-bar)
- [Sessions and worksheet tabs](help:sessions)
- [To-do & plan window](help:todo)
- [When CodeWorks can't hear Claude](help:hearing)
