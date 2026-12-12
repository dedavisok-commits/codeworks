---
id: home
title: The Home page
kind: start
covers:
  - web/src/win/pages/Home.tsx
  - web/src/win/parts/actions.ts
  - web/src/win/parts/Approval.tsx
  - web/src/win/Shell.tsx
  - web/src/lib/testRuns.ts
  - server/src/routes/history.ts
  - server/src/routes/sessions.ts
  - server/src/services/agents.ts
  - server/src/services/transcripts.ts
  - server/src/services/projects.ts
  - server/src/services/watchers.ts
  - server/src/lib/plan.ts
slots: home.projectRow, home.sessionRow, home.card
keywords: can't see open, can't see end, buttons, narrow, tablet, pinned, helper of, helper session, sessions claude opened, closed when done, last session you typed in, hide, hide a session, hide a folder, hidden, hidden sessions, hidden folders, unhide, show them, mail desk, resume on main, resume on claude2, split button, home, test sessions, show test sessions, automatic tests, e2e, projects, sessions list, all sessions, search, find a session, filter, show, sort, open, end, stop a session, resume, bring in, bring into codeworks, elsewhere, rename, continue last, needs you, at a glance, running now, history, past conversations, not looked at yet, finished while away, since you looked, catch up, what happened while you were away, resume anyway, another session is running in that folder, everything waiting on you, waiting on you
screenshots: v2-hide-show-toggle.png, v2-home-show-open.png, v2-home-step-find.png, v2-home-step-row.png, v2-home-step-resume.png, v2-home-step-projects.png, v2-home-step-needs.png
stamp: ccb3e28876a1
---
# The Home page

