---
id: projector
title: Projector layout
kind: feature
feature: projector
covers:
  - server/src/features/projector/
  - web/src/features/projector/
keywords: projector, present, presenting, presentation, classroom, class, lecture, demo, share screen, hide, private, usage numbers, account name, email, pause mark, stop, exit presenting, teacher, professor, education
stamp: fd0a54734e45
---
# Projector layout

A classroom projector shows everything on your screen: the usage bars, the account name, the tabs of your other sessions (maybe a grading session or another course), alerts that carry a session's name. **Present** turns CodeWorks into something safer to put on a projector. It shows one session's [Conversation](help:conversation), Changes and [Preview](help:preview) windows and almost nothing else. It is part of the **Education** features (Settings › Features).

## How to open it

1. Open the session you want to show, so its worksheet is in front.
2. In the top bar press **Present**, then **Present this session**.
3. To leave, press **Exit presenting** at the right of the slim bar. Your own layout comes back exactly as it was.

## Walkthrough

1. Press **Present** and pick **Present this session**. The top bar shrinks to a slim bar and the worksheet becomes three windows side by side: Conversation on the left, Changes in the middle, Preview on the right.
2. Teach as usual: type in the message box, read the diff, open a page in Preview with its **Port**, **Path** and **Go** boxes.
3. Watch the small round **pause mark** at the right of the bar. It is green while there is plenty of your 5-hour usage left, amber from 70% used and red from 90%, and grey when CodeWorks has no fresh reading. It never shows a number or a name. Press it for **Stop this turn**.
4. Press **Exit presenting** when the class is over.

If you reload the page (Ctrl+R) while presenting, it comes back still presenting, never with everything showing. It also keeps the layout you left, to give back on Exit.

## What each part does

- **The slim bar**: the CodeWorks logo, the presented session's own name, the pause mark and **Exit presenting**. Nothing else of the top bar is drawn at all: not the usage bars, the account tag, the alert buttons, the tokens chip or the clipboard.
- **The three windows**: nothing but Conversation, Changes and Preview is allowed while presenting. If a link or a request tries to open another kind (a Terminal, say), that window is taken out again at once. The Terminal is left out on purpose: it shows exactly what Claude Code prints, which can include the signed-in email.
- **No tabs along the bottom**: they name your other sessions, so only the presented session is shown. Another session cannot come to the front while presenting.
- **The pause mark** reads the same 5-hour reading as the usage bars of the session's own Claude account. **Stop this turn** presses Escape in the session, the same as the Conversation window's own stop: it ends what Claude is doing now and can cut off a command that is running. It is never automatic.
- **Left out inside the windows**: the Conversation window's context meter (it prints token counts), its account banner, **Account** button and **Clipboard** button; Preview's **Detected ports** list (it names web servers of your other projects).
- **Features' extras are left out**: a feature's strip, tab, card or banner in these windows (the Session mail strip, the "Which session?" tab) is not drawn while presenting, because it can name other sessions. A feature can opt in when it shows only the presented session's own things.
- **The session ends while you present** (or you hide it): you keep presenting, and the windows show "This session has ended. Press Exit presenting." with no Resume button. After `/clear` the presentation follows the session to its new id. Only switching the feature off ends it by itself.
- **Not allowed while presenting**: Move to (another screen), Preview's **Open in Browser window**, New session, the Clipboard history (it stays quietly in the background), Preview's **Pick**, **Mark up** and **Snap before**, and the **Project** list in Files and Changes.
- **No notifications, banner or keyboard shortcuts**: browser notifications and the "needs you" banner carry session names, so they are off while presenting, and so are the key shortcuts that open Settings or the session history. The tab title says only "CodeWorks".
- **Extra screens go blank**: while the main window presents, [Screen 2 and Screen 3](help:screens) show only a notice, with no session name and no windows.
- **Save the Projector layout as a template**: the **Present** menu can save the three-window arrangement as a [layout template](help:glossary#layout-template) named Projector. Saving over an existing Projector template asks first, and failures are shown beside the button. Choosing it under **Apply template** starts presenting that session. It never replaces the layout the project remembers, and it can't be the **Startup default** (picking it there changes nothing; the startup default stays as it was).

## Tips and limits

- **It hides CodeWorks' own parts, not what is written in the windows.** The Conversation shows tool output, file paths and anything Claude prints; the Changes window shows file names and, in its commits, the author names. Read the first screen before you share it.
- **The pause mark can be minutes old.** The reading arrives when Claude finishes a turn, and every few minutes otherwise. A green dot does not promise fuel for the next ten minutes.
- **Assumptions this was built on**: one session is presented at a time; the main window is the only one that presents; the windows are Conversation, Changes and Preview; the Terminal is out. Say if a lesson needs another window.
- **A tab that could not read its project's layout** is not presented until it has; the menu item stays greyed.
- **Switching Education off** while presenting ends it and brings the full bar back.
- **A held command**: the cards that ask you to approve a risky command or a new package are not drawn (they show the raw command). Instead the Conversation window shows one line, "A command is waiting for your approval. Press Exit presenting to answer it."
- **No Minimize**: while presenting, floating windows have no Minimize (neither the dash in the title bar nor the menu item), because the Minimized bar sits in the worksheet tabs bar, which is hidden then. A floating window that was already minimized when presenting started can't be reached from there until you exit presenting; only a file link, Send to or text put into the message box brings it back meanwhile. Maximize works as usual ([Windows in a worksheet](help:windows)).
- Presenting does not stop your sessions and CodeWorks never refuses one because you are presenting, but a session that needs your answer waits until you exit.

## Related

- [Layouts and templates](help:layouts)
- [Extra screens](help:screens)
- [Conversation window](help:conversation)
- [Preview window](help:preview)
