---
id: screens
title: Extra screens
kind: feature
covers:
  - web/src/win/screens/ScreensGroup.tsx
  - web/src/win/screens/ScreenShell.tsx
  - web/src/win/screens/index.ts
  - web/src/win/screens/registry.ts
  - web/src/win/screens/route.ts
  - web/src/win/screens/placement.ts
  - web/src/win/screens/follow.ts
  - web/src/win/screens/move.ts
  - web/src/win/screens/owner.ts
  - web/src/win/screens/protocol.ts
  - web/src/win/screens/bus.ts
  - web/src/win/pages/Workbook.tsx
keywords: screens, extra screen, second monitor, other monitor, more windows, screen 2, screen 3, add screen, move to, move button, move to the other screen, follow along, remember this monitor, close screen, reopen, pop-ups, popup blocked, monitor
screenshots: v2-screens-main.png, v2-screens-screen2.png, v2-screens-step-add.png, v2-screens-step-bar.png, v2-screens-step-moveto.png, v2-screens-step-chip.png
stamp: 8b5e16761fff
---
# Extra screens

Extra screens give one session more room. Screen 2 and Screen 3 are more CodeWorks windows that you put on your other monitors, each holding more of the same session's windows. They follow the session tab you pick in the main window, so there's nothing to switch on them.

## How to open it
- On the Sessions page of the main CodeWorks window, click **Add screen** in the menu bar. The first click opens Screen 2, the next one Screen 3.
- A chip beside **Add screen**, such as **Screen 2 · 3 windows** or **Screen 2 · reopen**, opens a screen that is closed.

## Walkthrough
1. Open a session on the Sessions page and click **Add screen**. A new CodeWorks window opens (the first time, usually near the main one), with **Screen 2** at the left of its slim top bar.

   ![1: Add screen (once Screen 2 is open, the chip beside it reads Screen 2 · open)](shot:v2-screens-step-add.png)
