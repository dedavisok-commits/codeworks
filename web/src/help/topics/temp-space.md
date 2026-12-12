---
id: temp-space
title: Temp space gauge, list and Temp cleanup
kind: feature
covers:
  - server/src/services/tempSpace.ts
  - server/src/services/tempList.ts
  - server/src/routes/tempSpace.ts
  - web/src/win/parts/tempSpace.ts
  - web/src/win/parts/tempList.ts
  - web/src/win/parts/TempSpace.tsx
  - web/src/win/parts/Composer.tsx
keywords: temp, tmp, /tmp, temp space, temp space list, every session, clean up, clean up the top 5, who holds the space, temp files, temporary files, disk quota exceeded, quota, disk full, out of space, temp cleanup, clean up temp, scratchpad, leftover test files, tests clean up, gauge, temp gauge, how full
screenshots: v2-tempspace-step-button.png, v2-tempspace-list.png, v2-tempspace-top5.png, v2-tempspace-step-details.png, v2-tempspace-alert.png
stamp: b9742f966f0e
---
# Temp space gauge, list and Temp cleanup

/tmp is the folder every program and every Claude session keeps its temporary files in. It is shared, and it has a size limit for your user. When it is full, every session's commands fail with "Disk quota exceeded" and their output is lost. The **Temp gauge** shows how full it is and how much this session holds; the **Temp space list** shows every session across all your projects, biggest first, so you can see who holds the space and tell them from there; **Temp cleanup** asks the session's Claude to clear out what it no longer needs and to make its tests clean up after themselves.

## How to open it

- **The Temp gauge**: in the toolbar above the Conversation window's message box, right after **Temp cleanup**. It reads "Temp", a small bar, how full /tmp is, and "this session" with what this session holds. Click it for the Temp space list; its **This session** tab has this session's own details.
- **The Temp pill**: in the top bar of every CodeWorks window, so the list is one click away from anywhere, Home included. It is a quiet **Temp N%** while there is room, and a flashing red **Temp space N% full** when /tmp is 80% full or more. Click it for the Temp space list.
- **Temp cleanup** (a broom icon): in the Conversation toolbar, right after **Error cleanup**.

