---
id: windows
title: Windows in a worksheet
kind: start
covers:
  - web/src/win/windowFilter.ts
  - web/src/win/ShowAllWindows.tsx
  - web/src/win/pages/Workbook.tsx
  - web/src/win/docking.ts
  - web/src/win/workbook.ts
  - web/src/win/editionViews.ts
  - web/src/win/views.tsx
  - web/src/win/Shell.tsx
  - web/src/win/kindFeature.ts
  - web/src/win/views/styles.ts
  - web/src/win/views/shared.tsx
  - web/src/win/winctl.ts
keywords: maximize, minimize, restore, snap, half, quarter, resize edge, corner, double-click title bar, double-tap, minimized bar, windows 11, window group, tabs, join with, split off, window, windows, add window, dock, docking, undock, float, floating, drag, drop, swap, resize, column, row, text size, zoom, bigger text, smaller text, close window, window menu, change window, move to, move button, move to the other screen, header, active window
screenshots: v2-win11-header.png, v2-win11-minimized.png, v2-win11-snap-zones.png, v2-docking-guide.png, v2-fix-independent-resize.png, v2-screens-screen2.png, v2-windows-step-add.png, v2-windows-step-float.png, v2-windows-step-dock.png, v2-windows-step-resize.png, v2-windows-step-header.png, v2-windows-step-menu.png
stamp: 1ac26423615a
---
# Windows in a worksheet

Each worksheet is made of windows, and a spot can hold several of them as tabs ([Window groups](help:window-groups)): the Conversation, the Terminal, Files, Preview and the other kinds listed below, each showing one part of the session. You choose which windows a worksheet has, where they sit, how big they are and how big their text is.

## How to open it
- Windows live on the Sessions page: open a session (see [Sessions and worksheet tabs](help:sessions)) and its worksheet shows its windows.
- **Add window** in the Sessions menu bar adds one. On an extra screen, **Add window** is on that screen's own bar. Its list of kinds is in alphabetical order (A to Z by name), and so is the list in a window's own name ▾ menu, so a kind is always in the same place. A kind that a [feature](help:features) adds is offered only while that feature is switched on. With the "Guide me" starting role ([Role presets](help:role-presets)) the list starts short; its last row, **Show all windows (N more)**, lists every kind (and **Show the short list** goes back). No window is ever taken away, and the list stays A to Z.

## Walkthrough
1. **Add a window.** Click **Add window** in the Sessions menu bar and pick a kind (the list is A to Z). The new window appears floating in the middle of the worksheet, in front of the others, with "floating · drag me to dock" in its header. Each further one lands a little lower and further right.

   ![1: Add window and its list of kinds](shot:v2-windows-step-add.png)

   ![The list of kinds, A to Z](shot:v2-addwindow-az.png)

   ![1: a new window floats, with "floating · drag me to dock" in its header](shot:v2-windows-step-float.png)
