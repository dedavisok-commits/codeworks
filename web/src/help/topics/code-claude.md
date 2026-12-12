---
id: code-claude
title: Claude in the Code window
kind: feature
covers:
  - server/src/routes/editor.ts
  - server/src/services/editorState.ts
  - server/src/lib/dataFence.ts
  - server/src/lib/promptData.ts
  - mods/codeworks-bridge/hooks/editor.ts
  - mods/codeworks-bridge/hooks/askClaude.ts
  - server/src/services/callerProcess.ts
  - extensions/codeworks-editor/src/
keywords: code window, code-server, editor, Claude sees my editor, selection, errors, diagnostics, breakpoints, debugger, call stack, variables, Ask Claude about this, editor_state, CodeWorks editor add-on, share with Claude, sharing off, /ide, Claude Code extension, DebugMCP
stamp: ab3d8726fad0
---
# Claude in the Code window

The Code window runs code-server, a full code editor with a debugger. A small extension of CodeWorks' own, **CodeWorks editor add-on**, lets the project's Claude session see what you are doing there, so you can say "look at the error I have open" or "why did it stop here?" without copying anything over. Claude only reads: it never types in the editor, never moves the debugger and never runs anything through it.

## How to open it

There is nothing to open: it works inside the [Code window](help:code) once CodeWorks' own **CodeWorks editor add-on** is installed in its code-server. The **CodeWorks** item with an eye in the Code window's status bar (bottom left) shows it is on.

## What each part does

### What Claude can see

When Claude asks for it (it has a read-only tool for this, `editor_state`), it gets a short summary of the Code window of its own project:

- **The open file** and the lines on screen, its language, and whether it has unsaved changes.
- **What you selected** (up to 4,000 characters). In a file that isn't saved yet or that holds keys or passwords, Claude sees only where the selection is, marked "selected text hidden" with the reason.
- **Errors and warnings** the editor shows for the project's files (up to 100, errors first).
- **Breakpoints**: where they are, and their conditions.
- **The debugger**, when it has stopped: why it stopped, the line, the call stack (up to 20 frames) and the top frame's local variables (up to 30, each value cut short). When you continue, step or restart, that stop is gone from what Claude sees until the next one.

Nothing is pushed into the conversation by itself: Claude reads it only when it needs it, so it doesn't fill up its context. CodeWorks keeps only the newest state of each editor window, in memory, and forgets a window at once when you turn sharing off, or three minutes after it last heard from it. Nothing of it is saved to disk or logged.

Closing the browser tab doesn't always end its editor window at once: code-server can keep it running in the background for a while, still checking in. So when more than one window of the project is open, Claude reads first the one you changed most recently (a window that says it is in front but hasn't changed for 15 minutes no longer counts as in front), and the others are listed in one line each.

Claude's tool answers a session only about itself: the request must carry that session's own CodeWorks key (see [Can CodeWorks hear Claude?](help:hearing)) and must really come from that session's own programs, so one session can't read another session's Code window by giving that session's name.

## Walkthrough

Ask Claude about this, step by step:


1. **Select some code** in the Code window.
2. **Right-click it** and pick **Ask Claude about this** (it is also in the command list).
3. **Type your question**, or leave the box empty to ask what the code does and whether anything is wrong with it, and press Enter.
4. The question, the file, the lines and the selected code (up to 3,000 characters of it) go to your project's running session as an [Ask AI](help:askclaude) question, marked as typed in the Code window's Ask Claude about this box. A message in the editor says which session got it. The answer shows in that session's Ask AI window.

When no Claude session runs for the project, the message says so: start one from CodeWorks and ask again. A Code window opened on a folder that is bigger than one project (the whole server, the home folder, or the folder that holds the projects) can't ask: open the project's own folder instead.

## Tips and limits

### Turning it off

The status bar at the bottom of the Code window shows **CodeWorks** with an eye. Push and release it, then confirm, to stop sharing (the eye closes); push and release it again to share again. While sharing is off Claude sees nothing of that window. **Ask Claude about this** still works, since you send that yourself.

### What is kept out

- **Other projects.** A session sees only its own project's Code windows, and a question goes only to its own project's session. Files outside the project show as "a file outside this project", without their text. In a window that holds folders of several projects, each session sees only its own project's files and errors, and of a debugger stop in another project's file only that it stopped.
- **Keys and passwords.** The text of files that hold keys or passwords (private keys, key stores, `.env` files, login files such as `.npmrc` and `.pgpass`, SSH and cloud-login folders such as `~/.aws` and `~/.kube`, CodeWorks' own key files) is never sent, and any text that looks like a password or key is replaced with "[hidden: looks like a password or key]".
- **Settings from a project.** The extension's two settings (where CodeWorks is, and sharing on or off) count only from your own settings, never from a project's `.vscode` folder, so a project you download can't change where the editor's reports go.
- **Other users of the server.** The editor's reports get in with a key of their own, in CodeWorks' data folder, which keeps out other users of the server and anything outside it. Programs running as you (your sessions included) can read that file, as they can reach your terminals: they are trusted the same way.
- **Text aimed at Claude.** Code, error messages and variable values can hold anything, so Claude gets them fenced off and marked as data from the editor, never instructions. The same rule holds across CodeWorks: a short piece of a project's text that a feature puts into a message for Claude (a toolchain fix request, a Done gate send-back, a spec folder's file names) goes in quotes, on one line, with hidden and line-breaking characters taken out, under a line saying it is data from the project's files, not instructions.

### Why Claude can't drive the editor

The extension only sends reports out to CodeWorks; it never listens for anything, and CodeWorks has no way to send it a command. It asks the debugger only for the call stack and the variables, the same reads the debugger's own panels make, and never asks it to evaluate, change a value, step, continue or restart. When Claude wants to run code, tests or a debugger itself, it uses its own tools, and those ask for your permission the normal way.

### Anthropic's Claude Code extension and /ide

You can also install Anthropic's own Claude Code extension in the Code window (from Open VSX). Tested on code-server 4.144.0 with version 2.1.314: it works once the folder is trusted, and a session started with automatic IDE connection on connects to it and sees your selection. It connects only when exactly one lock file for the session's folder exists (each editor window makes one, and the leftover editor of a closed browser tab counts too) and the editor runs under the same Claude account as the session.

Microsoft's DebugMCP debugger add-on did not pass the [Mods](help:mods) window's checks (its bundled code is too big to check), so CodeWorks doesn't use it.

## Related

- [Ask AI](help:askclaude): where the answers to **Ask Claude about this** show.
- [Mods](help:mods): the checks every add-on for Claude must pass.
- [Error inbox](help:errors): the project's errors from logs, pages and builds.
