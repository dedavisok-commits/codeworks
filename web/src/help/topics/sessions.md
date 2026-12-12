---
id: sessions
title: Sessions and worksheet tabs
kind: start
covers:
  - web/src/win/pages/Workbook.tsx
  - web/src/win/workbook.ts
  - web/src/win/win.css
  - web/src/win/theme.ts
  - web/src/win/parts/ContextGauge.tsx
  - web/src/win/parts/unseen.ts
  - web/src/win/Shell.tsx
  - server/src/services/contextGauge.ts
  - server/src/services/tmux.ts
  - web/src/App.tsx
  - web/src/shell/Overlays.tsx
  - web/src/win/parts/VanishAlerts.tsx
slots: worksheet.tab
keywords: minimized bar, minimized, helper tag, helper tab, close tab, tab x, hide session, hidden sessions, session label, project folder label, sessions, workbook, worksheet, worksheet tab, tabs, bottom bar, switch session, flashing tab, flash, yellow, neon green, blue, orange, needs you, rename tab, name a session, status dot, context bar, remove tab, session ended, vanished, linked back, two checks, allow, deny, stop claude, check mark, finished, not looked at yet, while you were away, done, test session, may be stuck, warning sign, stalled, also here, two sessions, same folder
screenshots: v2-hide-tab-label.png, v2-fix-sessions-4x2.png, v2-sessions-step-rename.png, v2-sessions-step-commands.png, v2-sessions-step-tabs.png, v2-sessions-step-needs.png
stamp: 9fae01803176
---
# Sessions and worksheet tabs

The Sessions page is a workbook, like an Excel file: every Claude session you open gets its own worksheet tab along the bottom, and each worksheet holds that session's windows. The colours of the tabs tell you at a glance which session you are in and which ones are waiting for you.

## How to open it
- Click **Sessions** in the menu bar at the top. The number after it, as in **Sessions (2)**, is how many worksheet tabs are open.
- Open a session from Home: **Open** on a running session, **Resume** on an ended one, **Bring into CodeWorks** on one running elsewhere, **Continue last**, **New session**, a session's name under **Needs you** or **Running now**, or one of the session buttons in Home's menu bar. Its tab opens and CodeWorks switches to this page.
- Click the flashing **… needs you** button in the top bar: it opens that session's tab.
- Keyboard: press **G** then **T** (while not typing anywhere) to jump to the worksheet of the session you were last in.

## Walkthrough
1. On Home, start a session with **New session**, open a running one with **Open**, or bring back an ended one with **Resume**. A tab with the session's name appears at the bottom, and its worksheet fills the page.
2. Open more sessions the same way. Each one adds a tab to the right of the others. Opening a session that already has a tab just switches to that tab.
3. Click a tab to switch to that session. The page shows that session's windows; the other sessions keep running behind it. Save a file you are editing in a Files window first: the tab you leave closes its windows and opens them again when you come back (see Tips below).
4. Watch the tabs while you work. A tab whose background flashes means that session needs you: Claude asked a question or wants permission, or a console job it asked for waits for your approval ([Dev Console window](help:devconsole)). Click the tab and answer in its Conversation window, or use **Allow** or **Deny** in the menu bar.

   ![4: the tab of a session that asked a question (the right one, flashing yellow) while you are in the other tab](shot:v2-sessions-step-needs.png)

5. To give a session a better name, double-click its tab, type the name and press **Enter** (clicking somewhere else saves it too; **Esc** cancels). **Rename tab** in the menu bar does the same through a small box ("Name for this session:"). Clearing the name brings the automatic one back.

   ![5: double-clicking a tab turns its name into a box](shot:v2-sessions-step-rename.png)

   ![5: Rename tab; 4: Allow (and Deny and Stop Claude beside it) in the menu bar](shot:v2-sessions-step-commands.png)
