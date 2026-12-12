---
id: same-folder
title: Two sessions in one folder
kind: feature
covers:
  - server/src/services/folderMates.ts
  - web/src/win/parts/folderMates.ts
  - web/src/win/parts/FolderMates.tsx
keywords: two sessions, same folder, one folder, same project, same repo, also here, another session is running, running here, other sessions, overwrite, both changed, both, files changed, last hour, resume anyway, collide, clash, commit, stash
screenshots: v2-same-folder-step-newsession.png, v2-same-folder-step-note.png, v2-same-folder-step-list.png, v2-same-folder-step-resume.png
stamp: 3ce716815e0e
---
# Two sessions in one folder

Two Claude sessions working in the same folder can overwrite each other's changes, or sweep each other's unfinished work into a commit or a stash, and neither of them knows the other is there. CodeWorks tells you when that is about to happen, and while it is happening. It never stops you: two sessions in one folder can be exactly what you want. While Second look is turned on, a reviewer it started is left out of this: it only reads, so it is not a session to warn about ([Second look](help:second-look)).

## How to open it

It shows by itself, in three places:

- **New session**: an amber warning box (with a warning sign) in the dialog, under the folder, when another session is running in the folder you picked ([New session](help:new-session)).
- **Resume** (Home's session list, **Continue last**, **Bring into CodeWorks**): a question before the conversation starts again, when another session is running in its folder ([The Home page](help:home)).
- **A running worksheet**: an **Also here** note at the right end of the bar of worksheet tabs, while another session is running in the same folder as the session in front ([Sessions and worksheet tabs](help:sessions)).

## Walkthrough

1. On Home, click **New session** and pick a folder. If another session is running there, an amber warning box says "Another session is running in this folder" (or, with more, "2 other sessions are running in this folder" and so on, the title changes with the count), with one line for each, for example "cw-myapp-3 is running here (working; last change 2 min ago: server/src/x.ts)".
2. Decide: start anyway (**Start session** still works), pick another folder, or tell the sessions about each other in your first message.

   ![1: the amber warning box in the New session dialog lists the other sessions running in the folder; 2: Start session still works](shot:v2-same-folder-step-newsession.png)
3. On a worksheet, look at the right end of the tab bar. **Also here: cw-myapp-3** means another session is running in this session's folder (**+1** and so on when there are more). When this session and another one changed the same file in the last hour, the note gets a warning sign and says so, for example "Also here: cw-myapp-3 · 1 file both changed".

   ![3: the Also here note, with the warning sign because a file was changed by both sessions (the tabs to its left are left out of this picture)](shot:v2-same-folder-step-note.png)
4. Click the note. It lists, for each other session, its line as above and the files it changed in the last hour, newest first, and then **This session** with its own files. A file both sides changed is marked **both**.

   ![4: the list: each other session's line and its files, newest first, with a both badge on a file this session changed too (the list goes on below with This session)](shot:v2-same-folder-step-list.png)
5. When you **Resume** a conversation whose folder has another session running, a box titled "Another session is running in that folder" lists them (with more than one the title changes with the count, for example "3 other sessions are running in that folder"). **Resume anyway** carries on; **Cancel** starts nothing.

   ![5: the question when you Resume a conversation whose folder has other sessions running (here three, so the title says so): Cancel starts nothing, Resume anyway carries on](shot:v2-same-folder-step-resume.png)

## What each part does

**One line per session**: "*name* is running here (*state*; last change *when*: *file*)", or "(*state*; no file changes in the last hour)". The name is its tmux name, as in cw-myapp-3, with your name for it in front when you gave it one ("Invoice fix (cw-myapp-3)"). A session started outside CodeWorks (in a terminal of its own) shows as "session" and the first 8 characters of its id, then "(outside CodeWorks)". The state is working, needs you or idle.

**The same folder** means:
- In a project on this server: anywhere in the same project. A session in the project's own folder and one in a folder inside it (such as web/) share one repo, so they count as one place.
- In a folder that isn't in a project: that exact folder.


**Which sessions count**: every session that is running, idle or waiting on you, in CodeWorks or outside it. One that has ended or stopped with an error doesn't. The session itself never counts (on Resume, neither does the conversation being resumed).

**The files**: the files a session changed with Claude's edit tools (Edit, Write, MultiEdit and NotebookEdit) in the last hour, from what Claude Code reports to CodeWorks. Paths inside the folder are shown from it (server/src/x.ts); a file elsewhere shows its full path. Each list shows up to 40 files, newest first, and "…and N more" for the rest.

**both**: a file that this session and another session in the folder both changed in the last hour.

## Tips and limits

- **Keep them apart with an own copy:** with Own-copy sessions on (Settings › Features), New session's warning offers **Work in its own copy**: the new session then works in a git worktree of the project on its own branch, and the two don't count as being in one folder any more ([Own-copy sessions](help:own-copies)).
- A file changed by a command Claude ran (sed, a script, git checkout) isn't seen: only the edit tools count. The list in the note says so at the bottom.
- New session asks again every 30 seconds while it is open. The worksheet's note asks again every 30 seconds, when a session starts, ends or moves, and a moment after any session changes a file.
- The note is shown only for the session in front, and only on the main CodeWorks window (extra screens have no tab bar).
- The Resume question shows in the main CodeWorks window. In the phone layout the browser's own confirm box asks instead.
- If CodeWorks can't tell (it couldn't ask the server), it says nothing and lets you go on.

## Related

- [New session](help:new-session)
- [The Home page](help:home)
- [Sessions and worksheet tabs](help:sessions)

