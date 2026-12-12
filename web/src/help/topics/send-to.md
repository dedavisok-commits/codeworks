---
id: send-to
title: Send a code block to another session
kind: feature
covers:
  - web/src/win/parts/SendTo.tsx
  - web/src/win/parts/sendTo.ts
  - web/src/win/parts/messageBox.ts
  - web/src/win/parts/boxOpen.ts
  - web/src/win/views/shared.tsx
keywords: send to, send block, code block, prompt for another session, handoff prompt, other session, message box, paste, copy, switch tab
screenshots: v2-sendto-step-block.png, v2-sendto-step-menu.png, v2-sendto-step-arrived.png
stamp: eaebd49f9629
---
# Send a code block to another session

Claude often hands you a prompt meant for another session in a code block: a CodeWorks bug it found while working on another project, or the first message for a new session after a handoff. **Send to** puts that block straight into the other session's message box, without sending it, and switches to that session's tab. You read it there, add anything you like, and press **Send** yourself. It replaces Copy, find the tab, click the box, paste.

## How to open it

- In the Conversation window, every code block in Claude's messages has **Send to** beside its **Copy** button, in the block's top right corner. Hover it: "Put this block in another session's message box (not sent) and switch to it".
- Code blocks in other windows (the answers in the Ask AI window, an idea's details in Future ideas, a task's details in Waiting On You) have only **Copy**.

## Walkthrough

1. In a session's Conversation window, find the code block Claude wrote for another session.

   ![1: the code block Claude wrote for another session; 2: Send to, in the block's top right corner, beside Copy](shot:v2-sendto-step-block.png)

2. Click **Send to** beside the block's **Copy** button. A menu lists the other sessions running in CodeWorks, grouped by project: this session's project first, then the other projects A to Z, and the sessions in each A to Z. The session you are in is not listed, nor are sessions that ended or that run outside CodeWorks.

   ![2: the menu that Send to opens: the project's heading (this session's project first) and 3: a session to send the block to. The menu in this picture is cut down to the test project's own session](shot:v2-sendto-step-menu.png)

3. Click the session the block is for. CodeWorks puts the block in that session's message box and switches to its tab.

4. Read the block in its message box, change or add anything, and press **Send**. Nothing is ever sent for you.

   ![4: in the other session's tab, the block in its message box, not sent; 4: Send, for when you have read it and added anything you want](shot:v2-sendto-step-arrived.png)

## What each part does

- **Send to**: opens the menu. It is greyed out for a moment while a pick is being put in place.
- Project headings in the menu: the project each session runs in ("No project" for a session whose folder isn't in one).
- A session's name ("project › folder" for a session started in a folder inside its project): puts the block in that session's message box and switches to it. A session you hid on Home isn't listed, unless Home's **Show them** is on ([The Home page](help:home)).
- "waiting for you" beside a name: that session is asking you something (a question or a permission prompt). Picking it says "*name* is waiting for your answer. Answer it first, then send this." and nothing is put there or switched, the same as **Fix with Claude** in the Error inbox. Answer its question first, then use **Send to** again.
- "No other session is running in CodeWorks": the menu when there is no other session to send to.
- "That block holds nothing that can be typed, so nothing was put in *name*.": the block was only hidden control characters (see Tips).
- The note under the block, in green when it worked or in red when it didn't, says what happened, for example "In *name*'s message box, not sent. Read it there and press Send." It goes away after a few seconds.

## Tips and limits

- Anything you had already typed in that session's message box stays; the block is added after it (with a space between them when needed).
- A session with no tab open yet gets one, the same as opening it from Home.
- If that session's tab has no Conversation window, there is no message box to put the block in, so it is typed into Claude's input line in its Terminal window instead, not sent. The note under the block says "Typed into *name*'s input line in its terminal (not sent). Press Enter there to send." While it sits there unsent, that session's [Up next](help:upnext) jobs wait.
- When the session's Conversation window is on Screen 2 or 3, the block goes into that window's message box (see [Extra screens](help:screens)).
- The block goes in as it shows in the code block, without the three backticks around it. Hidden control characters (the invisible codes a terminal reads as keys, such as Escape, which can come along in text copied from a command's output) are taken out on the way: typed into a session they would act as key presses there. Line breaks and tabs stay. A block that holds nothing else says "That block holds nothing that can be typed, so nothing was put in *name*." The same goes for everything CodeWorks types into a session (Send, Fix with Claude and the other buttons that put text in a message box).

## Related

- [Conversation window](help:conversation)
- [Error inbox](help:errors)
- [Handoff to a fresh session](help:handoff)
- [Clipboard history](help:clipboard)