Home lists every project and every Claude Code [session](help:glossary#session) on this server, running or ended, with the buttons to open, start, resume, end and rename them.


## How to open it

- Click **Home** in the menu bar. A new CodeWorks window always opens on Home.
- On the Sessions page, the **+** after the last tab, and the **Go to Home** button shown when no session is open, also bring you here.

## Walkthrough

1. **See what needs you.** The **Needs you** card at the top left is one list of everything waiting on you, from every project. First each session waiting for an answer: under its name, how long it has waited and for what ("Waiting for your answer 2 h 10 min: Which layout?"), then the question and, when it is a simple choice, its answers as buttons: one click answers it. Click the session's name (with ›) to open it instead. Under the sessions, the rest of what only you can move forward, longest waiting first: Ask AI answers you haven't seen yet, checklist steps and PLAN.md items whose Who line names you, errors that came back, and developer console jobs waiting for your approval. Click a row to open the window that shows it. To get a row off the card, click the **X** at its right (a console job has none: approve or decline it); **Clear all** in the card's header clears the whole list except console jobs. A cleared row comes back only if it happens again, and **Bring back** (under the rows, beside "N cleared") shows everything you cleared ([Everything waiting on you](help:waiting)).

   ![1: the Needs you card: a session waiting for an answer, then the rows under it, and Clear all in its header (made-up rows of the test project)](shot:v2-home-step-needs.png)
2. **Find a session.** In the **Sessions** card in the middle:
   - type in **Search everything that was said…** to find a conversation by something said in it;
   - pick **Show** to see All, Open, Needs you or Ended sessions;
   - pick **Sort** for Open first, Newest activity, Project or Name;
   - pick a project in the last box (All projects) to see only that project;
   - tick **Show test sessions** to list the sessions CodeWorks' own automatic tests started ([test sessions](help:glossary#test-session)), which are left out until then.
   ![Home's Sessions card showing only the open sessions](shot:v2-home-show-open.png)

   ![2: the five ways to find a session: the search box, Show, Sort, the project box and Show test sessions](shot:v2-home-step-find.png)
3. **Open a running session.** Click **Open** on its row. CodeWorks switches to the Sessions page and shows its worksheet, adding a tab for it if it had none.

   ![3: Open on a running session's row; 9: the pencil that renames it; 10: End](shot:v2-home-step-row.png)
4. **Resume an ended one.** Click **Resume** on its row (it says "Starting…" for a moment). The same conversation carries on in a new CodeWorks session, with the model, mode and effort it last ran with, and Remote Control on if it had it (and still a [Coordinator session](help:glossary#coordinator-session), if it was one, or one now if CodeWorks has no record of what it was and Settings › **Start sessions as Coordinator sessions** is on, with its [launch parts'](help:glossary#launch-part) values), when CodeWorks still knows them, and on the Claude account it last ran on ([Claude accounts](help:accounts)), and opens. With two Claude accounts, **Resume** is a split button: the button itself resumes on the account the conversation last ran on, and the small arrow at its right opens a menu with **Resume on Main** and **Resume on claude2** to pick one (an account that isn't signed in is greyed out, "not signed in").

   ![4: Resume on an ended session's row](shot:v2-home-step-resume.png)
5. **Bring in a session started elsewhere.** A session that is running but not in CodeWorks (started in an SSH terminal, say) shows "· elsewhere" after its state and has **Bring into CodeWorks**. Click it, read the box, and click **Bring it in**: a CodeWorks copy continues the same conversation. Then close the other window, so the two copies don't drift apart.
6. **Continue a project.** In the **Projects** card, each project's **Continue last** opens the last conversation you typed in for that project: it switches to it if it is running in CodeWorks, otherwise it resumes it. With two Claude accounts it is a split button like Resume: the button continues on the account that conversation last ran on, and the arrow offers **Resume on Main** and **Resume on claude2**.
7. **End a session that handed off.** When a session started from another session's handoff is running, a **Handed off** card shows in the left column, under Needs you: "*old* handed off to *new* ›" (click the new one's name to open it), **End *old*** (asks "End *old*?" first, as End always does) and **Keep it running** (takes it off the card in this browser). See [Handoff](help:handoff).
8. **Start something new.** The Projects card's header has **New project**, **Interview me**, **From handoff** and **New session**; each project's row has its own **New session** and **Interview me**, already set to that project.

   ![8: the Projects card's header buttons (New project, Interview me, From handoff, New session) and the project's own New session; 6: Continue last on the project's row](shot:v2-home-step-projects.png)
9. **Rename a session.** Click the pencil beside its name, type, and press Enter (Esc cancels; clicking away saves). The name also shows on its tab and stays across restarts. Saving an empty name removes it.
10. **End a session you're done with.** Click **End** on its row, then **End session** in the box. Claude Code in that session stops and its tab closes. The conversation is kept, so **Resume** brings it back later.
11. **Hide a session you don't want to land in by mistake.** Click **Hide** on its row (or on its entry under Running now) and pick one of the three choices (see "Hiding sessions" below). It leaves the lists, the alerts and the tabs but keeps running. To see hidden sessions again, tick **N hidden · Show them** or click **Unhide** on a row.

    ![11: the switch that shows hidden sessions again, with how many are hidden](shot:v2-hide-show-toggle.png)

## What each part does

**The menu bar on Home**

- **New session**: opens New session ([New session](help:new-session)).
- **Continue last**: "Open the last session you typed in": the conversation you yourself last sent a message to, pressed a key in (in the Terminal window) or answered a question or permission prompt in, in any project. CodeWorks remembers it on the server, so the PC and the tablet agree. A project's **Continue last** does the same for that project. It never picks a conversation nobody typed in: an always-on background session, the helpers a session starts, CodeWorks' own test sessions, or a Handoff or Error cleanup message CodeWorks sent for you. It never picks a hidden session either, nor the "sign in · …" session that Settings › Claude accounts › Sign in opens. The terminal answering a program's questions by itself (a window coming to the front, a cursor-position reply) isn't you typing either, nor is a mouse click in the Terminal window or a draft in the message box you haven't sent. When there is nothing to continue, or the open fails, the menu bar's button says so in a message, as a project's row does. If the one it remembers is gone or hidden, it takes the next conversation you typed in, and if you have typed in none yet, the newest one that isn't hidden, a test, a background session or a helper's. The menu bar's Continue last continues on the account that conversation last ran on; with two Claude accounts a small arrow beside it offers **Continue on Main** and **Continue on claude2** (an account that isn't signed in is greyed out). If that conversation is still running outside CodeWorks (in Windows Terminal, say), it asks before it opens a second copy.

  ![Continue last, and its arrow with Continue on each account](shot:v2-continue-last.png)

- **Refresh**: reads the projects and the sessions list again.
- After **Refresh**: a button for each of the four most recently active sessions running in CodeWorks, with a dot (amber needs you, green working, grey otherwise), or "No sessions running". A click opens that session. [Test sessions](help:glossary#test-session) get no button.

**The left column** (Needs you, Projects and the cards under them) is a quarter of the page wide, at least 420 and at most 720 pixels at 100% [Text size](help:settings), so on a very wide screen the Sessions card gets the rest (on a narrow window it is half the width; see Narrow screens below). Nothing in it makes it wider: a card a feature adds that has more in it than fits scrolls sideways inside itself, so the column never needs a sideways scroll, and the Projects card's **New project** and **New session** are always in view (on a narrower column the header's buttons wrap onto a second line). A long Needs you list (and a Handed off card under it) scrolls inside its own area, at most about two fifths of the column's height, with Needs you's header and **Clear all** staying at its top, so the Projects card's header stays in view under it.

**Needs you** (left, top): a count badge (everything listed, sessions and rows together), and for each waiting session its name ›, its [status line](help:glossary#status-line) ("Waiting for your OK 3 min: Running: npm install", "Waiting for your answer 2 h 10 min: Which layout?", with its checklist step after it when it has one) and its question ([test sessions](help:glossary#test-session) are never listed here). Answer buttons appear when the question is a simple choice; **Cancel** appears when the question can be cancelled. A question that isn't a simple choice shows what the terminal shows, with a **Cancel the question** button. A session running outside CodeWorks says to answer it in its own window. The card's header also has **Clear all**, each session and row has an **X** that clears it (a console job row has none), and under the rows **N cleared** with **Bring back** appears while something is cleared. Clearing only hides a row (it answers, ticks and accepts nothing, and a waiting session's tab still flashes); the count badge and the **need you** number in **At a glance** count only what isn't cleared.

Under the sessions, one row for each other thing waiting on you, longest waiting first: an **Ask AI answer** you haven't seen yet, **Your checklist step** and **Your plan item** (unticked, with a Who line that names you), **Error came back**, and **Console job** (a session asked to set something up on a developer console website and waits for your approval; a click opens its Conversation window, where the card has **Approve** and **Decline**, and the row goes once you answer; see [Dev Console window](help:devconsole)). Each says what it is, where, and how long it has waited; a click opens the window that shows it (when no open session can show it, for example "Its session is no longer running in CodeWorks.", the row says so instead). It only shows things and never ticks anything ([Everything waiting on you](help:waiting)). With nothing waiting at all: "Nothing is waiting on you."

**Finished work** (left, under Needs you; only while finished work waits and the [Finished-work queue](help:finished) is on): how many finished jobs nobody has looked at, the oldest few in one line each (session, project, what changed, how long it has waited) and an **Open Finished work** button. It replaces the old rows that showed a session for 30 minutes after it finished a turn.

**Handed off** (left, under Needs you; only while there is one): each session still running in CodeWorks whose handoff a new, running session carries on from: "*old* handed off to *new* ›" (opens the new one), "The new session is running. End the old one once you're done with it; its conversation is kept.", **End *old*** (the same confirm as End) and **Keep it running** ("Stop offering to end it here (in this browser)").

**Projects** (left): your projects, newest first, by the time of each one's last commit (or, when later, the last time a file was added to or removed from its top folder). A project is any folder directly inside one of the project roots in Settings ([Settings](help:settings)), except hidden and dependency folders.


- Header buttons: **New project** ([New project](help:new-project)), **Interview me** ("Claude asks you about an idea, one question at a time, and writes the spec"; [Interview](help:interview)), **From handoff** ([Handoff](help:handoff): the handoffs, newest first, each with **Show** to read it and **Start from this**), **New session**.
- Each row: the project's name; its git branch and how many files are changed and not committed, new files included ("main · 3 changed"); a green bar with the percentage of the checkboxes in its PLAN.md (or docs/PLAN.md) that are ticked, when it has one; then **Continue last** ("…" while it looks, "No history" when the project has no conversation yet), **New session** and **Interview me**.

**Sessions** (middle): every conversation Claude Code has saved on this server, plus the sessions running now.

- **Search everything that was said…**: finds the conversations that contain exactly what you typed, anywhere in their title or messages, upper or lower case alike; under each match is the passage it matched.
- **Show**: All, Open, Needs you, Ended, each with its count. Open includes the sessions that need you.
- **Sort**: Open first (needs you, then open, then ended; newest first in each), Newest activity, Project, Name.
- The project box: All projects, or one project.
- **Show test sessions** (off to begin with): the sessions CodeWorks' own automatic tests started, in CodeWorks' test project, are left out of the list (and of Show's counts) until you tick it. While they are left out it says how many there are, as in "Show test sessions (96)"; ticked, they are listed with a small **test** label after their project. With nothing else to list, the list says "Test sessions are left out: tick Show test sessions to see them." Ticking it changes only this list: Needs you, At a glance and Running now never count them.
- Columns:
  - **Session**: the name you gave it, with its title under it; or, with no name, its title, with the number of messages (or the matching passage) under it. The title is Claude Code's own title for the conversation, or else your first message. The pencil renames it.
  - **Project**: the project's name. A session outside every project shows its folder instead (~ is your home folder). A session on the second Claude account shows a small **claude2** label after its project the same way ([Claude accounts](help:accounts)).
  - **Last activity**: just now, 12 min ago, 3 hr ago, yesterday, 4 days ago.
  - **Status**: Working, Needs you (it pulses softly), Idle, or Error, followed by "· elsewhere" when it runs outside CodeWorks; "Ended" when it isn't running (**Asleep** when [Sleep and wake](help:sleep) closed it).


- Buttons on a row: **Open** and **End** (running in CodeWorks), **Bring into CodeWorks** (running elsewhere), **Resume** (ended; a split button with two Claude accounts), and at the end **Hide** (a menu; see "Hiding sessions" below) or, on a hidden row, **Unhide**.
- Under the **Show test sessions** switch, while anything is hidden: **N hidden (K folders) · Show them** and **Hidden folders** (see "Hiding sessions").
- **Show more**, at the bottom, loads 150 more conversations, up to 500.
- An error, such as a Resume that couldn't start, shows in red at the top of the card.

**At a glance** (right): how many sessions are working, need you and are running, and how many projects there are. [Test sessions](help:glossary#test-session) and hidden sessions aren't counted.

**Running now** (right): each running session (but not the [test sessions](help:glossary#test-session), nor the sessions you hid unless **Show them** is on, when they carry a **hidden** badge and an **Unhide** button) with a coloured edge for its state, its name (a session started in a folder inside its project is named "project › folder", such as *myapp › server*, and *myapp › server-2* for the second one there; [Sessions and worksheet tabs](help:sessions)), its project (and **claude2**, for a session on the second Claude account), and its [status line](help:glossary#status-line): what it is doing or asking with real times, such as "Running: npm test · 6 min", "Working 12 min", "Waiting for your answer 2 h 10 min: Which layout?" or "Finished 2:10 PM". When it has a step checklist, its step goes on a line of its own under that: "Step 3 of 7 · about 25 min left (by Claude's estimates)". Point at the first line for the whole of it when it is cut off. A session that finished, or answered one of your Ask AI questions, while you weren't on its tab has a line more, such as "✓ Finished at 2:05 PM, not looked at yet", until you open its tab (its worksheet tab carries the same ✓; see [Sessions and worksheet tabs](help:sessions)). A session started outside CodeWorks never gets that line, since it has no tab to open. A session whose tab you last looked at 15 minutes or more ago and that has done something since gets a line of what it did, such as "Since you looked at 2:10 PM: 3 steps ticked · 5 files changed · 1 commit" ([Catching up after time away](help:catch-up)). Click one to open it (only sessions running in CodeWorks open). Each entry has a small **Hide** menu at its top right, the same as on the Sessions card's rows.

**Hiding sessions**

Hide keeps a session out of your way without stopping it. It is for sessions you don't want to open by mistake, such as an always-on background session. Hiding only changes what CodeWorks shows: the session keeps running, and its Up next jobs still go.

- **Hide** (on a row of the Sessions card and on an entry under Running now) opens a menu:
  - **Hide this session**: only this conversation.
  - **Hide every session in *folder***: every session started in that folder (the folder CodeWorks started it in), now and later.
  - **…and in folders under it**: that folder and every folder below it.
  Hiding a folder is the way to hide a session that starts a new session every few hours, like an always-on background session: each new one is hidden as it starts. A hidden session stays hidden after `/clear`.
- A hidden session leaves Home's Sessions list and its counts, **Needs you**, **At a glance** and **Running now**; the top bar's alerts ("needs you", "may be stuck", context full, "sessions vanished at once"), the window title's count and browser notifications; the **Send to** choices ([Send to](help:send-to)); the phone page's session list ([Phone page](help:phone-page)); and **Continue last**. Its worksheet tab closes. Hiding a folder hides sessions only: a project's own checklist, plan and error rows under Needs you still show.
- **N hidden (K folders) · Show them** (a switch beside **Show test sessions**, shown while anything is hidden): turns hidden sessions back on, on this device only (it is remembered in this browser). While it is on, hidden sessions show and alert again, and a line says "Hidden sessions show and alert again while this is on." Hidden rows then carry a **hidden** badge, are drawn dimmer, and have **Unhide** instead of Hide.
- **Unhide** (on a hidden row): shows that session again, and removes the hidden-folder rule that covers it, if there is one.
- **Hidden folders** (a button, shown while anything is hidden): lists each hidden folder (with "and the folders under it" where that applies) with an **Unhide** button, and **Unhide everything**, which shows every hidden session and folder again.

**The boxes Home asks with**

- "End *name*?": "Claude Code in this session will stop. The conversation is kept and you can Resume it later from this list." **Cancel** or **End session**.
- "Bring this session into CodeWorks?": says whether it is still running in another window and what bringing it in does. **Cancel** or **Bring it in**.

### Narrow screens

The buttons in the Sessions card (**Open**, **End**, **Resume**, **Hide** and the others) stay on the right, always in view. When a row has more buttons than fit on one line (a running session with [Sleep and wake](help:sleep) on also has its pin and **Sleep**), they go onto more lines in the same place rather than past the edge. When the card is too narrow for every column, the other columns, the session's name included, scroll sideways under them. On a narrow window, such as a tablet held upright, or at a large Text size, the Sessions card takes the whole bottom of the page, with Needs you, Projects and the rest side by side above it. That top part has two fifths of the height, but on a short window at least about 320 pixels at 100% Text size (never more than about half), so Needs you's header and the Projects card's buttons both fit.

### Sessions Claude opened (helpers)

**helper of cw-myapp-1** beside a session's name, in the Sessions card, Running now, Needs you and on a session card, means a Claude session opened it: it isn't one of yours. CodeWorks closes it by itself once it has finished: its row then says **Ended · closed when done**, and Running now lists it under **Closed in the last day, finished**. **Resume** reopens it. See [Helper sessions](help:helper-sessions) for what keeps one open and what makes it yours.

## Tips and limits

- The list comes from Claude Code's own saved conversations ([transcripts](help:glossary#transcript)), so it includes sessions you started outside CodeWorks. It refreshes every 30 seconds, when you press Refresh, and soon after any session it can list starts, ends or changes state: while test sessions are left out, CodeWorks' own test runs don't make it refresh.
- Sessions running right now always stay in the list, even when the search or the project box would leave them out. Those added this way show by their name or, without one, as "(new session)" with "0 messages" under it.
- A session counts as open while it isn't finished and either runs in CodeWorks or was heard from in the last 3 hours. **Running now** and the At a glance counts are stricter with sessions running outside CodeWorks: they drop one after an hour without news.
- **End** stops Claude Code itself. Closing a window, closing a tab with its ×, hiding a session, or removing an ended session's tab, stops nothing.


- **Resume** and **Continue last** never start a second copy of a conversation that is already running in a CodeWorks session, here: they start nothing and say "That conversation is already running in CodeWorks (…); nothing was started." Open that session instead. A conversation that has ended (you typed /exit) resumes at once, even before CodeWorks has removed its old terminal.
- **Resume** and **Continue last** bring a session back at the effort it last ran at (what Claude last reported, or what you last set from its **Effort** menu, else the level it was started with), with Remote Control on or off as CodeWorks last started it, and on the Claude account it last ran on, the way **Restart with Bypass** does. Your Settings defaults fill in only what CodeWorks doesn't know: for a session it never started, or one it no longer remembers (it forgets an ended session a day after its last activity).
- **Continue last** (in the menu bar or on a project's row) asks before it opens a conversation that is still running in another window (Windows Terminal, say), because resuming it here as well would make two copies that drift apart. For a session running elsewhere you can also use **Bring into CodeWorks**, which warns you.
- Show, Sort, Show test sessions and Show them (hidden sessions) are remembered in this browser; the search and the project box are not. What is hidden is kept on this server, so it is the same on every device; only whether hidden sessions are shown again is per device.
- **Resume**, **Continue last** and **Bring into CodeWorks** first check whether another session is running in that conversation's folder. If one is, a box titled "Another session is running in that folder" names each one, such as "cw-myapp-3 is running here (working; last change 2 min ago: server/src/x.ts)": **Resume anyway** carries on, **Cancel** starts nothing ([Two sessions in one folder](help:same-folder)).
- A session is a test session when it runs in CodeWorks' test project (or a folder inside it) on this server. The browser CodeWorks' automatic tests use still sees its own test sessions everywhere, so the tests can check them.
- If **Resume** or **Continue last** fails with "server exited unexpectedly", [tmux](help:glossary#tmux) is stuck shutting down and CodeWorks' own repair didn't clear it. The message says what to do: open [New session](help:new-session) and press **Start session**; the **Fix tmux** button shows under the error there and repairs it, with no Claude session needed.
- Names are kept on this server, up to 60 characters. The Sessions list shows a name only while CodeWorks still remembers the session: about a day after an ended session's last activity CodeWorks forgets it, and its row goes back to Claude Code's title.

## Related

- [Start here](help:start)
- [New session](help:new-session)
- [Claude accounts](help:accounts)
- [New project](help:new-project)
- [Handoff to a fresh session](help:handoff)
- [Sessions and worksheets](help:sessions)
- [Two sessions in one folder](help:same-folder)
- [Everything waiting on you](help:waiting)
- [Security scan](help:security-scan) (a button on each project's row, while the feature is on)
- [Question cards](help:question-cards)
- [Interview](help:interview)