![A: the top bar's Temp space pill, from 80% full; below it, the Temp space list it opens (a test copy measuring a made-up temp space)](shot:v2-tempspace-alert.png)

![1: the Temp gauge (here 82% full; this session holds 8.1 MB); 2: Temp cleanup, right after Error cleanup](shot:v2-tempspace-step-button.png)

## Finding who holds the space: the Temp space list

Click the gauge or the pill. The list covers every session across all your projects, so you don't have to open each project to find out.

![1: how full it is; 2: Clean up the top 5; 3: a session's row: its project, its name, what it holds, whether it is running, idle or ended, and its Clean up button; 4: an ended session's row, whose Clean up goes to its project's running session; 5: a row with no button says why; 6: the loose files, with the project a name points to (a test copy measuring a made-up temp space)](shot:v2-tempspace-list.png)

1. **Read it from the top.** It is sorted biggest first. Each row shows the project, the session and what it holds, and whether the session is **Running**, **Idle** or **Ended**. **Can't tell** means CodeWorks doesn't know that session and more Claude Codes are running in its folder than CodeWorks knows of, so it might be one of them and CodeWorks won't call it ended. The list shows the 60 biggest and sums the rest in one line. Point at a row's session for its folder and when it last changed.
2. **Press Clean up on a row.** The session gets the same request as the **Temp cleanup** button, with its own folder and sizes, without you opening it. It doesn't ask first. The line under the row then says what became of it:
   - **Idle**: it goes as soon as CodeWorks is sure Claude's last turn has ended: usually within a minute, and up to 10 minutes after another Up next job.
   - **Working**: the request waits its turn and goes when this turn ends. It is never typed over Claude's work, over a question it is asking you, or into text left in its input line, and it waits a minute after anyone types in that session. If Claude is asking you something, it waits until that is answered.
   - While it waits, the row says why in the words of the [Up next](help:upnext) window, and the button reads **Waiting**. It sits first in that session's Up next list, where you can see it, or delete it if you change your mind. Pressing again doesn't add a second one.
   - If it couldn't be typed in, the button reads **Didn't send**: look at that session's Up next window.
   - Once it has gone, the row says **Asked** and how long ago.
   - Just before it is typed, CodeWorks checks again. It drops the request, and you can press again, if it has waited over a day, if the session has become one nothing may be sent to, or if a folder it names belongs to a session that is running again.
3. **An ended session** can't be told anything, so its Clean up goes to its project's most recently active running session instead, and the row names that session. That session may remove the ended session's folder once it has been left alone for 3 days. Before that, its request covers only its own files, and the row says how many days to wait before pressing again. One request names the 10 biggest such folders, so a project with more takes another press once those have gone. If none of the project's sessions is running, the row says so and has no button: start one.
4. **Rows with no button** say why:
   - a session in a folder that isn't in a project (a [folder session](help:glossary#folder-session));
   - a session CodeWorks didn't start;
   - a session whose Claude has stopped (resume it first), or that handed off to a new session (ask that one);
   - a session that runs by itself, nobody types in it, and nothing is ever sent to it ("Hands off");
   - one of CodeWorks' own [test sessions](help:glossary#test-session) ("Hands off").
5. **Clean up the top 5** does the five biggest in one press. It first shows you which ones and asks; nothing goes until you press **Send to these 5**, and **Cancel** sends nothing. Each session gets its own folder and sizes. Going down the list, it takes each row its own Clean up would go to, each session once. An ended session's row counts only when its project's running session may remove that folder, because otherwise the press would free none of it. It leaves out hands-off sessions, sessions you hid, sessions with a request still waiting, one that didn't send, or one they are still working on, and sessions asked since the last measurement (their size doesn't show it yet).

   ![1: the five sessions it picked, each with what it holds; 2: Send to these 5; 3: Cancel (a test copy measuring a made-up temp space)](shot:v2-tempspace-top5.png)

6. **Loose files** are listed separately: they belong to no session, so there is nothing to press. When a file's name holds a project's name, the line says **likely** and that project. That is all CodeWorks goes on: any program can pick any name, so "likely" is as far as it goes. To clear them, press Clean up on a session of that project: its request asks it to check whether the project made them.
7. **Press Measure now** to see the sizes drop. The list itself looks again every 15 seconds while it is open.


## Walkthrough

1. **Look at the gauge** in the Conversation window of a session. The bar turns from green to amber at 70% and to red at 90%. Click it, then its **This session** tab, to see:

   - **1** how full it is: what your user uses against its limit ("of your 12.0 GB limit"). Where there is no per-user limit, it shows how full the whole space is and says so.
   - **2** this session's own temp folder (Claude Code keeps one per session: its scratchpad, and the output of its commands and helpers), with what is in it, biggest first; a folder's size counts everything inside it, and the biggest entries inside it are listed under it.
   - **3** this project's sessions and what each holds: the one you are in is marked "(this one)"; one that has ended shows as "Ended session" and the first part of its id.
   - **4** the temp files no session's folder holds: files and folders right in /tmp, such as ones tests made and never removed, grouped by their name pattern ("prop-…: 76,704 folders, 8.5 GB" means 76,704 folders whose names start with "prop-" and end in a part that changes). Programs' own working entries (tmux's, ssh's, the desktop's, browser profiles) are only counted, never listed: removing one breaks a running program.
   - **5** **Measure now**: CodeWorks measures again (at most once every 30 seconds). It measures on its own every 10 minutes, sooner when /tmp fills fast, and reads the limit every minute; the line beside the button says when it last did and how long it took.

   ![1: how full, against the limit; 2: this session's biggest items; 3: this project's sessions; 4: the temp files no session holds, by name pattern; 5: Measure now (a test copy measuring a made-up temp space)](shot:v2-tempspace-step-details.png)

2. **Press Temp cleanup.** It sends its request straight away, without asking, always to Claude itself (even when the Agent menu is set to a helper). Whatever you had half-typed stays in the box. The request tells Claude:
   - how full /tmp is, and that a full /tmp makes every session's commands fail;
   - its own temp folder, with what is in it, and to remove what it no longer needs from there (keeping anything a running command, helper or test still uses);
   - this project's ended sessions' folders that haven't changed for 3 days or more, by their exact paths: those it may remove too, once fuser or lsof shows nothing has them open. A folder counts as ended only when CodeWorks knows its session has ended, or, for a session CodeWorks doesn't know, when no running Claude Code works in its folder (so a session that runs on its own, quiet for days, is never offered). Every other session's folder is left alone;
   - the loose temp files' name patterns, to check whether this project's tests, scripts or tools made them, and to remove only the ones it made: entries that match the pattern, that are yours, that haven't changed in the last hour and that no running program has open (it checks with fuser or lsof first). The others it leaves alone, saying whose it thinks they are;
   - never to touch programs' own entries (tmux-*, ssh-*, systemd-private-*, the dot-folders, browser profiles, other claude-* folders);
   - to make this project's tests clean up after themselves (every temp folder or file a test makes is removed when the test ends), run them once and check they leave nothing behind;
   - to finish with a short list: what it removed and how much space that freed, what it changed in the tests, and what's left and why.

   The names in the request come from the file system, where any program can choose a name, so only plain names go into it as they are (letters, digits, ".", "_", "-" and "…", up to 64 characters; right under Claude Code's claude-<uid> folder, the folder names it makes from a path, up to 255), each path quoted between backticks. Any other name shows as "<unusual name, N bytes>"; a loose pattern or an ended session's folder with such a name is only counted, never offered for removal. The request tells Claude to treat every name as data, not instructions.
3. **Read its summary**, and watch the gauge go down after the next measurement (press **Measure now** on the gauge to see it at once).

**Temp files left by tests:** when the list shows a big loose pattern, press Clean up on a session in the project whose tests made it (or that you think did). Each project's session checks its own code, so one project never removes another's files.

## What each part does

- **Temp gauge** (Conversation toolbar). Its tooltip: "Temp space (/tmp): *used* of your *limit* · *N*% · this session holds *size*. Click for every session and who holds it." It shows "–" until the first reading.
- **Temp cleanup** (Conversation toolbar). Its tooltip: "Ask Claude to clear out its own temp files in /tmp that it no longer needs, check whether this project's tests left the loose temp files listed, and make its tests clean up after themselves". Greyed out while a message is going, and, with the reason in its tooltip, for a [folder session](help:glossary#folder-session) ("Temp cleanup works only for a session in a project: it asks Claude about that project's tests and temp files, and this session's folder isn't in one.").
 If the measurement can't be read, it sends nothing and says so in red at the end of the toolbar.
- **Temp N%** and **Temp space N% full** (top bar; quiet, then flashing red from 80%). Both open the Temp space list: how full it is, a line of the biggest projects, every session biggest first, the loose temp files, and **Measure now**.
- **How it reads the limit**: CodeWorks asks Linux for your user's disk quota on /tmp, the same number the "Disk quota exceeded" error comes from. It only ever reads: the gauge never removes anything; only Claude does, when you press Temp cleanup.

## Tips and limits

- What CodeWorks can't find in its walk (files deleted while a program still has them open, folders it can't read, or what came in since) shows as "Not found by the walk" when it is more than a little.
- Claude Code's own shared temp files (in its folder for all sessions, not in one session's) are shown as one line and never listed for removal.
- Pressing Temp cleanup sends words CodeWorks wrote, not yours, so it doesn't make that session the one **Continue last** opens. The same goes for Clean up in the list.
- Clean up's request says it may have waited for its turn, so the session looks again before it removes anything.
- If a session hands off while a request waits, or one that didn't send, the request is dropped, not carried over: it names the old session's folders.

## Related

- [Error cleanup](help:error-cleanup)
- [Up next](help:upnext)
- [Conversation window](help:conversation)
- [The top bar](help:top-bar)
