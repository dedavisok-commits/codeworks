---
id: window-groups
title: Window groups and the first-run tour
kind: feature
covers:
  - web/src/win/groups.ts
  - web/src/win/parts/GroupMenuItems.tsx
  - web/src/win/fitMenu.tsx
  - web/src/win/parts/Tour.tsx
  - web/src/win/parts/tour.ts
  - web/src/win/parts/MinimizedBar.tsx
keywords: window group, group, groups, tab, tabs, tabbed, join, join with, split off, split off this tab, move tab left, move tab right, reorder tabs, close tab, close group, add as a tab, ready-made group, inbox, watch, plan group, code group, web group, notes group, tools group, design group, android group, standard layout, classic 4 x 2, tour, first-run tour, take the tour, replay tour, tourDone
screenshots: v2-groups-step-menu.png, v2-groups-step-tabs.png, v2-groups-step-join.png, v2-groups-tour-step.png
stamp: 5c958357f8e5
---
# Window groups and the first-run tour

A window group is one spot on the worksheet that holds several windows as tabs. Only the tab in front is shown; the others wait behind it and keep what they were doing. Groups let a worksheet hold many windows without a crowd of small ones.

## How to open it
- **Add window** in the Sessions menu bar lists the ready-made groups under the single windows (on an extra screen, the **Add window** on that screen's bar does the same).
- Any window's name ▾ menu has **Join with**, and a window that is already in a group also has **Split off this tab** and **Move tab left** / **Move tab right**.
- With the groups under every single window, **Add window** and a window's name ▾ menu are long lists. Each opens on the side of its button with more room (a window low on the screen gets its ▾ menu above its name) and is never taller than that room: a longer list scrolls inside itself, so no kind or group is ever off the screen.
- The tour starts by itself the first time you open a worksheet, and **Take the tour** in [Help](help:help) plays it again.

## Walkthrough
1. **Add a ready-made group.** Click **Add window**. Below the single windows, under a line and the heading "Window groups", each group shows its name in bold followed by its windows. Click one, for example **Inbox**. The group appears floating in the middle of the worksheet, in front of the others, with its front tab showing.

   ![1: the Inbox group in the Add window menu, under the Window groups heading](shot:v2-groups-step-menu.png)
2. **Switch tabs.** Click a tab's name in the group's header. The tab in front has a white underline and bold text. A tab you have not looked at yet starts when you first bring it to the front; after that it stays running while it is behind, so a Terminal tab keeps its session.

   ![2: the tab in front; 6: the ✕ that closes one tab; 7: the ✕ that closes the whole group](shot:v2-groups-step-tabs.png)
3. **Join two windows.** Press on the empty part of one window's header and drag it over the header of another window. The guide says **Add as a tab**, with a bar showing where the tab will land. Let go. Both are now tabs of one spot.

   ![3: the guide over the Activity window's header says Add as a tab while a window is dragged onto it](shot:v2-groups-step-join.png)
   - Or, without dragging: open a window's name ▾ menu › **Join with** ▸ and pick another window. The list names each window by its front tab, A to Z, and a group shows a count such as "Waiting On You (3 windows)".
4. **Reorder the tabs.** Drag a tab sideways along the header, or open the window's name ▾ menu › **Move tab left** or **Move tab right**.
5. **Split a tab off.** Drag the tab out of the header and drop it on a worksheet edge or anywhere else, as for any window (see [Windows in a worksheet](help:windows)). Or open its name ▾ menu › **Split off this tab**. It becomes a window of its own beside the group.
6. **Close one tab.** Click the **✕** on that tab. The group shows the next tab (or, for the last tab, the one before it) and keeps its place and size.
7. **Close the whole group.** Click the **✕** at the right end of the header ("Close these N windows"). Every tab closes. The session keeps running either way.
8. **Move the whole group.** Drag the empty part of the header (not a tab) to dock, swap or float the whole spot. The drag label reads like "Inbox (3 windows)".

## What each part does
**The group's header** is its tab strip:
- **Tabs**: a colour chip, the window's name and a **✕**. The front tab is underlined and bold. Tab text is always white.
- The move button (a monitor with an arrow, where extra screens work): moves the front window only to another screen, as **Move this window to** does; its help names that window, like "Move Files (the front tab) to Screen 2" (see [Extra screens](help:screens)).
- **−**, the percent, **+**: the text size of the front window only.
- **Group ✕**: closes all the windows of the spot.
- **Name ▾** menu, in this order: every kind of window (A to Z) to switch the front tab to it; **Join with** ▸; **Split off this tab**; **Move tab left**; **Move tab right**; **Move this window to** ▸ (**Main**, **Screen 2**, **Screen 3**); then **Help for this window**. On a plain window, **Split off this tab** and the two **Move tab** items are left out, and the screen item is called **Move to**.

**Where a dragged window or tab lands** (the guide's label):
- **Add as a tab**: over another window's header. The tab goes at the pointer.
- **Move tab here**: over the header of its own group. The tab moves within it and comes to the front.
- Dropped in the middle of another window: they swap places. A dragged tab takes the other window's spot as a plain window, and that spot's windows go into the group the tab left, so nothing is left floating.
- Dropped on a docked window's own header: nothing happens.
- Dragged off its header: the window floats where you let go.

**The ready-made groups** (Add window lists them A to Z; the tabs are in this order, left to right; the one in front when added is marked):
- **Code**: Files, Code, Changes, Database. (While the Database window's feature is off, Add window leaves it out; a layout that already has it shows a note in its place.)
- **Design**: Design board, Flowchart, Artifacts.
- **Inbox**: Waiting On You, Ask AI, Error inbox, Handoff Desk, Finished work. (While the Handoff Desk's or the Finished-work queue's feature is off, Add window leaves that window out; a layout that already has it shows a note in its place.)
- **Notes**: Notepad, Timeline & notes.
- **Plan**: Plan, To-do & plan (in front), Up next, Future ideas.
- **Tools**: Tools & connectors, Mods.
- **Watch**: Activity, Status & helpers.
- **Web**: Preview, Browser, Dev Console.
- **Android**: Phone, Logcat, Android builds, Mobile flows. Offered only while **Settings › Features › Android tools** is on ([Android tools](help:android)).

A window a group names that this CodeWorks doesn't have (one that arrives with a later version) is simply left out of the group until it arrives; the groups you add from then on include it. A group with fewer than two windows this CodeWorks can show is not offered in Add window (the single window is already in the list). Groups you already have are never rewritten.

**The standard layout** is what a project with nothing saved (and no [startup default](help:layouts)) opens with: three columns. The first has the Conversation over the Inbox group. The second has the Terminal over the Watch group (Activity in front). The third has the Plan group (To-do & plan in front), the Code group (Changes in front) and the Web group (Preview in front). Click **Layout ▾** › **Reset to standard layout** to put it back. **Classic 4 × 2** in the same menu gives the older eight single windows in four columns (see [Layouts and templates](help:layouts)).

**Groups on extra screens**: a window's **Move to** moves only the front window out of a group, floating, to the screen you pick; the other tabs stay where they were. The Layout menu and **Add window** work the same on a screen (see [Extra screens](help:screens)).

**Templates and restarts**: a layout keeps its groups, their tab order and which tab is in front. A saved layout, a template and the startup default all load with their tabs; a layout saved before groups existed loads exactly as it was. Applying a template gives every window a new identity but keeps the same tab in front. Your arrangement is saved by itself, so a restart of CodeWorks or a new session in the project opens the groups as you left them.

**The first-run tour** is a short walkthrough with a dimmed page, a ring around the thing being explained, and a card with **Next**, **Back** and **Skip tour**. It runs once per install, on the main window's Sessions page, as soon as a worksheet is open. It has up to six steps: your session tabs along the bottom, the Conversation, the Terminal, a spot that holds several windows as tabs, **Add window** and **Layout**, and **Help**. The **Help** step also has one line with a link to Anthropic's free course Claude Code 101 ("New to Claude Code?"); it opens in a new tab, and CodeWorks stays where it was (the same line is in both starting roles). With the "Guide me" starting role ([Role presets](help:role-presets)) the tour has the same number of steps, but the step about windows as tabs is replaced by a **Preview** step (and the Add window step adds that the menu starts short). The tour keeps the role it started with. A step whose thing isn't on the screen is left out, and the card says "Step n of N" for the steps actually shown.

![The tour's fourth step: the cut-out round a group's tab strip and the card with Skip tour, Back and Next](shot:v2-groups-tour-step.png)
- **Finish**, **Skip tour** and the Esc key all end the tour, and it does not start by itself again.
- To play it again: open [Help](help:help) and click **Take the tour** (or the link below). It goes to the Sessions page first, and saves nothing, so it never changes whether the first-run tour has been seen.

[Take the tour](action:tour)

## Tips and limits
- A tab you drag onto a header goes where the guide's bar shows; if you let go over the middle of a window instead, the two swap places (see above).
- Several tabs can be the same kind of window, for example two Files tabs on different files.
- A group minimizes, maximizes and snaps as one, like a single window ([Windows in a worksheet](help:windows)): its header has Minimize (when it floats) and Maximize just before its **✕**, and double-clicking its tab strip's empty part or its front tab maximizes or restores it. Double-clicking a tab behind the front one only brings that tab to the front. Minimized, it is one chip ("Inbox · 3 windows").
- A tab behind the front one keeps running, so a long Terminal or Preview tab does not restart when you switch away and back.
- Save a file you are editing in a Files tab before you close it or the group (the close does not ask first).
- Extra screens never show the tour; it runs only in the main window. On an extra screen the **Take the tour** link shows as plain text.
- The tour is not shown on a phone.

## Related
- [Windows in a worksheet](help:windows)
- [Layouts and templates](help:layouts)
- [Extra screens](help:screens)
- [Help](help:help)
