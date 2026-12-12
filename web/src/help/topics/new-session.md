---
id: new-session
title: New session
kind: start
covers:
  - web/src/win/parts/NewSessionDialog.tsx
  - web/src/win/parts/CoordinatorBox.tsx
  - web/src/win/parts/FolderBrowser.tsx
  - web/src/win/parts/folderBrowser.ts
  - server/src/routes/folders.ts
  - server/src/lib/folderSafety.ts
  - server/src/services/sessions.ts
  - server/src/features/launch.ts
  - server/src/services/coordinator.ts
  - web/src/win/parts/CoordTag.tsx
  - web/src/win/parts/FixTmux.tsx
  - server/src/config.ts
slots: newSession.row
keywords: new session, where, start a session, start claude, folder, browse, folder browser, choose a folder, any folder, home folder, folder session, not a project, recent folders, another session is running in this folder, two sessions, model, opus, sonnet, haiku, mode, ask me first, accept file edits, auto, plan only, bypass, effort, remote control, coordinator, main coder, talk while it works, trust this folder, locked folder, launch part, feature launch part, fix tmux, server exited unexpectedly, tmux stuck, session won't start
screenshots: v2-folder-browser.png, v2-folder-session.png, v2-new-session-step-folder.png, v2-new-session-step-browser.png, v2-new-session-step-options.png, v2-new-session-coordinator.png
stamp: 211b69fd7418
---
# New session

New session starts Claude Code in a folder you pick, a project or any folder of yours on this server, with the model, the [permission mode](help:glossary#permission-mode), the [effort](help:glossary#effort) and the first message you choose, and opens its worksheet.

## How to open it

- Home menu bar: **New session**.
- Home, the Projects card's header: **New session**.
- Home, a project's row: **New session**, already set to that project.
- Press **N** anywhere, when you are not typing in a box or the terminal.
- From a handoff: Home › **From handoff** › **Start from this**, or, once a session's handoff is written, **Start the new session** (under "Handoff written" above its Conversation window's message box, or in the menu of the red context alert in the top bar). It opens over Home with the folder and the first message filled in, and a purple box at the top ([Handoff](help:handoff)). When CodeWorks knows the session that wrote the handoff, that session's model, mode, effort and Remote Control (and Coordinator, when it was one) are filled in too.

Opened without a folder, it starts on the folder you most recently started a session in (when it can still be used), else on the first project.

With **Settings › Features › Other boxes** switched on (it starts off) and boxes set up in Settings › Other boxes, a **Where** choice at the top also lets you start the session on another computer on your network instead of this server ([Other boxes](help:other-boxes)).

## Walkthrough

1. Open **New session**. The box is called "Start a new Claude session".


