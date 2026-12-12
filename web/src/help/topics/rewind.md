---
id: rewind
title: Rewind: put the files back to before a message
kind: feature
feature: rewind
covers:
  - server/src/features/rewind/
  - web/src/features/rewind/
keywords: rewind, rewind rail, fork, start a new session from here, branch from a message, go back, undo, before that message, put the files back, restore, restore points, timeline of messages, commits, /rewind, checkpoint, files only, conversation, broke the app, back to before
stamp: b08189523981
---
# Rewind: put the files back to before a message

Claude changed a lot of files after one of your messages and things broke: the Rewind tab puts the project's files back to how they were just before that message. It lists the session's own messages, the copies of the files CodeWorks kept for them (its [restore points](help:changes)), and the project's commits on one list, newest first, so you don't have to work out which copy belongs to which message.

It works on files only. The conversation stays where it is, so Claude still remembers what came after; to go back in the conversation too, use Claude Code's own `/rewind` in the Terminal (the tab tells you which message to pick). CodeWorks presses no keys for that.

## How to open it

Open the session's [Changes window](help:changes) and pick the **Rewind** tab, beside Files, Changes, Commits and Restore points.

## Walkthrough

1. In the Changes window, pick **Rewind**. The list shows, newest first: **Your message N of M** (each message you sent in this session; slash commands such as /clear aren't counted; when the session's log is longer than CodeWorks reads, it says "the 3rd from the newest" instead), **Step ticked** (a copy taken when a checklist step was ticked) and **Commit** (the project's commits since the session's first message, each saying which message it happened during).
2. Under each message it says what is kept for its files: "copy kept from 3 hours ago · 4 files differ from now", "none, older than 48 hours" (the hours are how long restore points are kept, set in [Data and retention](help:retention)), or "no copy was taken for this message" (with the reason when the copy was skipped, for example because the restore points store was full). A message sent while no file had changed since the copy before it uses that copy: the files were exactly the same.
3. Click a message. Press **Put the files back to just before this message**.
4. A list shows exactly which files change and how (written back, re-created, or deleted because they are new since then), and which are left alone. Press **Put back N files**, or Cancel.
5. CodeWorks first takes a fresh copy of the files as they are now, then puts the listed files back. **Undo this rewind** puts back just those files again.
6. To go back in the conversation as well, type `/rewind` in the Terminal and pick the same message there: the tab says how it starts and which it is, counted from your newest message.
7. To try again from a message without touching this session, click it and press **Start a new session from here…**. Tick **Put the copy's files back to how they were just before that message** if you want that moment's files too (only when a copy of them was kept), then press **Start the new session**.

## What each part does

- **The blue note at the top**: what moves (only files) and what doesn't (the conversation).
- **Turn on restore points**: shown when restore points are off for this project. Without them there are no copies to go back to; from now on one is kept each time you send a message.
- **Claude is working in this session**: files can't be put back while Claude works in this session, or while another session works in the same project folder, because that could lose its work. Wait until it finishes its turn. CodeWorks checks again just before it writes anything.
- **Other sessions use this project folder too**: putting files back changes them for those sessions as well.
- **Your message N of M**, **Step ticked**, **Commit**: the moments. A commit is shown for orientation only: the rail never checks anything out of git.
- **Put the files back to …**: opens the confirm list.
- **Undo this rewind**: puts back the files the rewind changed, from the copy taken just before it.
- **Start a new session from here…** (shown while [Own-copy sessions](help:own-copies) is on): CodeWorks makes a new own copy of the project from its current commit and starts a session in it. It writes a brief of this conversation up to just before the message you picked into the copy's `.codeworks/fork-brief.md` (private to this account, and kept out of the copy's commits), and the session's first message asks it to read that file as context only. Every message in the brief is masked first, long ones are cut, and every quoted line starts with "> ". It also says what your next message was in the original. (A project that keeps its own `.codeworks` folder in git gets a shorter brief in the first message instead: it keeps your next message, what happened to the files and the newest messages before that moment, leaving out older ones.) With the box ticked, the copy's files are written back to that message's copy of the files; files the copy has that weren't in it stay and are listed. This session, its folder and its conversation don't move. The new session is an ordinary own-copy session: merge or remove it in the Own copy tab.

## Tips and limits

- **Copies last as long as restore points are kept** (48 hours to start with; set in [Data and retention](help:retention)). Older messages and commits still show, but their files can't be put back from here. Your git history is never touched.
- **A message sent while Claude was working may have no copy.** A copy belongs to a message only when it was taken within a few seconds of it, so the rail never uses a neighbouring message's copy instead, even one with the same words ("continue" twice): it says "no copy was taken".
- **Only this session's copies.** The tab puts back the copies this session's messages and steps took (and the copy taken just before a rewind, for Undo). Every other copy is in the Restore points tab.
- **Only you can rewind.** Putting files back needs proof that it came from your browser, the same check the Done gate uses: your signed-in login and its token, through Apache (the program holding the other end of the connection must be Apache's own, which a Claude session's programs are not, whatever headers they add), carrying Apache's stamp for one of your devices. On a clean server the Cloudflare Access pass stands for Apache. Anything else, a Claude session's programs included, is refused, and so is a call it cannot tell. A session that can use sudo, or run code as www-data (for example a PHP page in a site Apache serves from a folder it can write), can get past it.
- **What is never put back:** files the project's .gitignore leaves out, `.codeworks` and `node_modules` folders, files over 5 MB and git repositories inside the project (the same as the Restore points tab).
- **Two rewinds.** This tab puts back files from CodeWorks' copies, which also catch changes made by shell commands and by Claude's helpers. Claude Code's `/rewind` goes back in the conversation, and puts back only files Claude changed with its own editing tools.
- Each rewind is written on the session's timeline ("Rewind: put 3 files back …"), so the Activity and Timeline windows show it.
- **A new session from here starts from a brief, not the conversation itself.** Claude Code copies a conversation only as it is now (its `/branch`), and its log's format is its own, so CodeWorks never writes one: the new session reads the brief instead. The oldest messages are left out when the conversation is long, and the brief says how many.
- Each new session started from here is written on this session's timeline too ("Rewind: started a new session …").

## Related

- [Changes window](help:changes): the Restore points tab, where every copy of the project's files is listed.
- [Same folder](help:same-folder): what happens when several sessions work in one folder.