6. Point at a tab to see what that session is doing right now, with real times and its checklist step (its [status line](help:glossary#status-line)). The small bar at the right end of the tab shows how full its context window is.
7. To open another session, click **+** after the last tab; it takes you to Home.

   ![2 and 3: a tab for each session (click one to switch); 7: + for another session](shot:v2-sessions-step-tabs.png)
8. To get a session's tab off the bar without stopping it, click the small **×** at the right end of the tab (see "A worksheet tab" below). To stop the session, end it on Home (**End**) or type `exit` in its Terminal window; its tab then closes by itself.

   ![8: a tab labelled with its folder (test › e2e-sub); the pink box marks the × that closes only the tab](shot:v2-hide-tab-label.png)

## What each part does
![The Conversation window, the top left one of a session's worksheet in the 4 × 2 layout](shot:v2-fix-sessions-4x2.png)

**A worksheet tab**, from left to right:
- **Status dot**: green = Working, amber = Needs you, grey = Idle (waiting for your next message), blue = Finished (the session ended), red = Error (Claude stopped unexpectedly).


- **Name**: the name you gave the session, or else the automatic one CodeWorks made from the project's (or folder's) name and a number, like `myapp-2`. A session started in a folder inside its project says where, as "project › folder": a session in the myapp project's server folder shows **myapp › server**, and **myapp › server-2** when it is the second one there. A folder more than two levels below the project shows only its last two, as **myapp › …/main/java**. A session started in the project's own folder and one with a name you gave keep their plain name. The same label is used in the top bar's alerts and on Home's Running now. Renaming starts from the plain name, not the "project › folder" form.
- **✓ (check mark)**: the session finished its turn, or Claude answered one of your [Ask AI](help:askclaude) questions, while you were on another tab or page, and you haven't opened its tab since. It is in the tab's own text colour, and it doesn't flash or make a sound. It goes away when you open the tab (see "Finished while you were away" below).
- **⚠ (may be stuck)**: CodeWorks saw a sign that this working session may have stalled, such as nothing from Claude for 15 minutes or the same command failing 3 times in a row; the top bar's **… may be stuck** alert says what and has **Open**, **Stop Claude** and **Not stuck** ([When a session may be stuck](help:stuck)). Like the check mark it is in the tab's own text colour: it doesn't flash or change the tab's colours. It goes away as soon as the session stops working (idle, or asking you something), the sign clears, or you click **Not stuck**.


- **Account label**: for a session on the second Claude account, "· claude2" (or the name you gave that account in Settings › Claude accounts), in the tab's own text colour. A tab without it runs on the first account, Main to begin with ([Claude accounts](help:accounts)).
- **Coordinator label**: for a [Coordinator session](help:glossary#coordinator-session) only, "· Coord" in the tab's own text colour (no colour or flash of its own). Point at it for "Coordinator session: an Opus coordinator you talk to, with an Opus main coder in the background" ([New session](help:new-session)).
- **Context bar**: a small bar showing how full the session's [context window](help:glossary#context-window) is (the conversation Claude keeps in mind), measured against the point where Claude Code [auto-compacts](help:glossary#auto-compact) (sums up the conversation to make room). Green below 70%, yellow from 70%, red from 90% of that point. It shows up after Claude's first reply. Point at it for the numbers, for example "Context: 120K of 160K before auto-compact · 75% · getting full". Right after a compaction it is empty until the next reply measures it again. At red, the top bar also flashes "*name*: context N% full", whose menu has **Handoff** (carries on in this same session, cleared), **Handoff to a new session**, **Compact now…** and **Open** for that session ([The top bar](help:top-bar), [Handoff to a fresh session](help:handoff)).
- **× (close tab)**: a small × at the right end of the tab, in the tab's own text colour. It shows while you point at the tab with the mouse, on the tab in front, and when the tab has the keyboard's focus (then Enter or Space clicks it). It closes the tab only: the session keeps running, and nothing is stopped. Open it again from Home (**Open** on its row, or its name under Running now). It is the only way to take the tab of a running session off the bar.
- **Tooltip** (point at the tab): the session's [status line](help:glossary#status-line), then "double-click to rename" and "× closes this tab; the session keeps running (open it again from Home)"; on a claude2 session the tooltip also says "runs on the claude2 Claude account". For example "Running: npm test · 6 min · Step 3 of 7 · about 25 min left (by Claude's estimates)", "Waiting for your answer 2 h 10 min: Which layout?", "Working 12 min" or "Finished 2:10 PM". The times are real ones (how long the command running now has run, how long it has waited, when the turn ended) and move on every 15 seconds; the step part comes from the session's step checklist, as its To-do & plan window shows it. The tab's colours don't change for any of this. On a tab with the check mark, what it is for comes next: "Finished at 2:05 PM, not looked at yet", or "Answered your Ask AI question at 2:05 PM, not looked at yet". On a tab with the ⚠, "May be stuck: " and the first sign come after that, with "(+1 more)" and so on when there are others. A tab whose session record is gone says "Session ended".


**Tab colours.** Only the background ever flashes; the text colour never changes, so you can always read which tab you are in:
- The session you are in: bright orange bold text on bright blue.
- The session you are in, when it needs you: the bright blue flashes neon green.
- Any other session: white text on black.
- Another session that needs you: the black flashes yellow.


**Finished while you were away.** A session that finishes while you look at something else looks the same as one that has sat idle all day, so CodeWorks marks it for you:
- A tab gets the ✓ when its session finishes a turn (Claude is waiting for your next message) after you last had that tab in front, or when Claude answers an Ask AI question of yours in it (even while it is still working).
- The tab in front never gets it: you saw it finish. On Home or another page no tab is in front, so the session you were in gets the mark too if it finishes while you're there.
- It stays until you open that tab. A session that starts working again (you typed to it from another device) loses the mark, and gets it back when that turn ends.
- **Running now** on Home says the same under the session: "✓ Finished at 2:05 PM, not looked at yet" ([The Home page](help:home)).
- Each device (PC, laptop, tablet) keeps its own: opening the tab on the tablet doesn't clear the mark on the PC. Two CodeWorks windows in the same browser share one: opening the tab in one clears its mark in the other at once. A session a device hasn't met before gets no mark for what it did before.
- A session started outside CodeWorks (not in tmux) never gets the mark: it has no tab you could open to clear it.
- It doesn't change the tab colours above, and it isn't shown for a session that stopped with an error (its red dot and the window title's count say that).
- To see what the session did while you were away, not just that it finished: when you open its tab after 15 minutes or more away, a card at the top of its Conversation window lists its steps ticked, files changed, commits, helpers, Ask AI answers and errors ([Catching up after time away](help:catch-up)).

**+** (after the last tab): "Open another session from Home". It takes you to Home.

**Minimized** (at the very right end of the tab bar, only while a floating window of the session in front is minimized): one outlined chip per minimized window; click or tap one to bring it back ([Windows in a worksheet](help:windows)). The chips never flash and aren't session tabs. When there are more tabs than fit, the tabs scroll sideways and the Minimized group stays where it is, its chips whole however many tabs there are; it takes at most about two fifths of the bar, its chips scrolling sideways past that.

**Also here: *name*** (at the right end of the tab bar, only while another session is running in the same folder as the session in front): names the other session (**+1** and so on for more), and adds a warning sign and "· 1 file both changed" when this session and another changed the same file in the last hour. Click it for the files each one changed in the last hour, with **both** on the shared ones ([Two sessions in one folder](help:same-folder)). It doesn't change the tab colours.

**Sessions (N)** in the menu bar: how many worksheet tabs are open in this CodeWorks window.

**No sessions open**: what the page shows with no tabs. "Open a session from Home: start a new one, resume one, or open one that's running." **Go to Home** takes you there.

**This session has ended** or **Claude stopped unexpectedly** (with the error under it): shown in a worksheet whose session no longer runs. "You can resume it from Home. This only removes the tab; nothing else is affected." **Remove tab** closes the tab only. With two Claude accounts and the other one signed in, **Resume on claude2** (or **Resume on Main**) sits beside it: it starts the same conversation again on the other account, from the folder it was started in, and asks first if other sessions run in that folder, as Resume on Home does ([Claude accounts](help:accounts)).

**The Sessions menu bar** (the commands shown while you are on this page):
- **Add window**, **Layout** and **Rename tab**: see [Windows in a worksheet](help:windows) and [Layouts and templates](help:layouts).
- **Add screen** and its chips: see [Extra screens](help:screens).
- **Save as template**, **Apply template** and **Startup default**: see [Layouts and templates](help:layouts).
- **Allow**: answers the question of the session in front with Claude's option 1, but only when option 1 is a "Yes" (or "Yes, I trust this folder") and a Conversation window, on this screen or an extra one, is showing that question. Otherwise a box tells you to answer in the Conversation window.
- **Deny**: "Cancel the request (Esc)". It sends Esc to Claude.
- **Stop Claude**: "Interrupt what Claude is doing (Esc). The session keeps running."
- **Allow** and **Deny** work only while the session in front needs you; **Stop Claude** only while it is working. See [Permission prompts](help:permissions).

## Tips and limits

- With **Calm, high-contrast tabs** on (Settings › Accessibility) the tabs do not flash: a tab that needs you gets a bright bar along its bottom. With **Follow my computer's reduce-motion for tabs** on, the tabs also stop blinking (and keep their colours, plus the same bar) when your computer asks for reduced motion; with it off they blink as always ([Accessibility](help:accessibility)).

- While you are [presenting](help:projector) the tabs along the bottom are not drawn (they name your other sessions and carry the account and context tags), and only the presented session's worksheet is shown.

- **· helper on a tab** means a Claude session opened this session, and CodeWorks will close it once it has finished ([Helper sessions](help:helper-sessions)). The mark goes when the session becomes yours. Closing the tab still never ends a session.
- On a touch screen the tabs along the bottom step aside while the on-screen keyboard is up, so the session you are typing in has the room. They come back when the keyboard closes.
- A tab's **×** only closes the tab; the session keeps running, and Home lists it with **Open**. A tab also closes by itself when its session ends. Ending a session is done on Home (**End**, which asks first) or by typing `exit` in its Terminal; the Sessions page has no button that stops a session, on purpose. When Claude stops unexpectedly (it crashed, or failed to start), the tab stays open to show why, and **Remove tab** (or the ×) closes it. Claude's stopped terminal behind it (its tmux session) is cleared away by itself about a minute later; the tab and the reason stay until you remove the tab.
- **Hiding a session** closes its tab too: when you hide a session or its folder on Home ([The Home page](help:home)), its tab leaves the bar at that moment, and the session keeps running. A hidden session is also left out of the top bar's alerts, the window title's count and notifications. A tab you open later on a session that is already hidden stays. Turning **Show them** off on Home closes the tabs of hidden sessions again.
- How CodeWorks tells a session has ended: every 10 seconds it asks [tmux](help:glossary#tmux) which sessions exist. When Claude exits, its stopped terminal is still listed, so the session ends at the next check. A session tmux doesn't list at all ends only when it is missing at two checks in a row (about 10 to 20 seconds), and a check that fails altogether (tmux didn't answer properly, or CodeWorks wasn't allowed to ask it) changes nothing, so one check gone wrong can't end your sessions: a session missing before such a check must then be missing at two good checks after it; such a failed check shows as **Last error** under CodeWorks health on the [Activity page](help:activity-page). A check tmux turns away with "server exited unexpectedly" first gets CodeWorks' tmux repair (see Fix tmux in [New session](help:new-session)); tmux only does that once it is shutting down with no sessions left, so after the repair the check finds those sessions ended. A name that is missing at one check isn't given to a new session until the next check. If a session that was taken for ended shows up again in tmux (the same tmux session, not a new one under its name) within a day, CodeWorks links it back by itself: it comes back as idle (not the status it had, which may be long out of date, such as a needs-you you already answered in its terminal) until Claude's next step there shows what it is doing, and a tab of it that shows "This session has ended" shows its windows again (if its tab closed, open it from Home). It isn't linked back when its conversation was resumed in another session in the meantime; **Last error** under CodeWorks health then says two Claudes may be working on it. When two or more vanish at the same check, the top bar shows **N sessions vanished at once** ([The top bar](help:top-bar)); with [Whole-box recovery](help:recovery) on, Home also lists them in a Recovery card, with what each was doing, a checkbox for each, and Resume selected and Resume all buttons.
- Only the tab in front has its windows open. When you switch tabs, the windows of the tab you leave close, and they open again (in the same places) when you come back. The message you were typing in the Conversation window is kept, and the Terminal window reconnects to the same running Claude. A page you were marking up in a Browser window is kept too and opens again where you left it ([Mark up a page](help:browser#mark-up-a-page)). But a file you changed in a Files window and haven't saved (Ctrl+S or **Save**), or an answer you started on a question card and haven't sent, is lost, and nothing asks first.
- Tabs belong to the CodeWorks window they were opened in. A reload (F5, Ctrl+R or the top bar's Reload button) keeps them. A CodeWorks window opened fresh, or the app after you closed it, starts with no tabs, and you pick the sessions to open from Home. Each device (PC, laptop, tablet) has its own tabs.


- Tabs stay in the order you opened them; they can't be dragged into another order.
- A name can be up to 60 characters. Names are kept on this server, so they also show on Home and on your other devices, and they survive `/clear`.
- Going to Home, Activity, Control, Settings or Help and back loses nothing: the Sessions page keeps running underneath, so terminals, windows and half-typed messages are still there.
- After `/clear`, Claude carries on in the same tab under a new session id; the tab keeps its windows, its name and the message you were typing.
- On the PC, CodeWorks never makes a sound. The signals are the flashing tab, the top bar's **… needs you** button and the number in the window title, as in "(2) CodeWorks" (sessions waiting for your answer plus sessions that stopped with an error). With **Browser notifications** on in [Settings](help:settings) you also get a desktop notification. [Test sessions](help:glossary#test-session) (CodeWorks' own automatic tests, run in a throwaway test project) never set off the button, the title's number, the context alert or a notification (nor do sessions you hid on Home); a tab you opened for one still flashes like any other. A session that a new session already carries on from (its handoff was used) no longer sets off the context alert either.
- In a CodeWorks window narrower than 600 pixels (a phone), CodeWorks shows its simpler phone layout instead of the workbook. That layout can play a short chime when a session needs you or stops with an error (its Settings has a **Sounds** switch for it).

## Related
- [Home](help:home)


- [Starting a new session](help:new-session)
- [Windows in a worksheet](help:windows)
- [Layouts and templates](help:layouts)
- [Extra screens](help:screens)
- [The top bar](help:top-bar)
- [Conversation window](help:conversation)
- [Question cards](help:question-cards)
- [Permission prompts](help:permissions)
- [Claude accounts](help:accounts)
- [Two sessions in one folder](help:same-folder)