2. **Dock it.** Press on the empty part of its coloured header (not on its buttons) and drag. A blue area shows where the window will go, with a label such as **Dock below** or **Swap places** (all labels are listed below). Let go to drop it there.

   ![2: dragging a header over a window's lower part shows the blue area and its label, here Dock below](shot:v2-windows-step-dock.png)
3. **Float a window.** Drag a window by its header and let go where no blue area shows: it floats right there, over the others.
4. **Resize.** Drag the thin bar between two columns to make them wider or narrower, or the thin bar between two windows in one column to make them taller or shorter. Each column splits its own height, so only the two windows beside the bar change. A floating window resizes from any edge or corner, as in Windows 11: rest the pointer on its edge and it turns into a two-headed arrow, then drag. On a touch screen the edges and corners are a little wider, so a finger can take them.

   ![4: the thin bar between two columns, and the one between two windows of a column](shot:v2-windows-step-resize.png)
5. **Set the text size of one window** with **−** and **+** in its header. The number between them is its size now.

   ![5: − and + for the window's text size; 6: the window's name ▾; 8: the move button, to another screen; 10: Maximize (step 10); 9: ✕ closes the window](shot:v2-windows-step-header.png)
6. **Change what a window shows**: click its name in the header (the one with ▾) and pick another kind. It keeps its place and size.
7. **Join windows as tabs**: drag a window's header over another window's header (the guide says **Add as a tab**), or open its name ▾ menu › **Join with** ▸ and pick the other window. See [Window groups and the first-run tour](help:window-groups).
8. **Send a window to another screen**: click the move button in its header (the monitor with an arrow, just left of **−**; 8 in the picture at step 5). From the main window it goes to Screen 2 (opening it first if it isn't open), or to Screen 3 when only Screen 3 is open; from Screen 2 or 3 it goes back to Main. When two screens make sense (Screen 2 and Screen 3 both open), the click opens a small menu of them. Or use its name ▾ › **Move to** › **Main**, **Screen 2** or **Screen 3** (see [Extra screens](help:screens)).

   ![6: the name ▾ menu; 7: Move to, for another screen (the last item is Help for this window)](shot:v2-windows-step-menu.png)
9. **Close a window** with **✕** at the right end of its header. Only the window closes; the session keeps running, and the windows around it grow to fill the gap.
10. **Maximize a window**: click the square just left of **✕**, or double-click (double-tap on a touch screen) the empty part of its title bar. It fills the whole worksheet, between the menu bar and the worksheet tabs. The square turns into two squares, **Restore**: click it (or double-click the title bar again) and the window goes back exactly where it was, at its own size. Docked windows maximize too: the others stay where they are underneath (hidden, at their size), and come back when it is restored. Dragging a maximized docked window by its title bar puts it back in its column straight away, so where you let go decides where it goes. Dragging a tab out of a maximized group leaves the group maximized where it is while you drag, docked or floating, so its tabs stay put: a drop back on its own tabs moves the tab among them; a drop anywhere on the group floats the tab in front of it (nothing docks under a maximized window, where you couldn't see it). A tab of a maximized docked group dropped at the far left or right edge docks there in a new column, and every docked window shows again.

    ![10: Maximize (two squares while the window is maximized: Restore); 11: Minimize, just left of it; both just left of ✕](shot:v2-win11-header.png)
11. **Minimize a floating window**: click the dash just left of the square. It goes into the **Minimized** bar at the right end of the worksheet tabs (on Screen 2 and 3, at the right of that screen's bar), as a chip with its colour and name. Click or tap the chip to bring it back in front; the keyboard's focus goes to its title bar. A minimized window keeps running: a Terminal stays connected and keeps its size, a Files editor keeps its edits. Docked windows have no Minimize.

    ![11: the Minimized bar with a chip for each minimized window](shot:v2-win11-minimized.png)
12. **Snap a floating window**: drag it by its title bar to the very left or right edge of the worksheet and it fills that half; to a corner, that quarter; to the top edge, the whole worksheet. A frosted preview shows where it will land, and a label by the pointer names it. Let go to snap it there. Drag it away again and it gets back the size it had before. Or use its name ▾ › **Snap** ▸ and pick the half or quarter (handy on a tablet or with the keyboard).

    ![12: where a floating window snaps: the left and right halves, the four corners, and the top edge for the whole worksheet](shot:v2-win11-snap-zones.png)

## What each part does
![A floating Timeline & notes window being dragged over the Status & helpers window: the blue area says Dock below](shot:v2-docking-guide.png)

**The window header** (each kind has its own colour):
- **Name ▾** (the window menu): every kind of window, to switch this window to it; then **Join with** ▸ (put this window in a spot with another window as tabs). After **Move to** come the window controls: **Maximize** (or **Restore**); and on a floating window **Minimize**, **Snap** ▸ (**Left half**, **Right half**, **Top-left quarter**, **Top-right quarter**, **Bottom-left quarter**, **Bottom-right quarter**), **Dock at the left edge** and **Dock at the right edge**. In a group's header it also has **Split off this tab**, **Move tab left** and **Move tab right**, and **Move to** reads **Move this window to** and moves only the front window. Where extra screens work it also has **Move to** › **Main**, **Screen 2**, **Screen 3**: the screen the window is on says "(here)" and can't be picked; a closed screen says "(opens it)", and picking it opens that screen first. Last comes **Help for this window**, which opens [Help](help:help) at this kind of window's topic (on Screen 2 and 3, over that screen).
- **floating · drag me to dock**: shown on a window that floats over the others (cut short with … when the window is too narrow for it on one line, and left out of a header narrower than about 560 pixels; under about 360 pixels the percent between − and + goes too, so the buttons always fit).
- **The move button** (a monitor with an arrow, just left of **−**), where extra screens work, the same places as **Move to**: one click moves the window to the other screen. Its help names where: "Move this window to Screen 2", "Move this window to Screen 2 (opens it)" when Screen 2 isn't open yet, or "Move this window to Main" on a screen. When more than one screen makes sense (in the main window with Screen 2 and Screen 3 both open, or on a screen while the other screen is open too), it reads "Move this window to another screen" and the click opens a small menu of them. While the main window isn't there (closed, or reloading), Main can't be picked: on a screen the button is greyed out ("Move this window to Main (the main window isn't there right now)"), and when the other screen is open too, the button still opens its menu and only **Main** is greyed out there. In a group it moves the front window, and its help names it ("Move Files (the front tab) to Screen 2"). It asks first about unsaved changes, as **Move to** does.
- **−**, the percent, **+**: "Smaller text in this window" and "Bigger text in this window", from 60% to 250% in steps of 10%.
- **Minimize** (a dash, floating windows only): "Minimize: it waits in the Minimized bar at the bottom" (on Screen 2 and 3, "at the top", where that screen's bar is).
- **Maximize** (a square): "Maximize: fill the worksheet (or double-click the title bar)". While the window is maximized it is **Restore** (two squares): "Restore: back to its place and size (or double-click the title bar)".
- **✕**: "Close this window (the session keeps running)".
- **A group's header** is a row of tabs, each with a colour chip, the name and its own **✕**, with a **✕** at the far right that closes every window of the spot ("Close these N windows"). The − and + change the front window only. See [Window groups and the first-run tour](help:window-groups).
- The empty part of the header is the handle you drag: "Drag to move this window: drop on another window's edge to dock it, in its middle to swap, on its header to add it as a tab, or anywhere else to float it; double-click to maximize or restore".
- **The edges and corners of a floating window** take a drag to resize it (the pointer shows a two-headed arrow there). A maximized or minimized window has none, and docked windows resize with the thin bars between them.

**Where a dragged window goes** (the blue area's label):
- **Add as a tab**: over another window's header. The window joins that spot as a tab, at the pointer (over its own group's header it reads **Move tab here**).
- **Dock above** or **Dock below**: over the top or bottom part of another window. The two share that window's place in its column.
- **New column to the left** or **New column to the right**: over the left or right part of another window. The window becomes a column of its own on that side, and the two columns share the width the other window's column had.
- **Swap places**: over the middle of another window. The two trade places, and each place keeps its size. A floating window swapped with a docked one takes its place, and the docked one floats where the other was.
- **New column at the left** or **New column at the right**: at the very left or right edge of the worksheet (within 28 pixels of it), for a docked window or a tab dragged out of a group. The window becomes a new column there, and the other columns give up a share of their width. A floating window dragged by its title bar snaps at those edges instead (below); hold **Shift** as you let go to make it a new column there, or use its name ▾ › **Dock at the left edge** or **Dock at the right edge**. While another floating window is maximized, Shift does nothing there: the window only snaps, in front, since a new column would sit out of sight under the maximized one. For the same reason the name ▾ menu's **Dock at the left edge**, **Dock at the right edge** and **Dock beside** are greyed out while another floating window is maximized and showing: restore or minimize it first (or use **Snap** or **Swap with**). **Join with** ▸ greys out the docked windows then too, since the window would become a tab out of sight; joining a floating window, the maximized one included, still works.
- **Dock here**: when nothing is docked yet, in the middle of an empty worksheet (a dashed box, "Drop here to dock", shows where as soon as the drag starts). The window becomes the first column. Let go anywhere else and it floats there.

**Where a dragged floating window snaps** (a frosted preview, with a label by the pointer):
- **Left half** or **Right half**: the pointer at the very left or right edge of the worksheet (or past it).
- **Top-left quarter**, **Top-right quarter**, **Bottom-left quarter**, **Bottom-right quarter**: at the top or bottom end of those edges.
- **Fill the worksheet**: the pointer at the top edge (or above it): the window is maximized.
- The bottom edge snaps nothing. Dragged away again, a snapped or maximized window gets back its own size, under the pointer.
- No blue area: the window floats where you let go. While you drag a docked window, a label with its name follows the pointer and adds "· drop here to float" there. A floating window simply moves with the pointer.

**The active window**: the one you last clicked or typed in has a blue outline. A floating window you click or tap comes in front of the other floating ones (a maximized one too).

**The Minimized bar**: at the right end of the worksheet tabs bar (on Screen 2 and 3, at the right of that screen's bar), shown only while a window is minimized. "Minimized", then one outlined chip per window in the order they were minimized: its colour and name, or for a group its name and how many windows ("Inbox · 3 windows"). Its help says "Bring back the Files window". The chips never flash; they aren't session tabs. Many session tabs scroll sideways; the Minimized bar stays at the right end. It takes at most about two fifths of the bar's width, so the session tabs always keep room: with more chips than fit, the chips scroll sideways too. While you are [presenting](help:projector) the worksheet tabs, and this bar with them, are hidden, so floating windows have no Minimize then; on a tablet the bar is also hidden while the on-screen keyboard is up.

**No docked windows**: shown when nothing is docked. "Use Add window in the menu bar, then drag it by its header to the middle to dock it."

![The first column of a worksheet after a resize: the Conversation window was made taller, and the Changes window below it got shorter to make room](shot:v2-fix-independent-resize.png)

**The kinds of window** (each has its own help topic; the Add window list and a window's name ▾ list show them A to Z by name, while this list groups them by use):
- [Conversation](help:conversation): the chat with Claude, its message box, its questions and the progress meters.
- [Terminal](help:terminal): Claude Code itself, live, as in a terminal.
- [Activity](help:activity): every step this session took, with details.
- [Changes](help:changes): what changed in the project's files, and its commits.
- [Preview](help:preview): a web page that a program on this server serves on a port (a dev server Claude started, say), shown inside CodeWorks; you pick the port.
- [Status & helpers](help:status): the state, what the session is doing (its status line), model, mode, folder and context, and the helpers running with the task each was given.
- [To-do & plan](help:todo): Claude's step checklist and the project's plan, with estimates.
- [Artifacts](help:artifacts): every web page this project's sessions published on claude.ai, each with every version, as a saved copy, with Open on claude.ai and Copy link.
- [Code](help:code): a full code editor and debugger on the project's folder (code-server, free open-source software), with add-ons from CodeWorks' checked list.
- [Ask AI](help:askclaude): your list of questions for Claude.
- [Up next](help:upnext): jobs lined up for the session, sent one at a time when it is free.
- [Waiting On You](help:waitingonyou): everything in the project that only you can do, with Claude's links and steps, and Done, Explain more, Ask… and Handle it for me buttons, plus Check the list for the whole list.
- [Dev Console](help:devconsole): what the console helper does in this project: a live (watch only) picture of its browser, a Take the wheel button for a "Verify you are human" check, and the History of its jobs.
- [Timeline & notes](help:timeline): prompts, commits, errors and your pinned notes.
- [Design board](help:design): sketch boards Claude can read and draw on.
- [Files](help:files): browse and edit the project's files.
- [Flowchart](help:flowchart): diagrams of how something works, saved as text files in the project; drag boxes and arrows, and have Claude draw one from the code or build from one.
- [Browser](help:browser): a real Chrome (the normal build, which never tells sites it is automated) running on this server.
- [Tools & connectors](help:tools): the connectors, skills, plugins and agents this session has, and which ones it used.
- [Notepad](help:notepad): your notes for the project.
- [Error inbox](help:errors): errors collected from logs, tests, commands and pages.
- [Style guide](help:style): the project's colours, fonts and sizes.
- [Interview](help:interview): the question cards of an "Interview me" session.
- [Rules & memory](help:rules): the project's CLAUDE.md and Claude's memory.
- [Future ideas](help:ideas): the project's list of ideas for later, and the ones Claude suggests.
- [Mods](help:mods): find Claude Code mods, have each one checked, and turn it on for the project.
- [Plan](help:plan): the project's roadmap board (Idea, Planned, Building, Done, grouped into milestones) and the requirements Claude checks the work against.
- [Phone](help:phone): a connected Android phone or emulator (while Android tools is switched on, as for the three below).
- [Logcat](help:logcat): the phone's live log.
- [Android builds](help:builds): the Android app builds that sessions made.
- [Mobile flows](help:mobileflows): phone tests written as plain files, run on the test phone or a marked emulator.

![A window floating on an extra screen (the Activity window): its header has its name ▾, "floating · drag me to dock", − 100% + and ✕](shot:v2-screens-screen2.png)

### A window that needs a newer CodeWorks

When CodeWorks is updated with a new kind of window, a CodeWorks page that hasn't reloaded since (on another monitor, say, or the tablet) may meet that window in a saved layout. It can't show it yet, so it keeps it in its place with a grey header named **Needs a newer CodeWorks** and the words "This window needs a newer CodeWorks": "A newer version of CodeWorks added this window (…), and this page still runs an older one." Reload CodeWorks (the round arrows at the top right) and the window shows. Until then your layout is kept as it is, that window included. Its **Help for this window** opens this part of Help.

### A window of a feature that is turned off, or that this edition doesn't have

A layout can name a window that belongs to a feature that has since been switched off. It stays where it is, with a note: "This window belongs to a feature that is turned off", and under it "*the switch's name* is off. Turn it on in Settings › Features and this window comes back; until then it stays where it is, and your layout is kept as it is." The switch named is the one in Settings › Features that brings the window back, which isn't always the window's own name: the Phone, Logcat, Android builds and Mobile flows windows all name **Android tools**. A window of a feature that CodeWorks couldn't load (Settings › Features lists it with the reason), or of an always-on feature this CodeWorks doesn't have running, has no switch to turn on, so it says "This window's feature wasn't loaded" instead: "*the window's name* couldn't be loaded on this CodeWorks, so this window can't show.", then the reason when there is one, and "Your layout is kept as it is." A window whose kind this edition of CodeWorks doesn't have (a layout saved on another copy names it) says "This window isn't in this edition of CodeWorks": "It belongs to a part this edition doesn't have. Close it, or leave it: nothing else is affected."

## Tips and limits

- Every window's ▾ menu also has **Dock beside**, **Swap with** and **Float**, so a window can be moved without dragging ([Accessibility](help:accessibility)).

- While you are [presenting](help:projector) the Add window menu and a window's own menu offer only Conversation, Changes and Preview, and any other kind that gets in (from a link, say) is taken out again at once.
- CodeWorks saves your arrangement for the project by itself; the next session in that project opens the same way. See [Layouts and templates](help:layouts).
- You can have two windows of the same kind, for example two Files windows on different files.
- A drag starts only after the pointer moves a little (about 6 pixels; with a finger or pen on a maximized or snapped window, about 12, so a slip while double-tapping doesn't drag it), so a click on the header just makes the window active. A press on the header's buttons or name never starts a drag. On a touch screen a finger drags a group's tabs too (to move a tab within the bar or pull it out); the bar's tabs don't scroll sideways under a finger, so when a group has more tabs than fit, scroll its bar with the mouse wheel or its scroll bar.
- Rest the pointer on a header button and its explanation shows just above it (below it when there is no room above), on docked and floating windows alike. The explanation for a tab's × shows above that tab, so it doesn't cover the row of tabs. An explanation never takes a click or a tap: anything under it can still be clicked or tapped.
- A floating window can be as small as 260 × 160 pixels, on a wide screen too. Its place and size are kept as a share of the worksheet, so they follow along when the CodeWorks window changes size. It never goes off the worksheet: when the CodeWorks window is made too small for it, it is pulled back in.
- Maximized, minimized and snapped windows are saved with the project's layout, like everything else about the arrangement. Another device opening that project (a tablet, say) sees them the same way: a window minimized there waits in this Minimized bar too.
- A file link, Send to, text put into the message box (Send to, Fix with Claude, a Pick, a dropped file's path), or a request from Claude brings the window it goes to into view: back from minimized, uncovered from under a maximized window, its tab in front of its group, in front of the other floating windows. So a Pick or a Mark up from a maximized docked Browser window shows the docked windows again, the Conversation among them. With two Conversation windows, the one most in view is the one brought forward. A floating window that is both maximized and minimized stays maximized for when it comes back.
- A window that becomes floating (dropped away from the docking points, a tab dragged out of a group, **Float** in its menu, a docked window that swaps places with a floating one by **Swap with** or a drop in its middle, or one sent here from another screen) lands in front of the other floating windows, a maximized one too.
- A floating window shows at least 260 × 160 pixels even when its saved size is smaller (it was made small on a wider screen); resizing it starts from where it shows, so the edge you don't drag stays put.
- The order floating windows are stacked in (which one is in front), and the order of the Minimized bar's chips, aren't kept after a reload: they come back in their saved order, with the active one on top. After `/clear` they stay as they were.
- On a touch screen only the finger that started a drag moves it: a second finger landing, moving or lifting (on another title bar, or scrolling a Terminal) leaves the drag alone.
- Esc while you drag a window or resize its edge cancels it; the Esc goes nowhere else (not to Claude in a Terminal). A maximized window you were dragging by its title bar comes back restored, as **Restore** would put it (a docked one in its place, a floating one at its own size where it was, or in its snap if it was snapped before it was maximized); a snapped window stays snapped where it was, keeping the size it gets back when you drag it away; a tab dragged out of a maximized or snapped group leaves the group as it was. A drag that the browser cancels on its own (a tablet's swipe in from the edge, say) changes nothing either: a maximized window stays maximized, docked or floating; only a floating window that wasn't maximized stays where it was dragged to, unsnapped.
- There are no keyboard shortcuts for the window controls (Windows keeps Win+arrow keys for itself): use the buttons (Tab, then Enter) or the name ▾ menu.
- A maximized, minimized or snapped window can't be undone with a key either: use Restore, its chip, or drag it away.
- Save a file you are editing in a Files window (Ctrl+S or **Save**) before you close that window, switch it to another kind, switch to another worksheet tab (the tab you leave closes its windows and opens them again when you come back), or rearrange docked windows while it is one of them (docking, floating, swapping or closing one, a Layout **Apply**, **Reset to standard layout**, **Classic 4 × 2** or a template). Unsaved edits don't survive any of these, and none of them asks first. The same goes for an answer you started on a question card and haven't sent. Only **Move to** asks before it loses them.
- A Terminal window's − and + change the terminal's font size, on top of Settings › Terminal font size. Ctrl+= and Ctrl+- don't resize a Terminal window; use its − and +.
- A Browser window's text size is applied inside the page it shows.
- In a session whose folder isn't a project (a [folder session](help:glossary#folder-session)), Files, Changes, Notepad, Style guide, Rules & memory, Future ideas, Plan, Waiting On You, Dev Console, Artifacts, Code, Mods, Flowchart and Design board show "This folder isn't a project" instead (Files and Changes still let you pick a project at the top to look at that one). The Conversation, Terminal, To-do, Activity and Browser windows work as usual.


- Files dragged from a desktop computer onto the worksheet are uploaded to this server: see [Uploading files](help:upload).


- There's no undo for closing a window; add it again with **Add window**.
- A window can't be dragged onto the CodeWorks window on another monitor; use its menu › **Move to**. (Dragging across monitors is parked as a future option.)

## Related
- [Sessions and worksheet tabs](help:sessions)
- [Window groups and the first-run tour](help:window-groups)
- [Layouts and templates](help:layouts)
- [Extra screens](help:screens)
- [Conversation window](help:conversation)
- [Terminal window](help:terminal)
- [Uploading files](help:upload)
