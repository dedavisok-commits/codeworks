---
id: start
title: Start here
kind: start
covers:
  - web/src/win/Shell.tsx
  - web/src/win/pages/Home.tsx
  - web/src/win/pages/Workbook.tsx
  - web/src/win/workbook.ts
  - web/src/App.tsx
  - web/src/win/screens/bus.ts
  - web/src/win/theme.ts
  - server/src/routes/hidden.ts
  - server/src/services/lastUsed.ts
  - server/src/routes/lastUsed.ts
keywords: learn claude code, claude academy, claude code 101, claude code in action, powerup, /powerup, course, courses, start, start here, tour, overview, getting started, how it works, layout, menu bar, ribbon, tabs, home, sessions, worksheet, windows, screens, monitors, first day, daily use
screenshots: v2-dark-home.png, v2-fix-sessions-4x2.png, v2-start-step-home.png, v2-start-step-composer.png, v2-start-step-tabs.png, v2-start-step-room.png
stamp: 0f975a37a09c
---
# Start here

CodeWorks is your command center for the Claude Code [sessions](help:glossary#session) that run on this server. From one browser window you start them, talk to them, answer their questions and check their work. The sessions themselves run on the box, so they keep going when CodeWorks is closed.

## How to open it

- Open the https address of your CodeWorks server in a browser, for example https://your-server:7443. A device has to trust the CodeWorks certificate once (in the device's own certificate settings).


- Or click CodeWorks on the taskbar once it is installed as an app ([CodeWorks as an app on the PC](help:installed-app)).


- A new CodeWorks window opens on Home. A reload (the round-arrow button at the top right, or Ctrl+R) keeps the page you were on and the sessions you had open.

## Walkthrough

A whole day with CodeWorks, in the order you would do it.

1. **Open it.** Click CodeWorks on the taskbar, or open its address.

2. **Read Home.** Home has three columns. On the left, **Needs you** lists every session waiting for your answer, with the answer buttons right there, and under them everything else only you can move forward: Ask AI answers you haven't seen, checklist steps and PLAN.md items marked for you, errors that came back, and developer console jobs waiting for your approval ([Everything waiting on you](help:waiting)); an **X** on each (a console job has none), and **Clear all**, take rows off the card until they happen again. **Projects** lists your projects. In the middle, **Sessions** lists every Claude Code session on this server, running or ended (CodeWorks' own [test sessions](help:glossary#test-session) only with **Show test sessions** ticked). On the right, **At a glance** counts what is working, what needs you, what is running and how many projects there are, and **Running now** says what each running session is doing, with real times and the step it is on, and, for one you haven't looked at for 15 minutes or more, what it did since ("Since you looked at 2:10 PM: …").
3. **Pick up where you left off.** A session still running in CodeWorks has an **Open** button in the Sessions list, and the four most recently active of them also have a button of their own in the menu bar, after **Refresh**: click either. A session that ended has **Resume**, which carries on the same conversation in a new CodeWorks session. **Continue last** on a project's row opens the last conversation you typed in for that project, or resumes it if it ended; the **Continue last** in the menu bar does the same for the last conversation you typed in anywhere (never one nobody typed in). With two Claude accounts, Resume and the project rows' Continue last are split buttons (the button uses the account the conversation last ran on; the arrow offers **Resume on Main** and **Resume on claude2**), and the menu bar's Continue last has an arrow with **Continue on Main** and **Continue on claude2**. A session you don't want in the lists (an always-on background session, say) can be hidden with **Hide** on its row: it keeps running but leaves the lists, tabs and alerts ([The Home page](help:home)).
4. **Or start something new.** **New session** asks for the folder, the model, the Claude account (when you have a second one; [Claude accounts](help:accounts)), how much Claude should ask you, the effort and an optional first message ([New session](help:new-session)). **New project** makes a new project folder with its CLAUDE.md, git and a session in it ([New project](help:new-project)). **Interview me** has Claude ask you about an idea, one question at a time, and write the spec ([Interview](help:interview)).

   ![3: Continue last in Home's menu bar; 4: New session](shot:v2-start-step-home.png)

   ![3 and 4: a project's row on Home, with Continue last, New session and Interview me](shot:v2-dark-home.png)
5. **Work in the session's worksheet.** Opening a session switches to the **Sessions** page and shows its [worksheet](help:glossary#worksheet): its windows. A project with no saved layout (and no Startup default template) opens with eight, in four columns: Conversation over Changes, Terminal over Activity, Status & helpers over To-do & plan, Preview over Files. Type in the Conversation window's message box and press Enter to send. Come back to a session after 15 minutes or more away and a short card at the top of its Conversation window says what it did meanwhile ([Catching up after time away](help:catch-up)).
   ![The Conversation window, the first of the eight windows a new session's worksheet starts with](shot:v2-fix-sessions-4x2.png)

   ![5: the message box; 9: Upload; 12: the Context meter and the Handoff button](shot:v2-start-step-composer.png)
6. **Answer Claude when it asks.** When Claude needs you, its tab at the bottom flashes, the menu bar shows "*name* needs you" and how long it has waited, and the question appears in the Conversation window as a card with clickable answers ([Question cards](help:question-cards)). Home's Needs you card, and **Allow** and **Deny** on the Sessions menu bar, answer it too.
7. **Follow the work.** **To-do & plan** lists Claude's steps; click a step to see When, How, Who and ETA ([To-do & plan](help:todo)). **Status & helpers** says what Claude is doing and which helpers are running. **Activity** lists every tool call. **Changes** shows the files it changed. A side question goes in the **Ask AI** window (Add window › Ask AI), so Claude answers it without dropping its task ([Ask AI](help:askclaude)). The next job for Claude can wait in the **Up next** window (Add window › Up next): it goes through Send once the session is free ([Up next](help:upnext)).
8. **Look at what it built.** **Preview** shows a web page that a program on this box serves on a port, such as a dev server Claude started; it stays empty until you pick or type that port ([Preview](help:preview)). The **Browser** window is a real Chrome running on this server, with Pick to point at things you want changed; at first (**Our sites**) it opens only this server and our own servers, and **Open to the world** lets it open any site ([Browser](help:browser)). **Snap before** in the Preview or Browser window (and every Pick) keeps a picture of the page, and when Claude's turn ends the Before / after view shows the page before and after the change ([Before and after view](help:before-after)). **Files** opens and edits the project's files ([Files](help:files)).
9. **Give Claude files.** Drag files from Windows anywhere onto the worksheet, click **Upload** in the Conversation window, or send them from the phone ([Sending files from the phone](help:phone-page)). They are saved on this server and their paths go into your message. A picture can be marked up first (pen, arrow, box, words, crop or blur): **Mark up** under its thumbnail below the message box ([Mark up pictures](help:markup)).
10. **Run several sessions.** Every open session is a tab along the bottom of the Sessions page, like the sheets of an Excel workbook. Click a tab to switch, double-click it to rename it, and click **+** to go to Home and open another. The menu tab counts them: Sessions (3).

   ![10: a session's tab at the bottom of the Sessions page, and the + that goes to Home to open another](shot:v2-start-step-tabs.png)
11. **Make room.** **Add window** adds any kind of window; it floats in front, and you drag its coloured header onto another window's edge to dock it, or onto another window's header to join them as tabs ([Windows](help:windows), [Window groups](help:window-groups)). Add window also offers ready-made groups such as Inbox and Watch. The first time you open a worksheet a short tour points out the main parts; **Take the tour** in Help plays it again. **Layout** picks a grid of columns × rows ([Layouts](help:layouts)). **Add screen** opens Screen 2, then Screen 3, as separate CodeWorks windows for your other monitors; it is there on PCs only, not on the phone or the tablet ([Screens](help:screens)).

   ![11: Add window, Layout and Add screen in the Sessions menu bar](shot:v2-start-step-room.png)
12. **Before a session's memory fills up.** The Context meter in the Conversation window, and the small gauge on the session's tab, show how full Claude's [context window](help:glossary#context-window) is. When it turns red, the menu bar flashes "*name*: context N% full" (or "N sessions nearly full"). Click the alert and pick **Handoff** (or press **Handoff** in the Conversation window): Claude stops at a safe point and writes a handoff file. Once it is written and Claude's turn has ended, CodeWorks clears that same session and sends it the file, so you carry on in the same tab with an almost empty memory (**Continue here, fresh**). If you would rather have a separate new session, use the small arrow beside **Handoff** and pick **Start a new session**: when the file is written, **Start the new session** (in the alert's menu, or in the "Handoff written" bar above the Conversation window's message box) opens New session on Home, filled in from the old session, and Home's **Handed off** card then offers to end the old one. Home › **From handoff** starts a session from any handoff file written earlier ([Handoff](help:handoff)).
13. **End the day.** End the sessions you are finished with (Home › **End**; the conversation is kept, so **Resume** brings it back). Leave the others running if you like: closing CodeWorks never stops a session. A new CodeWorks window starts with no tabs open, so the next morning you open the running sessions from Home.

## What each part does

**The menu bar** (the one bar across the top), left to right:

- The CodeWorks logo, the name and the version, 2.0.
- The connection dot: green means connected to this server; red means "Reconnecting…" (CodeWorks is restarting, or the network dropped). It comes back by itself, within a few seconds of CodeWorks being back (and at once when the network or the tab comes back).
- The menu tabs: **Home**, **Sessions** (with the number of open sessions), **Activity**, **Control**, **Settings**, **Help**. Click one to switch pages.
- The commands of the page you are on (the ribbon), in groups split by thin lines:
  - Home: **New session**, **Continue last** ("Open the last session you typed in"; with two Claude accounts an arrow beside it picks **Continue on Main** or **Continue on claude2**), **Refresh**, then a button for each of the four most recently active sessions running in CodeWorks (dot: amber needs you, green working, grey otherwise), or "No sessions running". CodeWorks' own test sessions never get one.
  - Sessions: **Add window**, **Layout**, **Rename tab**; **Add screen** and its Screen 2 and 3 chips (PCs only); **Save as template**, **Apply template**, **Startup default**; and, to answer Claude: **Allow** (option 1, only when it is a Yes), **Deny** (Esc), **Stop Claude** (interrupts what Claude is doing; the session keeps running).
  - Activity: a line saying what the page shows.
  - Control: **Refresh all**.
  - Settings: **All settings**, **Install as app**, **Full screen**, **Bigger** (it shows the size now, for example "Bigger (120%)") / **Smaller** / **Automatic** (the text size of the whole page), **Light** / **Dark**.
  - Help: **Start here**, **Glossary**, **Index**.
- Alerts, only while there is something to see: "*name* needs you · waiting 2 min" (or "N sessions need you · oldest waiting 5 min"), flashing, opens that session (the first of them; Home, for one running outside CodeWorks; point at it for what each one waits for); "Error came back: …" (or "N errors came back") opens the Error inbox; "*name*: context N% full" (or "N sessions nearly full") opens a menu with, for each such session, **Handoff** (carries on in the same session, cleared; **Handoff to a new session** and then **Start the new session** is the older way), **Compact now…** and **Open** (CodeWorks' own [test sessions](help:glossary#test-session) never light this one or the needs-you alert); "N sessions vanished at once" (tmux stopped listing several sessions at the same check; click it for which ones and what to check before resuming them); "CodeWorks can't hear Claude: … · Fix in Settings" (its hooks or their key aren't getting through; click it for Settings › Claude Code hooks); "*name*: may be stuck" (or "N sessions may be stuck") when a working session shows a sign of a stall; click it to open that session, stop Claude or say it isn't stuck ([When a session may be stuck](help:stuck)); "Temp space N% full" when /tmp, where every session keeps its temporary files, is 80% full or more against your user's limit (below that it is a quiet "Temp N%"); click either for every session across all projects, biggest first, with a Clean up button on each ([Temp space gauge, list and Temp cleanup](help:temp-space)); **New version available · Reload**; "⚠ Using usage credits …" links to your usage on claude.ai.
- "*project* tokens": the tokens used on the open session's project; hover for the breakdown.
- **5-hour limit** and **Weekly limit**: how much of your Claude plan is used and when each resets; click them for Claude Code's own usage report. On a plan with no 5-hour limit only the weekly meter shows. While CodeWorks has no numbers yet, they read "Usage: waiting for a session" until the next reply in a session started from CodeWorks. With two Claude accounts they become one block with a row per account, Main first ([Claude accounts](help:accounts)).
- Clipboard (what you copied in CodeWorks), Reload ("Reload CodeWorks (same as Ctrl+R)"), Full screen, and Sign out.

On a narrower screen, such as the tablet, the bar wraps onto more rows instead of running off the edge. More in [The menu bar](help:top-bar).

**Home**: projects, all sessions, what needs you and what is running. See [The Home page](help:home).

**The Sessions page** shows the worksheet of the session whose tab is chosen:

- The tabs along the bottom, one per open session: a status dot, the name, and a small context gauge. The session you are in has bright orange text on bright blue; the others white on black. A tab whose session needs you (or has a console job waiting for your approval) flashes (yellow on a black tab, neon green on the blue one). A ✓ after the name means it finished, or answered an Ask AI question, while you were elsewhere, and you haven't opened it since ([Sessions and worksheet tabs](help:sessions)). A ⚠ after the name means it may be stuck. Hover for its [status line](help:glossary#status-line): what it is doing or waiting for, with real times, and its checklist step; double-click to rename; **+** opens Home. When another session is running in the same folder as the one in front, an **Also here** note sits at the right end of the tabs ([Two sessions in one folder](help:same-folder)).
- Windows can share a spot as tabs ([Window groups](help:window-groups)). Each window has a coloured header. Click its name (with ▾) to show another kind of window in its place, **Move to** another screen, or open **Help for this window**. The monitor-with-an-arrow button just left of **−** moves the window to the other screen in one click, where extra screens work. **−** and **+** change that window's text size (60% to 250%). **✕** closes the window; the session keeps running.
- Drag a header to move the window: onto another window's edge to dock it there, onto its middle to swap places, onto the far left or right of the page for a new column, or anywhere else to float it. Drag the thin bars between windows to resize them.
- Each project remembers its windows, on this server: the next session in that project opens the same way, on any PC.
- Drop files anywhere on the worksheet: "Drop to send to this server".
- When a session ends (you typed exit, or ended it on Home), its tab closes by itself. One that crashed keeps its tab: its windows stay for about a minute, until CodeWorks removes the dead terminal, and then the tab shows "Claude stopped unexpectedly" and the last lines its screen showed. A tab can also show "This session has ended" (for example when CodeWorks no longer knows its session). There, **Remove tab** only removes the tab, and Home › **Resume** brings the conversation back. A running session's tab has a small **×** (when you point at it, and on the tab in front) that closes the tab only: the session keeps running and Home's **Open** brings the tab back.

**The kinds of window** (Add window, or a window's name ▾; both lists are A to Z by name, while this one groups them by use):

- **Conversation**: your chat with Claude, its question cards, three meters (Current task, Whole plan, Context) and the message box with its toolbar ([Conversation](help:conversation)).
- **Terminal**: Claude Code's own screen, live; what you type there goes straight to Claude Code ([Terminal](help:terminal)).
- **Activity**: every prompt, tool call and event of this session, with filters ([Activity window](help:activity)).
- **Changes**: what changed in the project and isn't committed yet, side by side, and its commits ([Changes](help:changes)).
- **Preview**: a web app running on this server, picked by its port ([Preview](help:preview)).
- **Status & helpers**: the session's state, what it is doing, its model, mode, folder and context use, and the helpers running ([Status & helpers](help:status)).
- **To-do & plan**: Claude's step checklist with When / How / Who / ETA, the whole-plan meter and the tokens used ([To-do & plan](help:todo)).
- **Ask AI**: your own list of questions for this session ([Ask AI](help:askclaude)).
- **Up next**: jobs you line up for this session; each goes through Send once the session is free ([Up next](help:upnext)).
- **Waiting On You**: everything in the project only you can do, which Claude adds with its links and steps; Done, Explain more, Ask… and Handle it for me go straight to Claude, and Check the list has Claude clear out what doesn't belong ([Waiting On You](help:waitingonyou)).
- **Dev Console**: what the console helper set up for the project on developer console websites, with a live (watch only) picture of its browser, a Take the wheel button for a "Verify you are human" check, and the History of its jobs ([Dev Console](help:devconsole)).
- **Artifacts**: every web page this project's sessions published on claude.ai, each with every version, as a saved copy you can look at here, with Open on claude.ai and Copy link ([Artifacts](help:artifacts)).
- **Code**: a full code editor and debugger on the project's folder, code-server, free open-source software shown behind your CodeWorks sign-in ([Code](help:code)).
- **Timeline & notes**: the session's key moments and the notes you pin ([Timeline & notes](help:timeline)).
- **Design board**: drawing boards that you and Claude both edit ([Design board](help:design)).
- **Files**: the project's files, to browse, read and edit ([Files](help:files)).
- **Flowchart**: diagrams of how something works, drawn by dragging boxes and arrows and saved as text files in the project, which Claude can draw from the code or build from ([Flowchart](help:flowchart)).
- **Browser**: a real Chrome running on this server ([Browser](help:browser)).
- **Tools & connectors**: the skills, plugins and connectors the session has and has used ([Tools & connectors](help:tools)).
- **Notepad**: your notes for the project ([Notepad](help:notepad)).
- **Error inbox**: errors from the box's logs, tests, builds and pages, each with Fix with Claude ([Error inbox](help:errors)).
- **Style guide**: the project's colours, fonts and sizes that Claude follows ([Style guide](help:style)).
- **Interview**: an interview's questions, your answers and the spec ([Interview](help:interview)).
- **Rules & memory**: the project's CLAUDE.md and Claude's memory for it ([Rules & memory](help:rules)).
- **Future ideas**: the project's list of ideas for later, most wanted first, and the ones Claude suggests ([Future ideas](help:ideas)).
- **Mods**: Claude Code add-ons, each saved at one exact version and checked before you turn it on for the project ([Mods](help:mods)).
- **Plan**: the project's roadmap board, with features moving from Idea to Planned, Building and Done, and the requirements Claude checks the work against ([Plan](help:plan)).


**The Activity page**: "Activity · every session, live" beside "System · this server health" ([The Activity page](help:activity-page)).

**The Control page**: what Claude Code has (plugins, connectors, skills, agents and its default settings). Every change there is shown to you first and done only when you press its apply button ([The Control page](help:control)).


**The Settings page**: theme, terminal font, what new sessions start with, notifications, project roots, snippets, Claude Code hooks, the logo and the password ([Settings](help:settings)).

**The Help page**: this help. Search it, read a topic for every window and feature, or look a word up in the Glossary or the Index; a window's name ▾ › **Help for this window** opens its topic ([Help](help:help)).

## Tips and limits

- To put a session on a classroom projector without showing your usage, account or other sessions, use **Present** in the top bar ([Projector layout](help:projector)).

- Closing CodeWorks, or the whole browser, never stops a session: Claude keeps working on this server in [tmux](help:glossary#tmux). To stop a session, End it on Home.
- Each CodeWorks window keeps its own open tabs. A reload keeps them; a new window starts with none, and you open sessions from Home.
- Window arrangements are saved per project on this server, so they follow you from PC to PC; which tabs are open does not.


- Sessions started outside CodeWorks, for example in an SSH terminal, show on Home with "· elsewhere" after their state. **Bring into CodeWorks** starts a CodeWorks copy that carries on the same conversation; close the other window afterwards, so the two copies don't drift apart.
- A session in a folder that isn't a project (a [folder session](help:glossary#folder-session)) has no Files, Changes, Notepad, Style guide, Rules & memory, Future ideas, Plan, Waiting On You, Dev Console, Artifacts, Code, Mods, Flowchart or Design board ([New session](help:new-session)).
- Text size: each window has its own **−** and **+**; the Settings tab's **Bigger**, **Smaller** and **Automatic** size the whole page. Automatic picks the size by itself from your screen.
- Keyboard: press **?** for the list of shortcuts and **N** for a new session, whenever you are not typing in a box or the terminal ([Keyboard shortcuts](help:shortcuts)).
- On a phone held upright (a screen narrower than about 600 pixels) the main address shows a simpler phone layout. To send files from the phone, use the phone page instead ([Sending files from the phone](help:phone-page)).


## Learn Claude Code

CodeWorks explains itself in Help. The basics of Claude Code itself (how it works, writing a first prompt, what to put in a CLAUDE.md, when to plan first) are taught by Anthropic, so Help points there instead of repeating it. These links open Anthropic's own pages in a new tab: CodeWorks stays open where it was, and it sends them nothing, not even which page you came from.

- [Claude Code 101](https://academy.claude.com/courses/claude-code-101): the self-paced introduction, from what Claude Code is to a first prompt, the plan-then-code habit, CLAUDE.md, subagents, skills and hooks. Anthropic's overview lists it among its free courses.
- [Claude Code in Action](https://academy.claude.com/courses/claude-code-in-action): a second course that goes through using it on real work.
- [Claude Academy](https://academy.claude.com): Anthropic's home page for all its courses.
- **/powerup** is Claude Code's built-in set of interactive lessons ([/powerup](help:glossary#powerup)). In a session's Terminal window, type `/powerup` and press Enter. The lessons are Anthropic's; how their animations draw in this browser terminal has not been checked.

The exercises need a Claude plan (Pro, Max, Team or Enterprise) or an API key. If a course offers to save your progress, that is a separate sign-in on Anthropic's Academy, on your own device; CodeWorks never sees or handles it. Anthropic can change or move a course, so if a link no longer leads where this says, the Academy home page is the way back.

## Related

- [The Home page](help:home)
- [Sessions and worksheets](help:sessions)
- [Windows: adding, docking and floating](help:windows)
- [Layouts and templates](help:layouts)
- [Screens on more monitors](help:screens)
- [The menu bar](help:top-bar)


- [New session](help:new-session)
- [Claude accounts](help:accounts)
- [CodeWorks as an app on the PC](help:installed-app)
- [Keyboard shortcuts](help:shortcuts)
- [Help](help:help)
