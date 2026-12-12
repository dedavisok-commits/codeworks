---
id: preview-launch
title: Dev servers from launch.json
kind: feature
feature: preview-launch
covers:
  - server/src/features/preview-launch/
  - web/src/features/preview-launch/
keywords: launch.json, dev servers, how do I start the dev server, copy command, run in a terminal, runtimeExecutable, runtimeArgs, autoPort, claude desktop, preview toolbar, why is there no start button
stamp: ad1590b32403
---
# Dev servers from launch.json

A **Dev servers** button in the toolbar of the **Preview** window. Claude's desktop app keeps a file, `.claude/launch.json`, that says how to start a project's dev servers. If the project has one, this button lists its servers with the exact command, so you do not have to know that the command is `npm run dev`. CodeWorks does not start them: you copy the command and run it yourself in a terminal. Nothing is sent to any port, and Preview still starts nothing and builds its lists without touching any port.

## How to open it

- In the **Preview** window, press **Dev servers** in the toolbar. The button shows only for a project that has a `.claude/launch.json`. In a session working in its [own copy](help:own-copies), the copy's own `.claude/launch.json` is read and the folders are the copy's.
- The switch is in Settings › **Features**, under **Engineering** (launch.json servers in Preview). It starts on in both editions.

## Walkthrough

1. Press **Dev servers**. Each server in the file is a card: its name, the exact command, then the program and each of its arguments on a line of its own (exactly what would be run, so an argument with a space in it is plainly one item), the folder it runs in, the port, and the *names* of its environment variables (never their values).
2. A card that says "Can't be used" tells you why (no port, a port Preview doesn't use, a folder outside the project, a value in `env` that looks like a key, and so on).
3. Press **Copy command**. What is copied is `cd <folder> && <command>`. Plain words (letters, digits and `. / _ - + = : , @ %`) are copied as they are; any other word is put in single quotes, so nothing in it is expanded by the shell. A program name with `=` in it is always quoted, so the shell runs that program instead of reading it as a variable to set. Open the **Terminal** window, paste it and press Enter. If the card names environment variables, their values are in the file (CodeWorks does not show them): set them yourself before you run the command.
4. When the server is running, open Preview's **Detected ports…** list and click its port.

## What each part does

**What is read.** The file may contain comments. Unknown fields are ignored and listed ("Not read: ..."), shortened and with odd characters shown as a question mark. Only the first 30 entries are read; the popover says how many more there are. An entry whose name, program, folder, arguments or environment names hold hidden characters is marked "can't be used: it holds hidden characters": any invisible format character (zero-width, direction-changing, number signs), any control, the line and paragraph separators, private-use or unassigned characters, or any space other than the plain one (a no-break or wide space looks like the gap between two arguments). That way what the card shows is exactly what would be run. `${workspaceFolder}` also works in the arguments. A file that can't be read says where (line and column) and never quotes its text. A folder or program that is "outside the project" is told apart from one that is "not there". The command is shown as a program and its arguments; an entry with `program` shows as `node`, its `runtimeArgs` (node's own options, such as `--inspect`), the file, then its `args`. `${workspaceFolder}` in `cwd` means the project folder, and the folder must stay inside the project. A port Preview doesn't use (below 1024, one of CodeWorks' own, or a service's) is marked, and a value in `env` that looks like a key is refused.

**Why there is no Start button.** A launch file that came with a cloned project is someone else's command, and a button that ran it would have to run it with a safe wrapper that still lets a server listen on the network and use your own tools. CodeWorks' safe way of running commands cuts off the network and your tools, so it can't be used for a dev server, and running it without that wrapper is not offered. So you run the command yourself, where you can see it. (Start and Stop were built, with a trust step, and are set aside for when a wrapper that fits dev servers exists.)

## Tips and limits

- The fields are read from Claude's desktop documentation, not tested against the desktop app; `version` is expected to be "0.0.1". `autoPort` (the desktop app moving to a free port) is read but not shown and not acted on: the port on the card is the one written in the file.
- The list costs no Claude usage and is read when you open it.
- Turning the feature off hides the button at once; nothing is stored.

## Related

- [Preview window](help:preview)
- [Terminal window](help:terminal)
- [Features and switches](help:features)