2. **Pick the folder.** Open the **Folder** box: it lists your **Projects**, your **Recent folders**, and **Browse…** at the end. The line under the box says what you picked:
   - "Project myapp": the project's own folder, an ordinary project session;
   - "Inside project myapp": a folder inside a project, also an ordinary session of that project;
   - "Not a project: …": any other folder, which starts a [folder session](help:glossary#folder-session) (see below).

   ![2: the Folder box and the line under it that says what you picked; 3: Browse…](shot:v2-new-session-step-folder.png)
3. **For any other folder, click Browse…** (the button beside the box, or the last item in it). The "Choose a folder" window opens, like Windows Explorer:
   ![Choose a folder: Quick access and This computer on the left, the subfolders on the right](shot:v2-folder-browser.png)
   1. On the left, **Quick access** has Home, Recent (folders you started sessions in) and Projects; under it, **This computer** is the whole folder tree.
   2. On the right are the subfolders of the open folder. Click one to select it; double-click it (or press Enter) to open it.
   3. Or type a path in the address box at the top and press Enter (~ means your home folder).
   4. **Back**, **Up one folder** and **Refresh** work as in Explorer. **Show hidden folders** also lists the folders whose names start with a dot.
   5. At the bottom, "Folder:" shows the folder you'll get (the selected one, or else the open one) and what it is. A folder that can't be used says why in red.
   6. Click **Use this folder**. You are back in New session with that folder picked.

   ![The six small steps of step 3: 1: Quick access, 2: the subfolders, 3: the address box, 4: Back, Up one folder and Refresh, 5: the Folder: line, 6: Use this folder](shot:v2-new-session-step-browser.png)
4. **Name** it if you like ("Name (shown on its worksheet tab, optional)", up to 60 characters, e.g. "Invoice fix"). Without one, the tab shows the session's own label, such as myapp-2, or "project › folder" (myapp › docs) when you started it in a folder inside a project ([Sessions and worksheet tabs](help:sessions)).
5. **Model**: Opus (most capable), Sonnet (fast and strong) or Haiku (quickest). Under the model, a **Claude account** choice (**Main** or **claude2**) shows when the session runs on this server and the second account exists; pick the account whose usage you want to spend; it starts on the account picked under **New sessions start on** in Settings › Claude accounts (Main to begin with; it can also be claude2 or whichever has more room left), or on the first signed-in account when that one isn't signed in. The names are the ones you gave the accounts there ([Claude accounts](help:accounts)).
6. **How much should Claude ask you?**: pick one of the five modes; the line under them explains the one picked.
7. **Effort**: Low, Medium, High, Extra high or Max.
8. **What should Claude work on? (optional)**: the first message. Leave it empty to start with nothing asked.
9. Check the boxes at the bottom (Remote Control, **Coordinator**, Allow Bypass mode). **Coordinator** is off to begin with (ticked when Settings › **Start sessions as Coordinator sessions** is on); tick it to talk to an Opus coordinator that only answers you and hands all the work to background agents. Unticked, it is a plain session, where Claude does the work itself in the conversation (see "Coordinator" under What each part does).

10. Click **Start session**. It says "Starting…", then the session's worksheet opens on the Sessions page and Claude starts on your first message.

   ![4: Name; 5: Model; 6: how much Claude should ask you; 7: Effort; 8: the first message; 9: the boxes at the bottom; 10: Start session](shot:v2-new-session-step-options.png)
11. **A new folder asks first.** Before Claude Code starts in a folder it doesn't trust yet, it asks whether you trust it (its "Quick safety check"). The session shows as needing you, and the question appears in the Conversation window as a card headed "Do you trust this folder?" with **No, exit** and **Yes, I trust this folder**. **No, exit** closes Claude Code and the session ends. CodeWorks never answers this question for you.
   ![A folder session in a folder inside the home folder, waiting on the trust question](shot:v2-folder-session.png)

## What each part does

**Start a new Claude session**

- **Carries on from the handoff** *file* (a purple box at the top, only when it was opened from a handoff): **Show** reads the handoff here (**Hide** folds it). When CodeWorks knows the session that wrote it, a line under it says "Filled in from *session*: its model, mode, effort and Remote Control.", and, when that session has open Ask AI questions, how many move to the new session when it starts. The old session's [Up next](help:upnext) jobs that haven't gone yet move to the new session too, in their order. If more questions are waiting than the new list can hold (20 at once), or some jobs stay behind (the new Up next list is full at 50 waiting, CodeWorks couldn't save the move, or a job began to go in the old session at that moment), one message after the start says how many of each stayed with the old session, and why, and points you to the old session's Up next window for the jobs. If CodeWorks can't link the new session to the old one at all, the message says so ("The new session started, but CodeWorks couldn't link it to the old one, so its Ask AI questions and Up next jobs stayed there:" and why).




- **Folder**: the folder Claude works in. **Projects** shows each project's name and path; **Recent folders** shows the folders you started sessions in that aren't project folders; **Browse…** opens the folder browser. A recent folder that can't be used any more says why in red under the box.
- **Browse…** (button): opens "Choose a folder", starting where the Folder box is.
- **A yellow banner at the top** (only when a link opened it): the folder, mode and first message came from a [start link](help:start-links). Nothing has started; the whole message is shown, and **Clear it** removes the link's values.
- **Role** (under the folder, while the Session roles feature is on): fills in the model, mode, effort, first message and name below it from a role file, one of four starters, or a skill; everything it fills in stays editable ([Session roles](help:session-roles)).
- **Another session is running in this folder** (or "2 other sessions are running in this folder"; a yellow box under the folder, only when one is): one line for each other session running in the folder you picked, such as "cw-myapp-3 is running here (working; last change 2 min ago: src/x.ts)", and why it matters. It doesn't stop you: **Start session** still works ([Two sessions in one folder](help:same-folder)).

- **Name (shown on its worksheet tab, optional)**: your name for the session. It shows on its tab and on Home, and stays across restarts.
- **Model**: "Opus · Most capable", "Sonnet · Fast and strong", "Haiku · Quickest". With Coordinator ticked it shows Opus and the note "Coordinator sessions run on Opus".
- **Claude account** (**Main** or **claude2**, or the names you gave them): which Claude account the session uses, and so whose usage limits it spends. It shows only for sessions on this server, and only when the second account (claude2) exists. An account that isn't signed in is greyed out with "not signed in". New session, Interview me and New project all ask it the same way. A session started from a handoff starts on the account the session before it used ([Claude accounts](help:accounts)).
- **How much should Claude ask you?** ([Permission modes](help:permissions)):
  - **Ask me first**: "Claude asks before edits and commands."
  - **Accept file edits**: "Edits go through; commands still ask."
  - **Auto**: "Routine actions are approved automatically."
  - **Plan only**: "Researches and plans; changes nothing."
  - **Bypass**: "No permission questions at all. Only for trusted work on this sandbox."
- **Effort**: "How hard Claude thinks before answering. Higher is slower and uses more of your limits."
- **What should Claude work on? (optional)**: sent as the session's first message.



- **Remote Control: also reachable from the Claude app on your phone / claude.ai**: the session can also be read and driven from the Claude app and claude.ai ([Remote Control](help:glossary#remote-control)).
- **Coordinator: an Opus coordinator you talk to, an Opus main coder that does the coding** (off to begin with, unless Settings › **Start sessions as Coordinator sessions** is on): the session runs as a [Coordinator session](help:glossary#coordinator-session). The line under it says: "Talk to an Opus coordinator that only answers you and hands all the work to background agents: an Opus main coder for the coding (it hires its own helpers), cheaper helpers for the rest. Ask questions any time; the coder keeps working unless what you say changes its job. Untick it for a plain session, where Claude does the work itself." What you type goes to the coordinator, an Opus Claude that only coordinates and answers you: it never does any of the work itself, not even one command, file read or lookup. It hands the coding to the [main coder](help:glossary#main-coder), another Opus Claude working in the background, which hires its own cheaper helpers, and everything else (finding files, checking something, an investigation, a console job) to a background helper on the cheapest model that does it well. While they work the coordinator stays free: ask it "how far along is the coder?" and it answers from what it knows, without asking the coder, so the coder isn't interrupted; when an answer needs a look at the files, it says a helper is looking and answers when the helper reports. The coordinator interrupts the coder only when what you just said changes the coder's job (a correction, a new requirement for the same work, or "stop"), and tells you in one line that it did and why. While it is ticked, **Model** shows Opus with the note "Coordinator sessions run on Opus"; the other models are not greyed out, but picking one unticks Coordinator. The session's tab shows "· Coord" ([Sessions and worksheet tabs](help:sessions)). It keeps being a Coordinator session when you resume it, restart it with Bypass allowed or move it to the other Claude account, and a plain session stays plain. A conversation CodeWorks has no record of either way (one from before 22 November 2026, or one it never started) comes back from **Resume**, **Continue last** or a handoff as a Coordinator session while Settings › **Start sessions as Coordinator sessions** is on; **Restart** keeps such a session as it is. A [helper session](help:glossary#helper-session) a Claude session opened, a session on [another box](help:other-boxes) and a conversation on the second Claude account never become one that way. CodeWorks keeps what each conversation was launched as, so a plain session stays plain even when you resume it days later. [Interview me](help:interview) and [New project](help:new-project) have the same box. When you pick another box under **Where**, the box starts unticked there (tick it yourself for a Coordinator session on that box); back on this server it follows the default again, unless you ticked or unticked it yourself. A session started from a handoff keeps the old session's choice, whatever Settings says (one with no record takes the Settings default, as above).

  ![1: the Coordinator box, ticked, with the line under it; 2: the note it puts under Model](shot:v2-new-session-coordinator.png)

- **Allow Bypass mode: lets you switch this session to Bypass later from the Mode menu (it still starts in the mode above)**: Claude Code can only offer Bypass to a session that was started with it allowed. It is ticked, and can't be unticked, when the mode is Bypass.
- **Cancel**, and **Start session** (it can't be clicked until a folder is picked). If the start fails, the reason shows in red above the buttons.

**Choose a folder**

- **Back** (←), **Up one folder** (↑), **Refresh** ("Read the folders again").
- The address box: "Type a folder path and press Enter". A wrong path is explained under it, for example "Type the full path, starting with / (or ~ for your home folder)."
- **Show hidden folders**: on or off; remembered in this browser.
- Quick access: **Home**, **Recent**, **Projects**. **This computer** below it opens down to the folder you are in.
- The right side: the open folder (your home folder shows as ~) and how many subfolders it has, then the subfolders. Next to a subfolder you may see: a **project** tag; → and where it leads, when it is a link to another folder; "separate drive" or "cleared at restart"; or a lock and the reason it is locked.
- The bottom line: **Folder:**, the folder you'd get, a tag saying what it is (Project *name*, Inside project *name*, or Not a project), and in red why it can't be used, if it can't.
- **Cancel**, and **Use this folder** (greyed out, with the reason in its tooltip, when the folder can't be used).

**Folder sessions.** A session in a folder that isn't in a project (your home folder, the project root itself, a scratch folder) works like any other session, with these differences:

- The Files, Changes, Notepad, Style guide, Rules & memory, Future ideas, Plan, Waiting On You, Dev Console, Artifacts, Mods and Design board windows say "This folder isn't a project", and To-do & plan has no token totals. The Conversation, Terminal, To-do & plan, Activity and Browser windows all work.
- An interview can't start there: Interview me is for projects only. (New project always makes a new project folder of its own.)
- Its step checklist, handoff files and the files you send it are kept outside the folder, in ~/.local/state/codeworks/folder-sessions/ followed by the first 8 characters of its session id. Claude is told not to make a .codeworks folder in your folder.
- Its tab and tmux name come from the folder, for example home-1 for your home folder.

## Tips and limits

- **During an exam** ([Exam mode](help:exam-mode)), a line at the top of the dialog says **Exam until 11:30**. The session you start (or restart) is then a read-only study session: Claude Code starts with `--restricted` and only the Read, Grep and Glob built-in tools, never in Bypass, with no Mods or add-ons and no connector servers from settings files, your own `!` shell commands and the prompt editor (Ctrl+G, `/memory`) off, and a fresh system prompt; CodeWorks passes its hooks on the command line so it still hears the session. It keeps no step checklist, so its To-do & plan window stays empty, and it never starts as a coordinator or with Remote Control. It still starts, unless the study session itself can't be set up: then nothing starts and New session says why (a session with every tool never starts in its place). Sessions already open keep their tools until they are closed and restarted. A session on **another box** doesn't start during an exam (new, resumed or restarted): the study session is made on this server only, so New session says so and starts nothing. If Exam mode is ever held again, sessions start as usual and the line says why.

- The defaults (model, mode, effort, Remote Control, Allow Bypass) come from the Settings page: "New sessions start with", "Start sessions with Remote Control" and "Allow Bypass mode in new and resumed sessions" ([Settings](help:settings)).
- After the start you can change the mode and the effort from the Conversation window's **Mode** and **Effort** menus. Bypass can only be switched on there if it was allowed at the start; otherwise the Mode menu offers to restart the same conversation with it allowed, and the session keeps its step checklist and its Up next list through that restart ([Conversation](help:conversation)).
- **Launch parts.** A feature you turn on in Settings › Features may add its own [launch part](help:glossary#launch-part) to every session started after that: its own row in New session, extra settings, a note in Claude's instructions, or a folder Claude may read or write. CodeWorks checks each part first. One that tries to set what CodeWorks sets itself (the model, the permission mode, hooks, the Claude account, the environment CodeWorks and Claude Code use, network proxies), asks for a folder that is or holds one of CodeWorks', Claude Code's or the system's own (the home folder itself, the Claude and CodeWorks settings and data folders, the SSH and other login folders, /etc and the like; links are followed), fails, or takes longer than 5 seconds is left out: the session starts without it, and its [Timeline & notes](help:timeline) shows "Left out the launch part of" the feature, and why. When two features ask for different values of the same setting, the first by name (A to Z) keeps it and the timeline says "Feature launch parts clashed". Restart, Restart with Bypass, the move to the other Claude account and Resume give each part its New session value again; a restart leaves out the part of a feature you have turned off since, and its "Launched" line on the timeline names it (Resume simply leaves it out). Turning a feature off doesn't change a session already running: its part stays until that session restarts. With no feature that has a launch part on, sessions start exactly as before.
- The browser shows folders only, never files. A folder with more than 2,000 subfolders shows the first 2,000, and a very large or slow folder only part of them; type the path to reach the others.
- Locked folders show with a lock and can't be opened or picked: folders that hold logins or keys (.ssh, .gnupg, .claude, .codeworks and the like), a git repository's internals, other users' folders, backups, CodeWorks' and Claude Code's own data, and private settings folders. System folders such as /proc and network or add-on drives aren't shown at all.
- A folder can be used only when Claude can work in it without sudo: you own it and can write to it, it isn't shared by every user (like /tmp), it is on this computer's own disks, and it isn't / or /home. Folders owned by root, such as /etc/apache2, can be browsed but not picked, because Claude would need sudo to write the CLAUDE.md your rules ask for there.
- Recent folders keeps the last 15 folders that aren't project folders (project folders have places of their own), and drops folders that no longer exist.
- Claude Code asks the trust question in your home folder at every start, because it never saves the answer there.
- **Fix tmux.** If a start fails because [tmux](help:glossary#tmux) refused it ("server exited unexpectedly"), a **Fix tmux** button shows under the red message. tmux does that when it is stuck shutting down: it had no sessions left and began to exit, but a leftover terminal connection from an earlier CodeWorks run kept it from finishing, so it turns every new connection away and no session can start. The button needs no Claude session: CodeWorks' own server ends the leftover terminal connections (only ones whose CodeWorks has ended: never the ones your open Terminal windows use, nor one any other running program holds), and if tmux still refuses, ends that stuck tmux, which has no sessions left by then (tmux turns connections away only once it has ended every session to exit). A green or yellow note then says what it did, for example "Ended 1 leftover terminal connection from an earlier CodeWorks run. tmux had no sessions left and was stuck shutting down; with the leftover connection gone it finished on its own. The next session starts a fresh tmux." Press **Start session** to try again. A start from anywhere else (Resume or Continue on Home, History, Resume on the other account) shows the same message without a button; it says to open New session and press **Start session**, and the button shows here. Usually you never see the button: CodeWorks repairs this by itself when a tmux command is refused this way (it waits about a second, looks again, and repairs only when tmux keeps refusing), ends leftover terminal connections when it starts and every minute after, and closes its own when it stops. Only commands that are safe to run twice are tried again after a repair: it never types or ends a session twice.


- Starting a session in a folder doesn't make it a project. For the project windows, make a project with New project, or keep the folder directly inside a project root ([New project](help:new-project)).


## Related

- [The Home page](help:home)
- [New project](help:new-project)
- [Permission modes](help:permissions)
- [Session roles](help:session-roles)
- [Start links](help:start-links)
- [Conversation](help:conversation)
- [Handoff to a fresh session](help:handoff)
- [Claude accounts](help:accounts)
- [Settings](help:settings)
- [Interview](help:interview)


- [Two sessions in one folder](help:same-folder)
