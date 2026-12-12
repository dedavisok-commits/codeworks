---
id: exam-mode
title: Exam mode
kind: feature
feature: exam-mode
covers:
  - server/src/features/exam-mode/
  - web/src/features/exam-mode/
keywords: exam, exam mode, exam until, closed book, study session, read-only session, restricted, --restricted, test, quiz, proctor, supervised room, shell command, ! command, bang, editor, ctrl+g, /memory, vi, system prompt, resume, to-do & plan, checklist
stamp: ed6268153cb4
---
# Exam mode

A time-limited, closed-book setting for an exam in a supervised room. While an exam is on for this server, the top bar says **Exam until 11:30**, and new and restarted sessions start as **read-only study sessions**: Claude's built-in tools for commands, edits and the web are off, and so are your own `!` shell commands and the prompt editor (Ctrl+G, `/memory`); Claude can read, search and list the project's files to explain them. It ends by itself at the end time. There is no switch: with no exam set, it does nothing.

**Checked on a real test server** (Claude Code 2.1.316 and 2.1.322): CodeWorks still hears a study session (its Activity: the session's start, your prompts, Claude's reads, its stops, usage and "waiting for your input"; and the CodeWorks bridge loads), only Read, Grep, Glob and the bridge's three read-only tools are reachable (no connector, no other add-on), and the file tools stay in the project's folder (a read of a file outside it was refused).

## How to open it

It comes to you; there is nothing to open:

- **In the top bar**, an amber **Exam until HH:MM** button while the exam is on. Click it for what it means.
- **In [New session](help:new-session)**, a line at the top of the dialog saying how the session will start.

## Walkthrough

1. The exam is set from outside this server, by whoever looks after it, with an end time. It is a small file only the server's administrator (root) can write: `/etc/codeworks/exam.json`.
2. CodeWorks here reads it each minute and at every session start. A file that isn't root's, that others could change, that is a link, or that doesn't make sense is ignored. An exam longer than 8 hours is ignored too.
3. While the exam is on, a session you start or restart begins with Claude Code's `--restricted` flag and only the **Read**, **Grep** and **Glob** built-in tools, never in Bypass. Because that list covers Claude's built-in tools only, the session also loads no Mods and no feature add-ons, skips the connector (MCP) servers your settings files name (your claude.ai connectors too), and refuses every CodeWorks tool but the three that only read: the editor's state, the Error inbox list and the Waiting On You list. Those three stay available: they come with the CodeWorks bridge itself, not from a connector server, and they change nothing. CodeWorks passes the hooks from your Claude settings (its own and any others there) on the command line, because `--restricted` doesn't read the settings files. The session is told it is a study session and not to write the answers for you, and nothing else: no step checklist, no Waiting On You. It is still your session, with fewer tools.

   A study session never starts as a [coordinator](help:glossary#coordinator-session) (its helpers would have the tools it is kept from) or with Remote Control, and takes no feature's extra settings, folders or environment. **If the study session can't be set up** (its guard can't be written, say), nothing starts: New session says why. A session with every tool never starts in its place. A restart works the same way: the old session closes first, so if its study session can't be set up, it is left closed; start it again once the problem is fixed or the exam is over.

   If the account's Claude settings have a hook event written wrong (a value that isn't a list), only that event is left out of the study session; your other hooks, a safety hook included, still go in, and the session's Activity says what was left out and why.
4. **Your own `!` commands are off too.** Typing `!` and a command at Claude's prompt runs it in your own shell, and `--restricted` leaves that on. So CodeWorks gives a study session a small guard of its own that every shell command goes through: it runs only the hooks from the session's settings, exactly as written there, and answers anything else with *CodeWorks: shell commands are off in this study session (an exam is on until 11:30).*

   The **prompt editor is off** for the same reason. Ctrl+G (edit your prompt in an editor) and `/memory` (edit a memory file) open a text editor, `vi` when none is set, and an editor can run shell commands of its own that never reach the guard. So a study session's editor is the guard itself: Ctrl+G and `/memory` open no editor (Claude Code may say the editor quit unexpectedly, exit code 126), and the prompt you were typing stays as it was.
5. **A fresh system prompt.** Claude Code normally keeps the instructions a conversation was first started with and reuses them every time it is resumed. A study session's are made fresh and never kept, so a conversation started before the exam is told it is a study session when restarted during it, and one resumed after the exam is not.
6. At the end time the button goes and new sessions start as usual again, whether or not the computer that set the exam is still reachable.

## Tips and limits

- **Not exam security.** It is a closed-book setting for a room with a person watching it. Anyone with sudo on this server can change the file, and nothing here stops another device.
- **Sessions on another box can't start during an exam** ([Other boxes](help:other-boxes)): new, resumed and restarted ones alike. The study session's guard and settings are made on this server only, so a box session would get every tool; New session says *An exam is on until 11:30, so sessions start only as read-only study sessions, and those can't start on another box yet* and nothing is started. Start it on this server, or after the exam ends.
- **Sessions already open keep their tools** until each one is closed and restarted: signing in again does not end them. Ask everyone to close their sessions before the exam starts. A session started during the exam stays read-only until it is restarted after the end time.
- **Everyone signs in again.** When the exam starts, Cloudflare signs everyone out of this server's address, so each person signs in again, and that sign-in has to come from the room.
- **The Files and Code windows stay usable**, and so does code-server's own terminal, if the server has code-server: they are not Claude sessions. Exam mode is a guard rail for Claude, not a lock on the server.
- **The To-do & plan window stays empty during an exam.** A study session can't write files, so it keeps no step checklist, and it isn't asked to. Its Activity, Needs you and usage still show as usual.
- No AI call, nothing sent anywhere: it only reads the file.

## Related

- [New session](help:new-session)
