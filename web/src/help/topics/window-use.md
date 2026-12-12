---
id: window-use
title: Window use
kind: feature
feature: window-use
covers:
  - server/src/features/window-use/
  - web/src/features/window-use/
keywords: window use, count, usage count, which windows, windows never used, how often, local count, default layout, too many windows, telemetry, nothing is sent, reset the counts
stamp: 06ced0210223
---
# Window use

CodeWorks has many kinds of window. Window use keeps a plain count of which kinds you add and bring to the front, so you can see which ones you never open before you choose what goes in a default layout. The counts stay on this server. Nothing is sent anywhere. It is a switch in [Settings](help:settings) › Features, in the **Sessions and cost** group, and the card with the counts sits under that switch. It is off to start with.

## How to open it

Open [Settings](help:settings), go to **Features**, and find **Window use**. While it is on, its card shows the counts right under the switch.

## Walkthrough

1. Use CodeWorks as you do. Each time you add a window (from **Add window**, a group, a command in the [Do Anything box](help:do-anything), or because a link or a file asked for one) that window kind is counted. Each time you bring a window to the front (a click on its tab or in it) it is counted too, at most once an hour for each kind and project.
2. Open the card. **Windows used** lists each kind with how many times it was added by hand, as part of a group, by a link, and brought to the front, and when it was last used, most used first.
3. **Never used here** lists the kinds with no count at all.
4. **Reset the counts** asks once more ("Click again to reset") and then forgets everything.
5. To stop counting, turn the switch off. Counting stops at once. The old counts stay until you reset them.

## What each part does

- **What is kept.** For each kind of window: how many times by hand, as part of a group, by a link and brought to the front, and the first and last time. That is all. No project, folder, session, name or text is kept, and the page sends only the kind and how it came up.
- **What is not counted.** A window that was already there when a saved or standard layout opened, a window moving to another screen, and a layout change. Only an add, or a window brought to the front, counts.
- **The main window only.** The extra screens have no top bar, so what you do in a window on Screen 2 or 3 is not counted.
- **At most 64 kinds** are kept, and at most 240 counts a minute are taken, so a page that went wrong cannot fill the database.

## Tips and limits

- **It is your own use.** The counts say what you do, not what a class or a colleague would. Use them to choose defaults; do not drop a window only because it shows few uses. A window that is rarely used but important (the Error inbox, Waiting On You) should stay.
- **It never hides or removes a window.** Counting changes nothing else in CodeWorks.
- **A server of its own counts for itself.** A count on any server stays on that server and is not sent to anyone.
- Assumptions written down for this first version: it is off to start with in the clean edition; the front count is limited per tab (reloading the page starts the hour again); the switch is the off switch.

## Related

- [Windows in a worksheet](help:windows): adding windows.
- [Do Anything box](help:do-anything): another way to add a window.
- [Settings](help:settings): the switch and the card.