2. Drag that window to your other monitor (and maximise it there if you like).
3. Click **Remember this monitor** on its bar (shown while the PC has more than one monitor). Your browser asks once for permission to see your monitors; allow it. From then on Screen 2 goes back onto that monitor whenever it opens.
4. Put windows on it. Click **Add window** on the screen's bar to add one there, or, in the main window, click a window's move button (the monitor with an arrow, just left of its **−**), or open its menu (its name ▾) › **Move to** › **Screen 2**. Dock and resize them as on any worksheet (see [Windows in a worksheet](help:windows)).

   ![1: Screen 2's slim bar; 4: Add window; 7: Close screen](shot:v2-screens-step-bar.png)

   ![4: a window's name ▾ menu › Move to › Screen 2](shot:v2-screens-step-moveto.png)
5. Switch session tabs in the main window: the screen switches along and shows its own windows of that session. Each project remembers what each screen shows.
6. Need still more room? Click **Add screen** again for Screen 3.
7. Done with a screen? Click **Close screen** on its bar. Its windows stay saved for each project, and the main window's chip, for example **Screen 2 · 4 windows**, brings it back with them.

   ![7: after Close screen, the chip that brings the closed screen back, with the number of windows it holds](shot:v2-screens-step-chip.png)

## What each part does
![The main window's Add screen button, and the chip that says Screen 2 · open](shot:v2-screens-main.png)

**In the main window** (Sessions menu bar):
- **Add screen**: "Open another CodeWorks window for more of this session's windows, to put on another monitor". It opens the lowest screen that isn't open yet. It is greyed out when both are open ("Screen 2 and Screen 3 are both open"), and in a second CodeWorks window of the same browser ("Another CodeWorks window in this browser has the screens").
- **Screen 2 · open**: the screen is open. "A window's menu › Move to puts windows there."
- **Screen 2 · opening…**: the new window hasn't reported in yet.
- **Screen 2 · reopen** (amber): the screen didn't report in within 4 seconds of being opened, usually because the browser blocked the window: it doesn't allow [pop-ups](help:glossary#pop-up) (windows a page opens by itself) for CodeWorks. Click it to open the screen. "To have screens come back by themselves, allow pop-ups for CodeWorks in the browser's site settings."
- **Screen 2 · 3 windows**: the screen is closed and holds 3 windows for this project. Click to open it with them. A closed screen that holds nothing for this project has no chip.
- In every window's menu: **Move to** › **Main**, **Screen 2**, **Screen 3**. "(here)" marks the screen the window is on; "(opens it)" marks a closed screen, which opens first.
- In every window's header, just left of **−**: the move button (a monitor with an arrow), a one-click **Move to**. In the main window it reads "Move this window to Screen 2 (opens it)" while no screen is open, then "Move this window to Screen 2" (or Screen 3, when only Screen 3 is open). With Screen 2 and Screen 3 both open it reads "Move this window to another screen" and the click opens a small menu: **Screen 2**, **Screen 3**.

![A window of the session floating on Screen 2: the Activity window, moved there from the main window (its move button, the monitor with an arrow left of −, now takes it back to Main)](shot:v2-screens-screen2.png)

**On a screen's bar**, left to right:
- **Screen 2** (or **Screen 3**): which screen this is. Its browser title reads "CodeWorks · Screen 2 · " and the session's name.
- The connection dot: green "Connected to this server", red "Reconnecting…".
- The session's status dot and name: the session the main window shows. "No session" when there's none.
- **Add window ▾**: adds a window of the kind you pick to this screen, floating. The kinds are listed A to Z, as in the main window's Add window.
- **Layout ▾**: the Columns × Rows grid maker, as in the main window but without **Reset to standard layout** and **Classic 4 × 2** (see [Layouts and templates](help:layouts)).
- **Remember this monitor**: "Lets CodeWorks put this screen back on this monitor after a restart (your browser asks once)". Shown while the PC has more than one monitor and the browser hasn't been asked yet. A blue tip under the bar says the same: "Drag this window to the monitor you want, then click Remember this monitor so CodeWorks can put it back there after a restart (your browser asks once)." Its ✕ hides the tip.
- **New version · Reload** (green): CodeWorks was updated; reloads this screen onto the new version. (The main window's **New version available · Reload** reloads every window at once.)
- Reload (the round arrows): "Reload Screen 2". Only this screen reloads.
- **Close screen**: "Close this screen. Its windows stay saved for this project: its chip in the main window's Screens group brings them back."

**A window's move button on a screen**: "Move this window to Main" takes it back to the main window in one click. While the other screen is open too, it reads "Move this window to another screen" and opens a small menu: **Main** and that screen. While the main window isn't there (closed, or reloading), Main can't be picked: the button is greyed out ("Move this window to Main (the main window isn't there right now)"), and in the menu **Main** is.

**Help on a screen**: a screen has no menu bar, so a window's menu › **Help for this window** opens [Help](help:help) over the screen's windows, at that window's topic. It has the keyboard while it is open; **Close help** (top right) or Esc closes it, and the main window's page is left as it was.

**Messages a screen shows**:
- "Waiting for the main CodeWorks window…": the main window hasn't said yet what it shows.
- "No session open in the main window." and "Open one there, and this screen shows its windows."
- "Opening …" with the session's name.
- "Nothing on Screen 2 for … yet." and "Use Add window above, or a window's menu › Move to › Screen 2." The first time a screen opens for a project it is empty, unless your startup default template has a part for that screen.
- "The main CodeWorks window is closed. This screen closes in a few seconds unless it comes back."
- "Screen 2 is already open in another window." A second copy of a screen closes itself after 3 seconds.
- "Screens need Chrome or Edge on a computer."
- "This session has ended" and "Its tab closes in the main window."

## Tips and limits

- While the main window is [presenting](help:projector), every extra screen shows only a notice that it is blank (no session name, no windows) until the main window stops.
- The main window is in charge: it has the worksheet tabs and decides which session the screens show. Screens have no tabs, no menu bar, no top bar alerts, no desktop notifications and no keyboard shortcuts of their own.
- **Move to**, and the move button in a window's header, move the same window (from a [group of tabs](help:window-groups), only the front window; the other tabs stay where they were): it keeps its kind and text size, and a Browser window keeps its page and its Pick notes. It lands floating on the other screen, at the same spot if it was floating, in the middle if it was docked. A Files window with unsaved edits, or a window holding a question-card answer you started and haven't sent (Conversation or Interview), asks first: "This window has unsaved changes. Moving it to another screen loses them. Move it anyway?" If the other screen doesn't answer within 3 seconds, the window comes back and the worksheet says why ("Couldn't move the window: …").
- A maximized floating window moved to another screen lands maximized there, and a snapped one in the same half or quarter (dragged away, it still gets its own size back). A docked window, maximized or not, and the front window of a group land restored, where new windows go; a maximized group stays maximized here without that tab. A minimized window can't be moved (its title bar isn't showing): bring it back first.
- Each screen has its own **Minimized** bar, at the right of its bar, for the windows minimized on that screen ([Windows in a worksheet](help:windows)); its Minimize button says "at the top".
- When a screen first shows a session, it leaves out the kinds of window the main window or the other screen already shows for it, so no window appears twice.
- Things that open a window find the screen that has it: a file link opens in the Files window wherever it is, text for the message box (a dropped file, Send to Claude) goes to the Conversation window wherever it is (if that window's message box can't take it just then, it isn't lost: it goes where it would with no Conversation window there, a saved draft of the box or Claude's input line), and **Allow** answers a question shown on any screen.
- Sessions start and end only in the main window, on Home: in a Conversation window on a screen, a handoff's **Start the new session** is greyed out ("Sessions start on Home: use this button on the main screen") ([Handoff](help:handoff)). A mouse move or key on a screen counts as looking at the session, for the [catch-up card](help:catch-up), just as in the main window.
- Reloading the main window (F5, Ctrl+R or its Reload button) leaves the screens open; they wait up to a minute for it. **New version available · Reload** reloads them all, so every window runs the same version.
- Closing the main window: the screens close themselves about 10 seconds later and come back the next time you start CodeWorks. They reopen by themselves only when the browser allows pop-ups for CodeWorks; otherwise click each **Screen N · reopen** chip.
- **Close screen**, or closing the screen's window with its own ✕, counts as closing it on purpose: it stays closed at the next start. A reload of the screen doesn't count.
- Where a screen opens: on its remembered monitor (after **Remember this monitor**), else where it was last time, else, the first time and once the monitors are known, filling a monitor with no CodeWorks window on it, else near the main window. If its monitor is unplugged, it opens near the main window.
- Each PC remembers where its own screens go. The windows each screen holds for each project, and the templates, are shared by all your devices.
- On a computer that has never had a screen (the laptop, say), the main window also shows, as floating windows, the kinds of window another PC keeps on its screens for this project that the main window doesn't show already, so nothing is missing there. They aren't saved into the main window's layout.
- Only one CodeWorks window per browser leads the screens. In a second one (another tab or app window), **Add screen** is greyed out and windows have no **Move to**, until the first one closes.
- An "Interview me" session's screens start empty and are never saved.
- Theme and text size changes reach the screens at once.
- Not available: phones and tablets (no screen buttons there), more than two extra screens, worksheet tabs on a screen, and dragging a window from one monitor's CodeWorks window to the other's. Use **Move to**; dragging across monitors is parked as a future option.

## Related
- [Windows in a worksheet](help:windows)
- [Layouts and templates](help:layouts)
- [Sessions and worksheet tabs](help:sessions)
- [The top bar](help:top-bar)
