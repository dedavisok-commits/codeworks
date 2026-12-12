---
id: session-programs
title: A session's programs
kind: feature
feature: session-programs
covers:
  - server/src/features/session-programs/
  - web/src/features/session-programs/
keywords: programs, processes, process tree, by session, stop a program, kill, force stop, runaway, infinite loop, spinning, silent, hung, cpu, memory, which session is using the cpu, busy, node 100%, signal
stamp: 1cc3bc4bbadb
---
# A session's programs

The box feels slow and `Top processes` shows `node` at 100% three times, but nothing says which session owns which. Pressing Stop Claude interrupts Claude, not a program Claude already started, so a loop it left behind keeps burning the processor. This shows the programs under each session's terminal, as a tree, and lets you press Stop on one. It is a switch in [Settings](help:settings) › Features, in the **Sessions and cost** group, on to start with.

## How to open it

It is the **By session** card in the System pane of the [Activity page](help:activity-page), under the other cards. Nothing is read until you pick a session from its list.

## Walkthrough

1. Pick a session in the **Session** list (sessions on this server only). The programs under its terminal appear as a tree: the session's terminal first, then what it started, and what those started, with **CPU**, **Memory** and how long each has been **Running**. The list is read every few seconds while the card shows, and not at all when you are not looking.
2. Look at **Notes**. A program can carry a badge (below), and one that looks like one of Claude's own tools says so.
3. To stop a program, press **Stop** on its row. That asks it to quit (a polite request). If it is still there a moment later, a **Force stop** button appears beside it; that ends it at once, with no chance to clean up. Force stop works for 10 minutes after the Stop, and a restart of CodeWorks forgets the Stops pressed before it: after that the button goes, and you press **Stop** again first.
4. A program that looks like one of Claude's own tools (a connector, a plugin helper or a language server) asks once more: **Stop it anyway** or **Keep it**. Stopping one drops that tool for the session.
5. Each press is written on the Activity log with the program's name and number only.

## What each part does

- **Spinning:** "Has used about a full core for its 12 minutes of running": a program that has run at least 10 minutes and used about a whole core the entire time. This comes from the program's own CPU time, so it needs no watching.
- **Silent:** "No CPU, reads or writes for 12 minutes while watched": a program that was asleep and did nothing at all while this card was open for 12 minutes. It needs the card to have been open, so a freshly opened card shows none. A program waiting on a network reply looks exactly like this.
- **Both badges tell; neither decides.** A build Claude is waiting on is busy for a good reason. Nothing is ever stopped by itself, and no setting turns that on: only your click stops a program.
- **What a press checks first:** the request is yours (not from a Claude session); the session is on this server; the program is in that session's tree right now and is the one you were shown (a process number that was reused is refused); it is not the session's own terminal program, CodeWorks itself or the program that started it, or tmux; it is not the adb server (one program that every session using a connected device shares, so it is never stopped from here); it belongs to the same user as CodeWorks in every one of its user ids (a program that has switched users is refused); it still has the name you were shown; Force stop only after Stop was sent to that program in the last 10 minutes, since CodeWorks last started. Then it signals. If any check fails, nothing is stopped and the card says why.

## Tips and limits

- **Only programs under the session's terminal are listed.** A program started with `nohup`, or as a service, has left the terminal and is not shown. Sessions on other machines are not measured here.
- The times (10 and 12 minutes) are first guesses to adjust with use, not measured values.
- The command shown for a program has secrets masked (including the prompt of a `claude -p` run), and is cut short. The checks that decide whether a program may be stopped read the whole command line, not the masked one (up to 4 MB, twice Linux's usual limit for one; a program whose line is longer than that has no Stop).
- Several people looking at the same session share one reading for two seconds.
- **A small gap remains:** between the last check of a program's start time and the signal there are a few microseconds in which a program could end and its number be reused. Linux has a tighter way to name a process, but it can't be used from here.
- Turning the feature off hides the card and makes its addresses answer "not found".

## Related

- [When a session may be stuck](help:stuck): that sign tells and never acts; so does this.
- [Activity page](help:activity-page): where the card sits.
- [Settings](help:settings): the switch.
