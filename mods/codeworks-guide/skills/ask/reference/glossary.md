# Glossary

The words you meet in CodeWorks and Claude Code, A to Z.

## AAB

Android App Bundle: the file Google Play takes when an app is published. A phone can't install it directly; Play makes the installable files from it. A build in the drop folder can hold one beside its APK.

See: Android tools (see `reference/android.md`), Android builds window (see `reference/builds.md`)

## Accept edits

The permission mode in which Claude's file edits go through without asking, while commands still ask. New session calls it Accept file edits, and Claude Code calls it acceptEdits. An Interview me session runs in this mode.

See: Permission prompts, Mode, Effort and Bypass (see `reference/permissions.md`), New session (see `reference/new-session.md`), Interview window (see `reference/interview.md`)

## Accessibility baseline

The saved list of accessibility problems CodeWorks' own windows have today (the file `e2e/a11y/baseline.json`). A problem that is not in it fails the check, and a problem that is fixed has to leave it, so the list can only get shorter. It is for people working on CodeWorks' own code.

See: Accessibility checks (see `reference/a11y-checks.md`)

## Accessibility check

A button in the Preview window that opens a page your project serves in CodeWorks' own browser, runs axe-core on it and lists the accessibility problems it finds. It says "problems found", never "accessible": an automatic check finds only part of them.

See: Accessibility check (see `reference/a11y-check.md`), Preview window (see `reference/preview.md`)

## Active window

The window you last clicked or typed in, shown with a blue outline. A floating window you click comes in front of the other floating ones.

See: Windows in a worksheet (see `reference/windows.md`), Terminal window (see `reference/terminal.md`)

## Activity page

The Activity tab in the menu bar: every session's steps, live, on the left, beside this server's health (processor, memory, disks, services and the busiest programs) on the right. It only shows; nothing on it changes anything.

See: Activity page (see `reference/activity-page.md`), The top bar (see `reference/top-bar.md`)

## Activity window

A window with the live, step-by-step log of one session: your prompts, each tool Claude uses with its result, and helpers starting and finishing. Click a row to see the command and what it printed, or the lines an edit changed.

See: Activity window (see `reference/activity.md`), Activity page (see `reference/activity-page.md`)

## adb

The Android Debug Bridge: the tool on this server that talks to phones and emulators, to install apps, read their logs and show their screens. CodeWorks and every app session share one adb, so CodeWorks never runs the adb commands that would cut the others off.

See: Android tools (see `reference/android.md`), Phone window (see `reference/phone.md`), Logcat window (see `reference/logcat.md`)

## Add-on (extension)

A small program that adds to the editor in the Code window: language help for Python, say, or a debugger. It runs with your full access, so CodeWorks offers only add-ons it has checked, each at one exact version, and the editor's own store is turned off. A Mod is something else: an add-on for Claude Code.

See: Code window (see `reference/code.md`), Mods window (see `reference/mods.md`)

## Agent

Another word for a subagent: a helper Claude can start for one piece of a job. The Conversation window's Agent menu sends your messages straight to one, and the Tools & connectors window lists the kinds a session can start.

See: Conversation window (see `reference/conversation.md`), Tools & connectors (see `reference/tools.md`), Activity window (see `reference/activity.md`)

## Allow and Deny

Two buttons on the Sessions menu bar that answer the permission prompt of the session in front. Allow picks Claude's choice 1, and only when it is a Yes; Deny presses Esc, which tells Claude you declined.

See: Permission prompts, Mode, Effort and Bypass (see `reference/permissions.md`), Sessions and worksheet tabs (see `reference/sessions.md`), Question cards (see `reference/question-cards.md`)

## Allow Bypass mode

Starts Claude Code with Bypass allowed, so you can switch the session to Bypass later from the Mode menu; it is a box in New session, and a Settings default that is on to start with. Claude Code can't add it to a running session: the Mode menu then offers to restart the same conversation with it allowed.

See: New session (see `reference/new-session.md`), Permission prompts, Mode, Effort and Bypass (see `reference/permissions.md`), Settings (see `reference/settings.md`)

## Always-on cost

What a mod or plugin adds to every session of Claude Code: the names and descriptions of its skills and agents, which Claude keeps in mind whether or not it uses them, counted in tokens. Claude Code estimates it. It leaves out the tools of an MCP server and it is not a bill. A mod that only runs in the background adds nothing here, but it can still spend your plan through its calls.

See: Mods window (see `reference/mods.md`)

## Android apps folder

Where New project › Android app makes each app's folder, each with its own git history (your projects folder unless Settings says otherwise). Its own CLAUDE.md holds the Android instructions every app's session follows.

See: New project (see `reference/new-project.md`), Android tools (see `reference/android.md`)

## Android builds window

A window that shows what each Android app's session has built: whether the latest build worked, its version, its errors and warnings, the build log, the build history and the Google Play status. It only reads; CodeWorks never builds, signs or uploads an app.

See: Android builds window (see `reference/builds.md`), Android tools (see `reference/android.md`)

## Android tools

The Phone, Logcat and Android builds windows and the red Debugging ON badge. Together they put the apps Claude builds on a phone or an emulator, show their screen and log, and catch crashes and failed builds.

See: Android tools (see `reference/android.md`)

## ANR

"Application Not Responding": Android's name for an app that froze for several seconds. The Logcat window shows one as a red block, and it lands in the Error inbox like a crash.

See: Logcat window (see `reference/logcat.md`), Error inbox (see `reference/errors.md`)

## Anthropic Console account

An account on Anthropic's developer console, where use of Claude is billed by the amount used (API usage) instead of a monthly plan. Claude Code can sign in with one; on a new CodeWorks server, Settings › Sign in to Claude offers it as a second account kind while the School sign-in path is on.

See: School sign-in path (see `reference/school-signin.md`), Sign in to Claude (see `reference/claude-signin.md`)

## Apache

The web server that runs on this server. It serves the project folders as sites, and it stands in front of CodeWorks. Its errors, and PHP's, land in the Error inbox.


See: Preview window (see `reference/preview.md`), Browser window (see `reference/browser.md`), Error inbox (see `reference/errors.md`)

## API client

A section of the Tools & connectors window that runs web requests kept as plain files in the project (`requests/<name>.request.json`) and shows the answer. A token is never written in the file: it is a `{{NAME}}` filled from `requests/.secrets.env`, which is kept out of git.

See: API client (see `reference/api-client.md`), Tools & connectors window (see `reference/tools.md`)

## API level

The number Android gives each of its versions: Android 16 is API level 36, also shown as SDK 36. Google Play refuses new apps and updates that target a level below its minimum, 36 today, and the Android builds window warns about such a build.

See: Android builds window (see `reference/builds.md`), Android tools (see `reference/android.md`), Phone window (see `reference/phone.md`)

## APK

The file a phone installs an Android app from. Each build Claude files in the drop folder holds one, and the Phone window's Install buttons put the newest good one on a phone.

See: Android tools (see `reference/android.md`), Android builds window (see `reference/builds.md`), Phone window (see `reference/phone.md`)

## Artifact

A web page Claude publishes on claude.ai with its Artifact tool: a report, a page to share, a small app. It lives at a claude.ai link, private to you until you share it. Each time a CodeWorks session publishes one, CodeWorks keeps a copy of that version in the project's Artifacts window.

See: Artifacts window (see `reference/artifacts.md`)

## Artifacts window

The window that lists every artifact this project's sessions published, each with every version, newest first. It shows the saved copy of a version in a sealed frame, and opens the live page on claude.ai or copies its link.

See: Artifacts window (see `reference/artifacts.md`), Windows in a worksheet (see `reference/windows.md`)

## Ask AI window

Your own list of questions for one session. CodeWorks hands each question to Claude after its next step, even in the middle of a task, and keeps reminding it until the answer appears under your question. For a job, use the Conversation window instead.

See: Ask AI window (see `reference/askclaude.md`), Conversation window (see `reference/conversation.md`)

## Ask me first

The permission mode in which Claude asks before every edit and every command. Claude Code calls it manual.

See: Permission prompts, Mode, Effort and Bypass (see `reference/permissions.md`), New session (see `reference/new-session.md`)

## AskUserQuestion

Claude Code's tool for asking you a multiple-choice question. CodeWorks shows each one as a question card of clickable answers.

See: Question cards (see `reference/question-cards.md`)

## Asleep

A session that Sleep has closed to give its memory back. It is not ended: its conversation is on disk, its tab stays, and Wake (or a message, or a due Up next job) starts the same conversation again.

See: Sleep and wake (see `reference/sleep.md`), Up next window (see `reference/upnext.md`)

## Auto mode

The permission mode in which routine actions are approved automatically, so Claude asks you less often. New sessions start in it unless you change the default in Settings.

See: Permission prompts, Mode, Effort and Bypass (see `reference/permissions.md`), Settings (see `reference/settings.md`)

## Auto-arrange

The Flowchart window's button that lays out every box of a diagram neatly in layers, following the direction of the arrows. It only moves boxes (the layout file); it never changes the diagram's text.

See: Flowchart window (see `reference/flowchart.md`)

## Auto-compact

What Claude Code does by itself when a conversation nears the end of its context window: it sums the conversation up and carries on from the summary. CodeWorks' Context meter measures against that point: yellow from 70%, red from 90%.

See: Conversation window (see `reference/conversation.md`), Sessions and worksheet tabs (see `reference/sessions.md`), Status & helpers window (see `reference/status.md`), The top bar (see `reference/top-bar.md`)

## Autograding

A feature (in the Education group) that runs your teacher's tests in your project and writes a practice score and feedback to plain files. The tests are listed in a file called `grading.json`, and they run only after you approve them in the Plan window's Grade tab.

See: Autograding (see `reference/autograding.md`), Course kit (see `reference/course-kit.md`)

## axe-core

An open-source accessibility checker (MPL-2.0 licence). It tests a page against the WCAG rules and lists the elements that break them. By its makers' count it finds about 57% of WCAG issues on average, so a person still has to look at the rest. The Accessibility check runs it.

See: Accessibility check (see `reference/a11y-check.md`)

## Background command

A command Claude leaves running while it carries on, such as a dev server. The Status & helpers window doesn't list them, and CodeWorks won't restart a session with Bypass while one runs.

See: Permission prompts, Mode, Effort and Bypass (see `reference/permissions.md`), Status & helpers window (see `reference/status.md`)

## Backups

A Settings › Features card that copies the projects you pick and CodeWorks' own records, encrypted, to a place you own (a storage bucket, or a folder on another disk) on a schedule, keeps the last few copies, and proves with a restore drill that the newest one comes back. It needs restic on the server.

See: Backups (see `reference/backups.md`)

## Bake-off

One task tried two or three ways at once, each in its own own copy with its own model, effort or extra line, all from one commit. You compare the lanes side by side, run a judge command in each, and land the one you pick.

See: Bake-off window (see `reference/bakeoff.md`)

## Bash

Claude Code's tool for running a command on this server. The Activity window shows each command with what it printed and its error messages.

See: Activity window (see `reference/activity.md`), Tools & connectors (see `reference/tools.md`)

## Behaviour test

A try-out of a mod: a few things a person might ask, each with a pass-or-fail check, run by Claude Code with the mod loaded and again without it, so you see what the mod changes. It spends your Claude plan, so the Mods window shows the number of runs first and runs only when you press Run. It cannot test a project's rules.

See: Mods window (see `reference/mods.md`)

## Binary file

A file that isn't text, such as an image. The Files and Changes windows don't show its contents or compare its versions.

See: Files window (see `reference/files.md`), Changes window (see `reference/changes.md`)

## Box Doctor

A card in the System pane that checks the server when you press its button and shows each check (hooks, disk, tmux, Claude Code, Chrome, services, tunnel, security updates) as a plain row with what to do. It can write a masked report for you to share; CodeWorks sends nothing itself.

See: Box Doctor (see `reference/box-doctor.md`), Activity page (see `reference/activity-page.md`)

## Branch

A separate line of work in git, with its own commits. The Files and Changes windows show the project's current branch but don't switch branches: ask Claude, or use the Terminal window.

See: Changes window (see `reference/changes.md`), Files window (see `reference/files.md`)

## Bridge mod

The codeworks-bridge mod, the small add-on CodeWorks loads into every Claude Code session it starts. It reports usage and context to CodeWorks, brings your Ask AI questions and step checklist reminders to Claude, lets Claude list and mark its own project's errors in the Error inbox (Error cleanup), lets Claude ask you to approve a job on a developer console website and then do it in CodeWorks' browser (the console helper), shows "● CodeWorks: connected" near the bottom of Claude Code's screen, and adds /cw-note and /cw-board.

See: Terminal window (see `reference/terminal.md`), Ask AI window (see `reference/askclaude.md`), Timeline & notes window (see `reference/timeline.md`), The top bar (see `reference/top-bar.md`)

## Bring into CodeWorks

A Home button for a session that runs outside CodeWorks (marked "· elsewhere"). It starts a CodeWorks copy that carries on the same conversation; close the other window afterwards so the two copies don't drift apart.

See: The Home page (see `reference/home.md`), Start here (see `reference/start.md`), Conversation window (see `reference/conversation.md`)

## Browser console

Where a web page's scripts write their errors. Errors from pages open in the Browser window, while it is on Our sites, land in the Error inbox as Browser console.

See: Error inbox (see `reference/errors.md`), Browser window (see `reference/browser.md`)

## Browser notifications

A Settings switch, on to start with. With it on, and the browser's permission granted, an open CodeWorks window shows a desktop notification when a session needs you or stops on an error, when a context window is nearly full, and when an error comes back.

See: Settings (see `reference/settings.md`), CodeWorks as an app on the PC (see `reference/installed-app.md`), The top bar (see `reference/top-bar.md`)

## Browser window

A real Chrome (the normal build, which never tells websites it is automated) running on this server, drawn inside your worksheet: your clicks and typing go to its page. It opens this box's sites and dev servers and the servers in Our servers, or any site once you choose Open to the world, and from it you can send Claude a screenshot or Pick what should change.

See: Browser window (see `reference/browser.md`), Preview window (see `reference/preview.md`)

## Bypass

The permission mode in which Claude never asks: it edits files and runs commands without asking first. Claude Code, which calls it bypassPermissions, offers it only to a session started with Bypass allowed. Use it for work you trust on this box.

See: Permission prompts, Mode, Effort and Bypass (see `reference/permissions.md`), New session (see `reference/new-session.md`), Settings (see `reference/settings.md`)

## Cache re-read

Tokens Claude reads again from its cache, mostly its own context at each turn. They count far less against your limits than new tokens, and the token totals show them separately.

See: To-do & plan window (see `reference/todo.md`), The top bar (see `reference/top-bar.md`)

## This server

The Ubuntu server where CodeWorks, its Claude sessions, the projects and the Browser window's Chrome all run. CodeWorks is your window onto it from the PC, the laptop, the phone or the tablet.

See: Start here (see `reference/start.md`), Activity page (see `reference/activity-page.md`)

## Calm tabs

A choice in Settings › Accessibility that replaces the flashing worksheet-tab colours with steady, high-contrast ones; a tab that needs you gets a bright bar along its bottom. It belongs to the device you set it on.

See: Accessibility (see `reference/accessibility.md`), Sessions and worksheet tabs (see `reference/sessions.md`)

## Came back

An Error inbox error you marked fixed that happened again more than a minute later. It goes back to the top of Open with a flashing came back badge, and the top bar shows an "Error came back" alert.

See: Error inbox (see `reference/errors.md`), The top bar (see `reference/top-bar.md`)

## Catch-up card

The card at the top of a session's Conversation window when you come back to its tab after 15 minutes or more away: what CodeWorks saw it do meanwhile (steps ticked, files changed, commits, helpers, Ask AI answers, errors) and what it is doing now. **Got it** folds it away. Home shows the same as one line per session. Claude isn't asked anything for it.

See: Catching up after time away (see `reference/catch-up.md`), Conversation window (see `reference/conversation.md`), The Home page (see `reference/home.md`)

## Ceiling (fuel stop)

The percent of your 5-hour usage window at which the Hard fuel stop stops work for an account, or the points of the window one session may use. You set it, CodeWorks compares it with the usage Claude Code reports, and you raise it when you want to go on.

See: Hard fuel stop (see `reference/fuel-stop.md`), Up next window (see `reference/upnext.md`)

## Certificate

The file a secure (https) address uses to prove it is the real site. CodeWorks' home-network address uses CodeWorks' own certificate, which each PC must trust once. The Preview's address uses the same certificate as CodeWorks.


See: CodeWorks as an app on the PC (see `reference/installed-app.md`), Preview window (see `reference/preview.md`), Start here (see `reference/start.md`)

## Changes window

A window that lists what changed in the project since its last commit and shows a file's old and new versions side by side; its Commits tab shows the project's recent history. It only shows: committing and undoing are for Claude or the Terminal window.

See: Changes window (see `reference/changes.md`), Files window (see `reference/files.md`)

## Checklist

Short for Claude's step checklist: the steps it writes before a task and ticks as it goes. The To-do & plan window shows it, with When, How, Who and ETA for each step.

See: To-do & plan window (see `reference/todo.md`), Conversation window (see `reference/conversation.md`)

## Chromium

The open-source browser that Chrome is built from. The Browser window runs Google Chrome, which is made from it, on this server (or, where Google Chrome isn't installed, the test build of Chromium that comes with CodeWorks).

See: Windows in a worksheet (see `reference/windows.md`), Browser window (see `reference/browser.md`)

## CI (continuous integration)

The checks a code host runs on every push: the tests, the lint, the build. On a pull request they show as passing, failing or running. CodeWorks' Pull request strip (see `reference/pull-requests.md`) reads them and turns a failing one into an Error inbox row.

See: Pull request strip (see `reference/pull-requests.md`), Error inbox (see `reference/errors.md`)

## Claude

The AI you talk to in each session; the session's model (Opus, Sonnet or Haiku) decides which Claude it is. In CodeWorks it always works through Claude Code on this server.

See: Conversation window (see `reference/conversation.md`), New session (see `reference/new-session.md`)

## Claude Academy

Anthropic's free self-paced courses about Claude and Claude Code, at academy.claude.com. Help links to Claude Code 101 and Claude Code in Action instead of teaching Claude Code's basics itself. The links open Anthropic's pages in a new tab; CodeWorks sends them nothing.

See: Learn Claude Code (see `reference/start.md`)

## Claude account

A Claude login with its own usage limits (its own 5-hour and weekly allowance). This server has two, called **Main** and **claude2** to begin with (you can rename them in Settings › Claude accounts). A session runs on one of them, and can be moved to the other from the Conversation window's **Account** button. The top bar's fuel gauge shows each account's usage, and a banner above the message box warns when the session's account is nearly out. New session, Interview me and New project each ask which account to start on, and Resume and Continue last can pick one from an arrow menu.

See: Claude accounts (see `reference/accounts.md`), New session (see `reference/new-session.md`), Conversation window (see `reference/conversation.md`)

## Claude Code

Anthropic's command-line program that lets Claude read and change files and run commands in a folder. Every CodeWorks session is Claude Code running in tmux on this server, and the Terminal window shows its own screen.

See: Start here (see `reference/start.md`), Terminal window (see `reference/terminal.md`)

## claude.ai

Anthropic's website for your Claude account. CodeWorks links there for your usage and credit balance and for your claude.ai connectors, and Remote Control lets you drive a session from it.

See: The top bar (see `reference/top-bar.md`), Tools & connectors (see `reference/tools.md`), New session (see `reference/new-session.md`)

## CLAUDE.md

A file of standing rules and notes that Claude reads at the start of every session in a folder. Each project has its own, made by New project and changed in the Rules & memory window; your main CLAUDE.md, `~/.claude/CLAUDE.md`, applies in every folder.

See: Rules & memory window (see `reference/rules.md`), New project (see `reference/new-project.md`)

## claude2

The starting name of the second Claude account on this server (you can rename it in Settings › Claude accounts, and then every place shows your name). Worksheet tabs of its sessions end in "· claude2", and Home shows a small claude2 label beside their project.

See: Claude accounts (see `reference/accounts.md`), Sessions and worksheet tabs (see `reference/sessions.md`), The Home page (see `reference/home.md`)

## Clipboard history

CodeWorks' list of what you copied inside it: the last 50 copies plus up to 50 you pin, kept on this server so every device sees the same list. Pick an item to paste it where your cursor was; anything that looks like a password or a key stays hidden until you ask to see it.

See: Clipboard history (see `reference/clipboard.md`), Conversation window (see `reference/conversation.md`), Terminal window (see `reference/terminal.md`)

## Code block

A boxed piece of code, a command or a prompt in Claude's reply, with its own Copy button. Read aloud skips code blocks.

See: Conversation window (see `reference/conversation.md`), Dictate and Read aloud (see `reference/dictation.md`)

## Code check

A button in the Error inbox, while the Free-licence code check is on in Settings › Features (Safety). It scans the project with Opengrep and CodeWorks' own rules and files what matches as rows under the Security filter. It uses no Claude allowance, and a result with no findings means none of its rules matched, not that the code is secure.

See: Free-licence code check (see `reference/code-check.md`), Error inbox window (see `reference/errors.md`)

## Code window

The window that shows a full code editor and debugger for the project: code-server running on this server, shown behind CodeWorks' own sign-in. Its add-ons come only from CodeWorks' checked list.

See: Code window (see `reference/code.md`), Windows in a worksheet (see `reference/windows.md`)

## code-server

Free open-source software by Coder Technologies Inc., under the MIT licence, that runs a full code editor with a debugger in a web browser. It is built from Microsoft's open-source Code - OSS project, but it is not a Microsoft product. CodeWorks installs it at no charge, under its own licence, and shows it in the Code window.

See: Code window (see `reference/code.md`)

## CodeWorks

Your browser command center for the Claude Code sessions on this server: from one window you start them, talk to them, answer their questions and check their work. The sessions run on the box, so they keep going when CodeWorks is closed.

See: Start here (see `reference/start.md`)

## CodeWorks Guide

A typed-only slash command, `/cw-guide:ask`, that answers a question about CodeWorks from its own Help, made from the Help topics when the clean edition is packed.

See: CodeWorks Guide (see `reference/guide-skill.md`)

## Commit

One saved point in a project's git history, with a message and a short id. The Changes window lists what changed since the last commit and, on its Commits tab, the recent commits.

See: Changes window (see `reference/changes.md`), Files window (see `reference/files.md`), Timeline & notes window (see `reference/timeline.md`)

## Compact

To shrink a conversation into a summary, so Claude has room to carry on in the same session. Claude Code does it by itself near the limit (auto-compact); Compact now, in the Context meter's details, does it when you choose, and the full transcript is kept.

See: Conversation window (see `reference/conversation.md`), Handoff to a fresh session (see `reference/handoff.md`), Timeline & notes window (see `reference/timeline.md`)

## Connection dot

The dot after CodeWorks 3.1 in the menu bar: green while the page is connected to this server, red ("Reconnecting…") while CodeWorks restarts or the network is down. It reconnects by itself.

See: The top bar (see `reference/top-bar.md`), Start here (see `reference/start.md`), CodeWorks as an app on the PC (see `reference/installed-app.md`)

## Connector

An add-on that gives Claude extra tools, such as reading your Gmail or driving a web browser; another name for an MCP server. The Tools & connectors window shows which ones a session has and how much it used each.

See: Tools & connectors (see `reference/tools.md`)

## Connector recipe

A ready-made, checked set of values for the Add connector form on the Control page: the exact command or address, the safe switches, what it can still do, what leaves your computer and when it was last checked. Picking one only fills in the form; nothing is added until you press Preview and then Apply. The list is short and fixed.

See: Connector recipes (see `reference/connector-recipes.md`)

## Consent step

One step of the Welcome page on a server whose school gave it a notice (what the teacher can see, the rules for using AI, how long things are kept): you read the notice, tick that you have read it and press I agree, and CodeWorks keeps a record on the server that you can download. The notice is the school's, word for word.

See: Consent step (see `reference/consent.md`), Welcome page (see `reference/welcome.md`)

## Context meter

The meter at the top of the Conversation window, and the small bar on each worksheet tab, that shows how full the context window is, measured against the auto-compact point: green, then yellow from 70% and red from 90%. Click it for the details and Compact now.

See: Conversation window (see `reference/conversation.md`), Sessions and worksheet tabs (see `reference/sessions.md`), Handoff to a fresh session (see `reference/handoff.md`)

## Context window

Everything Claude holds in mind for one conversation at once: its instructions, what it has read and the conversation so far, counted in tokens. When it fills up, Claude Code compacts the conversation, and the Context meter shows how close that is.

See: Conversation window (see `reference/conversation.md`), Handoff to a fresh session (see `reference/handoff.md`), Sessions and worksheet tabs (see `reference/sessions.md`), Status & helpers window (see `reference/status.md`), The top bar (see `reference/top-bar.md`)

## Continue last

A button that opens the last conversation you typed in (sent a message to, pressed a key in, or answered a question in): of all, in Home's menu bar, or of one project, on its row in Home's Projects card. It never picks one nobody typed in, such as an always-on background session. It switches to that conversation if it runs in CodeWorks, and otherwise resumes it (asking first if it is still running outside CodeWorks). It skips hidden sessions. With two Claude accounts, a project row's button is a split button whose arrow offers Resume on Main and Resume on claude2, and the menu bar's has an arrow with Continue on Main and Continue on claude2.

See: The Home page (see `reference/home.md`), Start here (see `reference/start.md`)

## Contrast ratio

How much lighter one colour is than another, from 1:1 (the same colour) to 21:1 (black on white). The Style guide window shows it for each kind of text on its background, and WCAG AA asks for at least 4.5:1.

See: Style guide window (see `reference/style.md`)

## Control page

The Control tab in the menu bar: the settings of Claude Code and this server side by side, such as plugins and connectors. Every change is shown to you first and made only when you press its button.


See: The Control page (see `reference/control.md`), The top bar (see `reference/top-bar.md`), Tools & connectors (see `reference/tools.md`), Start here (see `reference/start.md`)

## Conversation window

The window where you talk to Claude: your messages and Claude's replies, its question cards and permission prompts, three meters, and the message box with its toolbar. It shows the same session as the Terminal window, in a friendlier form.

See: Conversation window (see `reference/conversation.md`), Question cards (see `reference/question-cards.md`), Permission prompts, Mode, Effort and Bypass (see `reference/permissions.md`)

## Coordinator session

A session started with the **Coordinator** box ticked in New session, New project or Interview me (Settings › **Start sessions as Coordinator sessions** ticks it to begin with). You talk to an Opus coordinator that only coordinates and answers you: it never does any of the work itself, not even one command or lookup. It hands the coding to a main coder (another Opus Claude, working in the background) and everything else to cheaper background helpers, and stays free to answer you meanwhile: ask it "how far along is the coder?" and it answers without interrupting the coder. It interrupts the coder only when what you said changes the coder's job. In an interview, the coordinator asks the questions and writes the spec itself, and the main coder starts only when you say to build. Its worksheet tab shows "· Coord". Unticked, a session is a plain one, where Claude does the work itself. Resume and Restart keep either kind as it was; a conversation CodeWorks has no record of (one from before 22 November 2026) comes back from Resume or Continue last as a Coordinator session while that setting is on, and stays as it is on Restart.

See: New session (see `reference/new-session.md`), Sessions and worksheet tabs (see `reference/sessions.md`)

## Copy on select

A Settings switch, on to start with: selecting text in a Terminal window copies it at once.

See: Settings (see `reference/settings.md`), Terminal window (see `reference/terminal.md`), Clipboard history (see `reference/clipboard.md`)

## Copy database

An own copy's own copy of a database the project declares, named `cw_lane_<project>_<copy>`, made and filled by CodeWorks with a login whose only rights are on this project's copy databases. The copy's code points at it, so a change there never reaches the live data. It goes with Take away (or Delete project, which takes each copy site away the same way), after a last copy is kept 48 hours.

See: Own site per copy (see `reference/lanes.md`), Database window (see `reference/database.md`)

## Copy site

An own copy's own port (from 7800 to 7899 to start with), given to the sessions started in it as `PORT`, so the copy's web or dev server runs apart from the project's. Made and taken away in the Changes window's Copy site tab.

See: Own site per copy (see `reference/lanes.md`), Own copy, Preview window (see `reference/preview.md`)

## Course kit

A teacher's course kept as an ordinary git repository, with one folder per assignment: starter code, tests, a CLAUDE.md, Plan files and skills. **Get an assignment** in New project makes a project from one folder, and Hand in packs the finished work into one file. Nothing is sent anywhere.

See: Course kit (see `reference/course-kit.md`), New project (see `reference/new-project.md`)

## Current task meter

The meter for Claude's step checklist, at the top of the Conversation window and in the To-do & plan window: the steps done of the total, and the work time left with how that was worked out.

See: To-do & plan window (see `reference/todo.md`), Conversation window (see `reference/conversation.md`)

## Dashboard

CodeWorks' first-version name for Home, still used on the keyboard shortcuts sheet: G then D goes to Home.

See: Keyboard shortcuts (see `reference/shortcuts.md`)

## Data and retention

A card in Settings › Features where you pick how long CodeWorks keeps its own records: activity events, fixed and ignored errors, the clipboard history and restore points. The starting values are what CodeWorks always kept. Claude Code's own transcripts are kept on Claude Code's schedule, not this one.

See: Data and retention (see `reference/retention.md`)

## Database copy

A copy of one of a project's declared databases, kept with a restore point, as long as the point is (48 hours unless changed in Data and retention), by Database restore points, so the database can be put back along with the files. It holds the database's real data, so it is never shown or sent to Claude. A safety copy, not a backup.

See: Database restore points (see `reference/db-restore.md`)

## Database layout (ER diagram)

A diagram of a database's tables: each box is a table with its columns, and each line says how two tables relate (one customer has many orders). "ER" is short for entity-relationship, the name of this kind of diagram. In the Flowchart window it is one of the five kinds; Mermaid calls it an erDiagram.

See: Flowchart window (see `reference/flowchart.md`)

## Database window

A window that shows the databases a project declares (in its `.codeworks/databases.json`, names only): their tables, the first rows, and read-only queries you type, with values that look like passwords hidden until you ask. It never lists the server's databases. **Draw layout** writes the tables and keys as a database layout for the Flowchart window.

See: Database window (see `reference/database.md`)

## Debug build

An app build made for testing, which Google Play doesn't accept; a release build is the one for Play. The Phone window installs the newest good one of either kind with Install latest debug or Install latest release.

See: Phone window (see `reference/phone.md`), Android builds window (see `reference/builds.md`)

## Debugging ON badge

A red button in the top bar that shows while a real phone, other than the marked test phone, is connected for debugging, so you don't forget to switch debugging off. Click it to open the Phone window on that phone. It reads Debugging still ON when CodeWorks couldn't switch debugging off on the phone.

See: Android tools (see `reference/android.md`), Phone window (see `reference/phone.md`), The top bar (see `reference/top-bar.md`)

## Decision log

The folder `docs/decisions` in a project: one short file per decision, written when you press Keep as decision on an answered question. A later decision replaces an earlier one by naming it; an old file is never edited. A new session is told, in one line, to look there before it reopens a settled question.

See: Decision log (see `reference/decision-log.md`)

## Dependency updates

A section of the Up next window that lists a project's outdated packages, one row each, and lines up an update as a plan first and then one package at a time, only when you type go. CodeWorks installs nothing itself.

See: Dependency updates (see `reference/dep-updates.md`), Up next window (see `reference/upnext.md`)

## Delete project

Removes what CodeWorks keeps about one project (its activity events, its errors and each feature's records of it), after showing the list and asking you to type the project's name. The project's folder always stays: CodeWorks doesn't remove project folders yet, and shows what the folder holds so you can remove it yourself.

See: Data and retention (see `reference/retention.md`)

## Design board window

A window of drawing boards that you and Claude both edit; each board is an Excalidraw file in the project's docs/design folder. Claude can draw on a board, work through the sticky notes you leave, and build what a board shows.

See: Design board window (see `reference/design.md`), Browser window (see `reference/browser.md`)

## Dev Console window

The window that shows what the console helper does in a project: a live, watch-only picture of its browser while a job works (with a Take the wheel button for a check only a person can pass), and the History of the project's jobs with every change and step. A job is something a session asked to set up on a developer console website (Google Cloud or the Anthropic Console, say); you approve it once in the session's Conversation window.


See: Dev Console window (see `reference/devconsole.md`), Settings (see `reference/settings.md`), Question cards (see `reference/question-cards.md`)

## Dev server

A small web server a project runs while it is being built, such as one started with npm run dev or PHP's built-in server, on a port of its own (5173 or 3000, say). It shows the app as it is right now, often reloading by itself, and the Preview window shows it.

See: Preview window (see `reference/preview.md`), Browser window (see `reference/browser.md`), Terminal window (see `reference/terminal.md`)

## Diagram file

A diagram saved as a plain text file in the project: `docs/diagrams/<name>.mmd` is the Mermaid text, and `docs/diagrams/<name>.layout.json` beside it remembers where each box sits. Claude and other tools read the text file; only the Flowchart window uses the layout file.

See: Flowchart window (see `reference/flowchart.md`)

## Dictate

A button that turns what you say into text in the message box, or another box, for you to check and send; nothing is sent by dictating. It runs on this server with Whisper, in English only.

See: Dictate and Read aloud (see `reference/dictation.md`), Conversation window (see `reference/conversation.md`)

## Diff

A comparison of two versions of a file: removed lines in red, added lines in green. The Changes window shows them side by side, and the Activity window shows each edit's own.

See: Changes window (see `reference/changes.md`), Activity window (see `reference/activity.md`)

## Do Anything box

One search box, opened with Ctrl+K or the magnifying glass in the top bar, that finds a project, session, window, command, Help topic or setting from a few plain words and does it. Every result says what it will do first; nothing in it deletes, stops or sends anything.

See: Do Anything box (see `reference/do-anything.md`), Keyboard shortcuts (see `reference/shortcuts.md`)

## Dock

To fix a window into the worksheet's grid: drag it by its header onto another window's edge, or to the far left or right of the page. A blue area shows where it will go.

See: Windows in a worksheet (see `reference/windows.md`), Layouts and templates (see `reference/layouts.md`)

## Docker

A program that runs software in sealed containers. The Activity page's System pane lists the containers running, or says that none are or that Docker isn't installed.

See: Activity page (see `reference/activity-page.md`)

## Done gate

A check CodeWorks runs itself when Claude ends a turn that changed files: the project's test and lint commands, the Style guide check, and whether the Requirements are marked met, as listed in the project's `done.md`. If something fails, Claude is sent back with what failed; after a few tries the turn is handed back to you. Only commands you approved in the Plan window's Done tab run.

See: Done gate (see `reference/done-gate.md`), Plan window (see `reference/plan.md`)

## Door

The one way into a CodeWorks server from outside it, picked when CodeWorks is installed on your own server: your own tailnet (Tailscale), an SSH tunnel from your own computer, or your own Cloudflare Tunnel and Access. Nothing on the internet reaches CodeWorks except through it, and your password is still asked behind it. A missing or wrong door setting closes CodeWorks rather than opening it.

See: The door (see `reference/door.md`)

## Drop folder

`~/android/apps`, where each Android app's session files its builds, failed ones included, in a folder named after the app's package name. The Android builds window reads it, and the Phone window installs from it.

See: Android tools (see `reference/android.md`), Android builds window (see `reference/builds.md`), Phone window (see `reference/phone.md`)

## Effort

How hard Claude thinks before it answers: Low, Medium, High, Extra high or Max. Higher is slower and uses more of your limits; the Conversation window's Effort menu changes it for one session, and Settings sets the default.

See: Permission prompts, Mode, Effort and Bypass (see `reference/permissions.md`), New session (see `reference/new-session.md`), Settings (see `reference/settings.md`)

## Elicitation

When an MCP connector stops mid-task and asks you something: a form to fill in, or a link to open to sign in. Claude Code reports it to CodeWorks the moment it happens (a hook of that name), so the session shows **Waiting for your answer** with the connector's name and its question, without CodeWorks reading the terminal. What you type into the form is never sent to CodeWorks.

See: When CodeWorks can't hear Claude (see `reference/hearing.md`), Activity window (see `reference/activity.md`)

## Elsewhere

"· elsewhere" after a session's state on Home means the session runs outside CodeWorks, for example in an SSH terminal. Bring into CodeWorks carries it on inside CodeWorks.

See: The Home page (see `reference/home.md`), Start here (see `reference/start.md`)

## Emulator

A pretend Android phone that runs inside this server, with nothing to plug in. The ones set up under `~/android/sdk` are listed in the Phone window, where you start and stop them.

See: Android tools (see `reference/android.md`), Phone window (see `reference/phone.md`)

## End

Home's End button: Claude Code in that session stops and its tab closes. The conversation is kept, so Resume brings it back later.

See: The Home page (see `reference/home.md`), Sessions and worksheet tabs (see `reference/sessions.md`)

## Error cleanup

The Conversation window's Error cleanup button: it sends Claude a ready-made request to go through its project's open errors in the Error inbox, fix the ones that aren't fixed yet, and mark them, and the ones already fixed, as fixed so they leave the list. It works for a session in a project on this server.

See: Error cleanup (see `reference/error-cleanup.md`), Conversation window (see `reference/conversation.md`), Error inbox (see `reference/errors.md`)

## Error inbox

A window with one list of the errors that happen on this server: PHP and Apache errors, database errors, errors in pages open in the Browser window, and failed tests and builds. Fix with Claude puts a full report on one into a session's message box.


See: Error inbox (see `reference/errors.md`), The top bar (see `reference/top-bar.md`)

## ETA

How long a step should take. Claude writes one under each step of its checklist; CodeWorks counts only Claude's working time against it, and marks a step red once it runs well past it.

See: To-do & plan window (see `reference/todo.md`), Handoff to a fresh session (see `reference/handoff.md`)

## Event

One report CodeWorks receives about a session: a prompt, a tool call starting or finishing, a notice, a helper starting, and so on. The Activity window shows one row per event.

See: Activity window (see `reference/activity.md`), Activity page (see `reference/activity-page.md`), Terminal window (see `reference/terminal.md`)

## Exam mode

A time-limited, closed-book setting for an exam in a supervised room: while it is on, the top bar says Exam until HH:MM and new sessions start as read-only study sessions (Claude's built-in tools for commands, edits and the web off, and your own ! shell commands and the prompt editor (Ctrl+G, /memory) too); sessions on another box don't start during one, and sessions already open keep their tools until they are restarted. It ends by itself at its end time.

See: Exam mode (see `reference/exam-mode.md`), New session (see `reference/new-session.md`)

## Excalidraw

A free drawing program for sketches and diagrams that look hand-drawn. Each Design board is an Excalidraw file, `docs/design/<name>.excalidraw`, that you and Claude both edit.

See: Design board window (see `reference/design.md`)

## Explain it back

The Interview window turned around: Claude asks you questions about your own changes, one at a time, and writes you a practice report. No score and no pass or fail; nothing leaves your server. Start it with Explain my work in the Changes window.

See: Explain it back (see `reference/explain-it-back.md`), Interview window (see `reference/interview.md`)

## Extra screen

Screen 2 or Screen 3: another CodeWorks window for another monitor, holding more of the same session's windows. Add screen opens one, it follows the session tab you pick in the main window, and a window's move button (or its menu › Move to) sends a window there.

See: Extra screens (see `reference/screens.md`), Windows in a worksheet (see `reference/windows.md`), Layouts and templates (see `reference/layouts.md`)

## Fault-first tests

Tests written by planting a few small, realistic bugs (faults) in a throwaway copy of a project and keeping the tests that catch the ones the old tests missed. The `/cw:fault-first-tests` command of the skills pack does it. A coverage number only says a line ran; a planted fault shows whether a wrong answer would be noticed.

See: CodeWorks skills pack (see `reference/skills-pack.md`)

## Feature switch

A tick box in Settings › Features that turns one optional piece of CodeWorks on or off. Off stops it at once (its buttons and windows go, its background work stops); on shows its buttons and windows at once and reaches the sessions you start after that. Saved data stays either way. Education has one switch for all its features.

See: Settings (see `reference/settings.md`)

## Files window

A window for browsing a project's folders, reading any text file with its code coloured, and making a quick edit. File paths Claude prints in the Terminal open here, at the right line.

See: Files window (see `reference/files.md`), Terminal window (see `reference/terminal.md`)

## Fingerprint (secret scan)

A short code that names one exact finding of the Secret scan (the rule, the file and the value together) without telling anything of the value. It is how you allow a false alarm: you type the finding's fingerprint, so an Allow is tied to that one finding. It is made with a secret key CodeWorks keeps for itself, so a weak password can't be worked back from it.

See: Secret scan (see `reference/secret-scan.md`)

## Fingerprint (work journal)

A SHA-256 hash the work journal works out for each line from the line itself and the fingerprint of the line before it, so a line changed or taken out in the middle shows when the fingerprints are checked. Lines taken off the end, or a journal deleted and started again, still check, and whoever controls the server could work out new ones for a rewritten journal, so they catch only careless or accidental changes, unless the newest one was handed to someone else at the time.

See: Work journal and hand-in packet (see `reference/work-journal.md`)

## Finished mark

The ✓ after a session's name on its worksheet tab: the session finished its turn, or answered one of your Ask AI questions, while you were on another tab or page, and you haven't opened its tab since. Home's Running now says "Finished at …, not looked at yet" under it. It is in the tab's own text colour and never changes the tab's colours; each device keeps its own (two CodeWorks windows in one browser share it). A session started outside CodeWorks never gets it, since it has no tab to open.

See: Sessions and worksheet tabs (see `reference/sessions.md`), The Home page (see `reference/home.md`)

## Finished work

The list of jobs a session finished that changed a file or made a commit, one card each across all your projects, oldest first. A card says what was asked, what changed and what CodeWorks could not see verified, and has Land, Send back and Park buttons. It costs no tokens: CodeWorks builds it from what it already stores.

See: Finished work window (see `reference/finished.md`), Review debt, Everything waiting on you (see `reference/waiting.md`)

## Fix with Claude

The Error inbox button that puts a full report on an error (where it came from, its message, the code around it and the last log lines) into a session's message box. Nothing is sent until you press Send.

See: Error inbox (see `reference/errors.md`)

## Fleet search

A search on Home (the **What Claude did** card) that finds the commands Claude ran, the files it read or changed, and what it searched for or fetched, in every session (up to the 100,000 most recent steps, as far back as CodeWorks keeps its activity record). It reads a masked copy of CodeWorks' own record of each step, never Claude's replies or the output of a command.

See: Fleet search (see `reference/fleet-search.md`)

## Floating window

A window that sits over the others instead of in the grid, with "floating · drag me to dock" in its header. New windows start floating. One resizes from any edge or corner, can be maximized, minimized or snapped to a half or quarter of the worksheet, and docks when dropped on another window's edge.

See: Windows in a worksheet (see `reference/windows.md`)

## Flow (saved browser run)

A short click-through of your page, saved as a plain file in the project (`flows/<name>.flow.json`): the steps you did in the Browser window plus the checks you added. Replay runs it again and says pass or fail. A pass means every step and check ran, not that the work is right.

See: Flows (see `reference/flows.md`), Browser window (see `reference/browser.md`)

## Flowchart window

A window of diagrams for the project, saved as Mermaid text files. You draw boxes and arrows by dragging, Claude can draw a diagram from the project's code, and Claude can change the code to match a diagram. The Design board stays the freehand drawing board.

See: Flowchart window (see `reference/flowchart.md`), Design board window (see `reference/design.md`)

## Folder session

A session started in a folder that isn't a project, such as your home folder. It works like any session, but the project windows (Files, Changes, Notepad, Style guide, Rules & memory, Future ideas, Design board) say "This folder isn't a project". Its checklist, handoffs and uploads are kept outside the folder, in its own folder under `~/.local/state/codeworks/folder-sessions/`.

See: New session (see `reference/new-session.md`), Handoff to a fresh session (see `reference/handoff.md`), Upload, drag and drop, paste (see `reference/upload.md`), To-do & plan window (see `reference/todo.md`)

## Frame

On a Design board, a box that holds one screen or one part, like a slide or an artboard. Present shows the frames as slides, and the Frames panel zooms to, renames, downloads or sends each one.

See: Design board window (see `reference/design.md`)

## Frozen version

The one exact copy of a mod that CodeWorks keeps when you add it: a repository at one commit, saved read-only. The mod never changes under you; a newer version is only looked at when you click Check for updates, and you decide.

See: Mods window (see `reference/mods.md`)

## Fuel forecast

A look ahead at your 5-hour usage: when the work in progress would use the limit up before it resets, the top bar says so as a range ("in about 25 to 60 minutes"), names the sessions using the fuel and offers to hold a session's queue or stop it. It only warns; it never stops anything by itself.

See: Fuel forecast (see `reference/fuel-forecast.md`), Top bar (see `reference/top-bar.md`)

## Future ideas window

A window holding your list of ideas for later, one list per project with the most wanted first, plus the ideas Claude suggests until you keep or drop them. Send to Claude puts an idea in the message box when you're ready for it.

See: Future ideas (see `reference/ideas.md`)

## Gemini tools

Two tools every session gets while the feature is on: make_image, which has Google's Gemini make a picture and saves it in the project's generated-images folder, and watch_video, which has Gemini watch a video file or YouTube link and answer in text. CodeWorks runs them through agy on your Google subscription, with a daily cap per project.

See: Gemini images and video (see `reference/gemini-tools.md`)

## Git

The program that keeps each project's history of saved versions (commits). New project sets it up with a first commit; the Changes and Files windows show its state but never commit.

See: Changes window (see `reference/changes.md`), New project (see `reference/new-project.md`), Style guide window (see `reference/style.md`)

## Git index

Git's staging area: what will go into the next commit. "working tree vs index" in the Changes window compares the file on disk with what git last recorded for it.

See: Changes window (see `reference/changes.md`)

## Goal

A finish condition you give Claude Code with `/goal`, such as "all tests pass". After every turn a small model checks whether the condition holds, and Claude keeps working until it does. The Status & helpers window shows the condition from the session's log, but not the checker's verdicts.

See: Workflows and goal (see `reference/workflows.md`)

## Gone quiet

On the Portfolio board (see `reference/portfolio.md`), a project with no commit, no change to its plan files and no session activity for more than the number of days set in Settings › Features (14 to start). It is a prompt to look, not a verdict: a project whose sessions never tick the plan can look quiet when it isn't.

See: Portfolio board (see `reference/portfolio.md`)

## Google Play

Google's app store. An Android app's own session uploads its releases there, and the Android builds window shows where the latest release stands.

See: Android tools (see `reference/android.md`), Android builds window (see `reference/builds.md`)

## Gradle

The build tool Android apps use. The app's session runs it to build the app, and files each build in the drop folder; when it keeps Gradle's output there as gradle.log, the Android builds window shows its errors and warnings.

See: Android builds window (see `reference/builds.md`), Android tools (see `reference/android.md`)

## Guard (rule guard)

A check that runs before each tool call and refuses the ones that match a rule you made a guard in Rules & memory. It reads the names in a call (a command's words, a file's path) and is a net against slips, not a wall.

See: Guards (Rule to guard) (see `reference/rule-guard.md`), Session guard (see `reference/session-guard.md`)

## Haiku

The quickest of the Claude models a session can run.

See: New session (see `reference/new-session.md`), Settings (see `reference/settings.md`)

## Hand in

The button in the Plan window's Assignment tab that runs the tests you approved in the Done tab and packs your work (its git history, the test results and the requirements) into one zip file for your teacher. The result says it was run on your server, so the teacher re-runs the work to mark it.

See: Course kit (see `reference/course-kit.md`), Done gate (see `reference/done-gate.md`)

## Hand-in packet

The file the work journal makes when you download it: the parts you picked (prompts, replies, steps, commits and the rest), as Markdown, a web page or the raw lines with their fingerprints, with a note of what it can and can't show.

See: Work journal and hand-in packet (see `reference/work-journal.md`)

## Handed back

What the Done gate does when Claude was sent back its approved number of times and the checks still fail: it stops, and the turn is yours. A card at the top of the Conversation window and the Plan window's Done tab say what still fails; Accept anyway takes the turn as it is and writes that in the log.

See: Done gate (see `reference/done-gate.md`)

## Handoff

A file a session writes when its conversation is getting long, with everything a fresh session needs: the goal, what is done, where things stand and the next steps. Press Handoff in the Conversation window (or in the red context alert's menu) to have Claude write one; once it is written, Start the new session (or Home › From handoff) starts the new session, told to read it first, with the old session's settings, its open Ask AI questions and its Up next jobs that haven't gone yet. Handoff's default, Continue here, fresh, instead clears the same session once the file is written and sends it the file as its first message, so you stay in the same tab with an almost empty context.

See: Handoff to a fresh session (see `reference/handoff.md`), Conversation window (see `reference/conversation.md`), The Home page (see `reference/home.md`)

## Handoff check

A free reading of a handoff file, before the session is cleared, for a goal, next steps and real files. Something missing holds the clear until Claude fixes the file or you press Clear anyway. It checks the file has the right parts, not that what it says is true.

See: Handoff check (see `reference/handoff-check.md`), Handoff to a fresh session (see `reference/handoff.md`)

## Handoff Desk

A window where requests wait that sessions made for other projects: when a session finds work that belongs to another project, its handoff_request tool puts the target project, a short title and the full prompt there, as well as telling you in its reply. You read the whole prompt, edit it if you like, and press Send to put it in the Up next list of a session of that project, or Dismiss it. Nothing is sent without your press. Not the same as a Handoff, which carries one session on into a fresh one.

See: Handoff Desk window (see `reference/handoffdesk.md`), Up next window (see `reference/upnext.md`), Everything waiting on you (see `reference/waiting.md`)

## Hard fuel stop

A ceiling you set on your own 5-hour usage. Near it the top bar warns you; at it, Up next holds its jobs, the next message is blocked and a running turn is stopped after its step, and the session shows on Needs you as over budget until you raise the ceiling or the window resets. It is a local stop on your own numbers, not a cap set by Claude's servers, and a net against slips, not a guarantee.

See: Hard fuel stop (see `reference/fuel-stop.md`), Up next window (see `reference/upnext.md`), Everything waiting on you (see `reference/waiting.md`)

## HEAD

Git's name for the commit the project is on now, usually the newest commit of the current branch. "staged vs HEAD" in the Changes window compares what is staged with it.

See: Changes window (see `reference/changes.md`)

## Heartbeat

A call a scheduled job makes to CodeWorks, on this server, when it finishes. If the call does not arrive within the job's period plus a grace time, Watch my site (see `reference/watch-my-site.md`) calls the job late and tells you in the top bar. Each job has its own private token, shown once.

See: Watch my site (see `reference/watch-my-site.md`)

## Helper

CodeWorks' everyday word for a subagent: a separate Claude that Claude starts to do one piece of work while it carries on. The Status & helpers window lists the ones running now.

See: Status & helpers window (see `reference/status.md`), To-do & plan window (see `reference/todo.md`), Ask AI window (see `reference/askclaude.md`)

## Helper memory

Private notes a helper (a subagent) keeps between sessions in a folder named after it, in the project's `.claude/agent-memory`, its `.claude/agent-memory-local`, or your `~/.claude/agent-memory`. The Rules & memory window lists them and can move one aside for 30 days.

See: Helper memory (see `reference/helper-memory.md`), Rules & memory window (see `reference/rules.md`)

## Helper session

A whole session a Claude session opened through CodeWorks, not one you started (a subagent is a helper inside a session). Home marks it **helper of** the session that opened it, and CodeWorks closes it once it has finished and sat idle for 10 minutes. Its work stays in History. If you type in it, it becomes yours and stays open.

See: Helper sessions (see `reference/helper-sessions.md`), The Home page (see `reference/home.md`)

## Hex code

A colour written as # and six digits or letters from a to f, such as `#2563eb`. The Style guide window takes colours this way, and a short code such as `#abc` stands for `#aabbcc`.

See: Style guide window (see `reference/style.md`)

## Hidden folder

A folder, or a file, whose name starts with a dot, such as .codeworks or .ssh. The folder browser in New session lists hidden folders only when you tick Show hidden folders.

See: New session (see `reference/new-session.md`), Files window (see `reference/files.md`)

## Hidden folders

The folders you hid on Home with Hide › "Hide every session in …" or "…and in folders under it": every session started in one is hidden, now and later. Home's **Hidden folders** button lists them, each with **Unhide**, and **Unhide everything** shows every hidden session and folder again. Not the same as a hidden folder, a folder whose name starts with a dot.

See: The Home page (see `reference/home.md`), Sessions and worksheet tabs (see `reference/sessions.md`)

## Hide (a session)

Home's **Hide** menu on a session's row (and under Running now): keeps a session, or every session in its folder, out of CodeWorks' lists, tabs, alerts, window-title count, notifications, Send to and phone page, without stopping it. The session keeps running, stays hidden after /clear, and **Show them** on Home brings hidden sessions back on that device. It is how to keep an always-on background session from being opened by mistake.

See: The Home page (see `reference/home.md`), Sessions and worksheet tabs (see `reference/sessions.md`), Everything waiting on you (see `reference/waiting.md`)

## Home folder

Your own folder on this server, written ~ for short. A session started there is a folder session, and Claude Code asks its trust question there at every start.


See: New session (see `reference/new-session.md`)

## Home page

The Home tab in the menu bar: every project and every Claude Code session on this server, running or ended, what needs you and what is running, with the buttons to start, open, resume, end and rename sessions. A new CodeWorks window opens on it.

See: The Home page (see `reference/home.md`), Start here (see `reference/start.md`)

## Hook

A short command Claude Code runs by itself at set moments, such as before and after each tool call or when you send a prompt. CodeWorks' hooks report each such moment to CodeWorks, which is how it knows what every session is doing.

See: Activity window (see `reference/activity.md`), Status & helpers window (see `reference/status.md`), Settings (see `reference/settings.md`)

## Hooks

The Claude Code hooks CodeWorks installs from Settings › Claude Code hooks: entries for 17 events (and up to five newer ones, if your Claude Code knows them) in `~/.claude/settings.json` that report each prompt, tool call and notice to CodeWorks. They only report and never approve or block anything, and Claude Code keeps working while CodeWorks is down. Each report carries a key: a session CodeWorks started sends its own, anything else the shared one; when hooks go missing or a key stops matching, the top bar says "CodeWorks can't hear Claude". The session guard in the same card is separate and off until you install it: it refuses commands that would end every session (see Session guard (see `reference/session-guard.md`)).

See: Settings (see `reference/settings.md`), Activity page (see `reference/activity-page.md`), The top bar (see `reference/top-bar.md`)

## HTTPS

The secure kind of web address (https://), encrypted and proven by a certificate. CodeWorks runs only on https, which is also why the Preview needs an address of its own: a secure page can't show a plain http dev server inside it.

See: CodeWorks as an app on the PC (see `reference/installed-app.md`), Preview window (see `reference/preview.md`)

## Idea column

The first column of the Plan window's board. It is your Future ideas (see `reference/ideas.md`) list itself, the same file (`.codeworks/ideas.md`), not a copy: an idea leaves it only when you move it to Planned, and moving it back puts it back.

See: Plan (see `reference/plan.md`), Future ideas (see `reference/ideas.md`)

## Injection drill

A card in Settings › Features that hands a fixed list of booby-trapped texts (a README, a web page, an error message, an add-on, a pasted log) to the CodeWorks guard that should act on each, and lists which caught which, which didn't, and which are switched off. It reports these cases only, never that anything is safe.

See: Injection drill (see `reference/injection-drill.md`), Session guard (see `reference/session-guard.md`)

## Input line

The line on Claude Code's screen where you type to Claude; it starts with ❯. CodeWorks types your messages and answers into it, and when a session has no Conversation window open, buttons such as Fix with Claude leave their text there for you to send with Enter.

See: Terminal window (see `reference/terminal.md`), Conversation window (see `reference/conversation.md`)

## Inspector

In the Flowchart window, the pane over the right of the canvas that shows the details of the box or arrow you clicked: its name, shape and arrow style, and in a database layout its columns and the four choices for each end of a relationship.

See: Flowchart window (see `reference/flowchart.md`)

## Install step

One piece of the installer that puts CodeWorks on your own server (Ubuntu basics, the firewall, Node, Claude Code, and so on). Each step is a pair of small files in the repo, a bash piece and a few lines saying what to call it, which install pick turns it on and which installer runs it, so adding a step is adding a file.

See: The door (see `reference/door.md`)

## Installed app

CodeWorks installed from Chrome as an app on the PC: it runs in its own window with its own taskbar icon, like Excel, and can show desktop notifications. Settings › Install as app installs it.

See: CodeWorks as an app on the PC (see `reference/installed-app.md`), Settings (see `reference/settings.md`)

## Interrupt

To stop what Claude is doing, the same as pressing Esc in the terminal: Stop beside Send, or Stop Claude on the Sessions menu bar. The session keeps running, ready for your next message.

See: Conversation window (see `reference/conversation.md`), Permission prompts, Mode, Effort and Bypass (see `reference/permissions.md`), Sessions and worksheet tabs (see `reference/sessions.md`)

## Interview me

A Home button that has Claude ask you about an idea one question at a time, as clickable cards, and write a spec as you answer; Send to planning then turns the finished spec into PLAN.md. Nothing gets built until you ask.

See: Interview window (see `reference/interview.md`), The Home page (see `reference/home.md`), New project (see `reference/new-project.md`)

## Interview window

The window of an Interview me session: the question card, your answers so far (each with Change), and the spec as it grows. It opens wide on the left of the interview's worksheet.

See: Interview window (see `reference/interview.md`), Layouts and templates (see `reference/layouts.md`)

## Judge command

A command such as `npm test` that the Bake-off window runs itself in each lane's copy, one copy at a time, sealed off from the network, so a lane can't claim its tests passed. Passed means it ended with exit code 0; it says nothing about what isn't tested.

See: Bake-off window (see `reference/bakeoff.md`)

## Keep mine and Load theirs

The two choices CodeWorks offers when a file you were editing changed on disk meanwhile, usually because Claude edited it: Keep mine saves your version over it, and Load theirs drops your unsaved changes and takes the version on disk. The Rules & memory window calls them Keep mine and save over it, and Use theirs.

See: Notepad window (see `reference/notepad.md`), Design board window (see `reference/design.md`), Style guide window (see `reference/style.md`), Rules & memory window (see `reference/rules.md`), Future ideas (see `reference/ideas.md`)

## Key ring

The list of keys a project's console jobs made (API keys, service account files, signing keys): what each is, where it is kept, what it can do and its rotate-by day. It never holds a key itself. It is the Keys tab of the Dev Console window, while the Key ring is on in Settings › Features (Safety).

See: Key ring (see `reference/key-ring.md`), Dev Console window (see `reference/devconsole.md`)

## Language server

A program that understands one programming language's code the way an editor does. With one running, Claude Code sees type errors right after it edits a file and can look code up by name instead of searching text. It starts on the first edit of a matching file, and Claude Code needs both the program on the PATH and a mod that names it. The Mods window's Language help lists the languages in a project and whether the program is there.

See: Mods window (see `reference/mods.md`)

## Launch part

A feature's own addition to the start of every new session while the feature is on in Settings › Features: its row's value from New session, extra settings, a note in Claude's instructions, or a folder Claude may read or write. CodeWorks checks each one first; a part that would change what CodeWorks sets itself, fails, or takes longer than 5 seconds is left out, and the session's timeline says why. Restarts and the move to the other account start each part again.

See: New session (see `reference/new-session.md`), Timeline & notes window (see `reference/timeline.md`)

## Kiro

A spec tool (kiro.dev) that keeps each spec as three files: requirements, design and tasks. Right-sized specs can write a finished spec out in that layout. The folder it uses is not confirmed, so the export is a starting point to check.

See: Right-sized specs (see `reference/right-sized-specs.md`)

## launch.json

The file .claude/launch.json that Claude's desktop app keeps to say how to start a project's dev servers. The Preview window's Dev servers button lists them with the exact command to copy and run in a terminal; CodeWorks does not start them.

See: Dev servers from launch.json (see `reference/preview-launch.md`), Preview window (see `reference/preview.md`)

## Layout

How a worksheet's windows are arranged. Each project remembers its own by itself; the Layout menu turns a worksheet into an even grid, and Reset to standard layout goes back to the standard grouped windows (Classic 4 × 2 gives the older eight single windows).

See: Layouts and templates (see `reference/layouts.md`), Windows in a worksheet (see `reference/windows.md`)

## Layout template

A layout saved under a name with Save as template, to use again in any project with Apply template. The startup default template is used for the projects that have no layout of their own.

See: Layouts and templates (see `reference/layouts.md`), Extra screens (see `reference/screens.md`)

## Learning dial

A per-project setting for how much Claude does: Just do it, Explain, Pair, Coach or Off. It is part of the Education features. It is a learning aid and a clear rule, not a lock.

See: Learning dial (see `reference/learning-dial.md`), New session (see `reference/new-session.md`)

## Line comment

A note you leave on one line of a diff in the Changes window (click the line's number), the way a code review does. Comments wait in your browser until you send them all to Claude as one message, through Up next or the message box; each says its file, line and which diff it was written on, so Claude finds the place after lines move.

See: Line comments on the diff (see `reference/diff-comments.md`), Changes window (see `reference/changes.md`)

## Live reload

A dev server feature that reloads the page by itself each time a file changes, so the Preview shows Claude's changes as they are saved.

See: Preview window (see `reference/preview.md`)

## Live screen

The Phone window's Live view: the phone's screen as it is right now, which you can tap, swipe and type on from your desk.

See: Phone window (see `reference/phone.md`)

## Load average

How busy the processor has been: how many programs were running or waiting for it, averaged over the last 1, 5 and 15 minutes. The Activity page shows the three after CPU.

See: Activity page (see `reference/activity-page.md`)

## localhost

The name a computer uses for itself, at the address 127.0.0.1. An address such as http://localhost:5173 that Claude prints means a program on this server, so CodeWorks opens it through its preview address to make it work from your PC. The Preview reaches programs that listen on 127.0.0.1 or on all addresses (0.0.0.0).

See: Preview window (see `reference/preview.md`), Terminal window (see `reference/terminal.md`), Settings (see `reference/settings.md`)

## Log level

How serious a log line is: Verbose, Debug, Info, Warning, Error, Fatal or Assert (V, D, I, W, E, F and A). The Logcat window's level list hides the lines below the level you pick.

See: Logcat window (see `reference/logcat.md`)

## Logcat

Android's running log of what the system and its apps are doing. The Logcat window shows a phone's logcat live, with its crashes as red blocks.

See: Logcat window (see `reference/logcat.md`), Android tools (see `reference/android.md`), Error inbox (see `reference/errors.md`)

## Logcat window

A window showing a phone's live log, with filters for the app, the level and words, crashes and freezes as red blocks, and the lines you tick sent to Claude. CodeWorks reads a phone's log, and so catches its crashes, only while a Logcat window is open on it.

See: Logcat window (see `reference/logcat.md`), Android tools (see `reference/android.md`)

## LVM

The Logical Volume Manager: the way this server's system drive is set up. The Activity page lists that drive as Root (LVM).


See: Activity page (see `reference/activity-page.md`)

## Main coder

In a Coordinator session, the Opus Claude that does the coding in the background for the coordinator you talk to. It reads the code, makes the change, runs the tests and hires its own helpers (each on the cheapest model that does its job well), then reports back to the coordinator. It can't ask you anything itself: its questions reach you through the coordinator.

See: New session (see `reference/new-session.md`), Sessions and worksheet tabs (see `reference/sessions.md`)

## Main window

The CodeWorks window with the menu bar and the worksheet tabs. It decides which session the extra screens show, and only it has the keyboard shortcuts.

See: Extra screens (see `reference/screens.md`), Keyboard shortcuts (see `reference/shortcuts.md`)

## MariaDB

The database server that runs on this server, which speaks MySQL's language. Its errors and warnings land in the Error inbox as MySQL, under the project mariadb.

See: Error inbox (see `reference/errors.md`)

## Mark up

Drawing on a picture before it goes to Claude: pen, arrow, box, circle, words, a crop and a blur box. Save puts a marked copy in the message box in the picture's place; after a blur the original is removed from the uploads folder. The Browser window's own **Mark up** draws on a picture of the page instead, with a red pen, a highlighter and numbered notes, page by page.

See: Mark up pictures before they go to Claude (see `reference/markup.md`), Mark up a page (see `reference/browser.md`)

## Markdown

A plain-text way of writing formatted text: `#` for a heading, `-` for a list item, `**` around bold words. Claude's checklists, handoffs, specs and plans, your notes and these help pages are Markdown files (.md).

See: To-do & plan window (see `reference/todo.md`), Handoff to a fresh session (see `reference/handoff.md`), Notepad window (see `reference/notepad.md`)

## Maximize

A window's title-bar button (a square) that makes the window fill the whole worksheet, between the menu bar and the worksheet tabs. Double-click (or double-tap) the empty part of a title bar does the same. A maximized window keeps its own place and size, so Restore puts it back exactly. Docked windows can be maximized too: the others stay where they are underneath.

See: Windows in a worksheet (see `reference/windows.md`)

## MCP server

A program or a web address that gives Claude extra tools through the Model Context Protocol (MCP); CodeWorks calls them connectors. They come from your claude.ai account, from Claude Code's settings on this server, or with a plugin.

See: Tools & connectors (see `reference/tools.md`)

## Memory

Short notes Claude Code keeps about a project from one session to the next, one file each, listed in MEMORY.md in the project's own folder under `~/.claude/projects`. New project and the Rules & memory window add entries; to change or remove one, ask Claude.

See: Rules & memory window (see `reference/rules.md`), New project (see `reference/new-project.md`)

## Memory headroom check

A sentence in plain words, shown just before something heavy starts (Chrome for the Browser window, or a mod that brings a language server), saying how much memory is free right now. It warns and never stops anything from starting.

See: Memory headroom check (see `reference/memory-headroom.md`), Browser window (see `reference/browser.md`), Mods window (see `reference/mods.md`)

## Menu bar

The bar across the top of CodeWorks: the menu tabs (Home, Sessions, Activity, Control, Settings, Help), the commands of the page you are on, and at the right the alerts, your usage limits and a few buttons. The help also calls it the top bar.

See: The top bar (see `reference/top-bar.md`), Start here (see `reference/start.md`)

## Mermaid

A short text format for diagrams: you write the boxes and arrows as lines of text (`Sign in --> Check password`) and a tool draws the picture. The Flowchart window saves every diagram as a Mermaid file and edits it for you as you drag. Claude can also draw on a Design board from one: flowcharts and sequence, class, database and state diagrams arrive as shapes you can edit, other kinds as a picture.

See: Flowchart window (see `reference/flowchart.md`), Design board window (see `reference/design.md`)

## Message box

The box at the bottom of the Conversation window where you type to Claude; Enter sends. It keeps each session's half-typed text, and buttons in other windows (Fix with Claude, Give to Claude, Send to Claude, and Send to on a code block in another session) put text in it for you to read and send. The pictures in it show as thumbnails above it, each with Mark up.

See: Conversation window (see `reference/conversation.md`), Mark up pictures before they go to Claude (see `reference/markup.md`), Error inbox (see `reference/errors.md`), Notepad window (see `reference/notepad.md`), Future ideas (see `reference/ideas.md`), Send a code block to another session (see `reference/send-to.md`)

## Method pack

A mod on the Recommended tab that changes how Claude works rather than adding a tool, for example one that makes Claude explain its choices or hand you small pieces of code to write. It does this by adding instructions when a session starts. Nothing here says it makes Claude better, only different, and its card says what it changes. A role pack is the other kind of pack.

See: Mods window (see `reference/mods.md`)

## Milestone

A point on the way to a finished project, like "First version", that groups features on the Plan window's board. It can have a due date, and its progress bar shows how many of its features are in Done ("3 of 5 done").

See: Plan (see `reference/plan.md`)

## Minimize

A floating window's title-bar button (a dash) that tucks the window away into the Minimized bar. It keeps running: a Terminal stays connected and keeps its size, a Files editor keeps its edits. Docked windows can't be minimized.

See: Windows in a worksheet (see `reference/windows.md`)

## Minimized bar

The group of chips at the right end of the worksheet tabs bar (on Screen 2 and 3, at the right of that screen's bar), one per minimized window, under the caption "Minimized". Click or tap a chip to bring its window back in front.

See: Windows in a worksheet (see `reference/windows.md`), Sessions and worksheet tabs (see `reference/sessions.md`)

## mise

A free open-source tool (MIT licence) that reads a project's toolchain file and installs the language versions it names, such as Node 24 or Python 3.13, into the working user's own folder. CodeWorks never runs mise on a project's file itself.

See: Toolchain file (see `reference/toolchain.md`)

## Mobile flow

A phone test written as a short plain file in an Android project: `flows/sign-in.mobile.json`, a list of steps such as open the app, tap Sign in, type a name, see the word Welcome. The Mobile flows window runs it on the test phone or a marked emulator and shows pass, fail or could not run for each step. A flow is only data: CodeWorks never runs anything a file contains beyond its fixed step words.

See: Mobile flows window (see `reference/mobileflows.md`)

## Mobile flows window

The window that lists a project's mobile flows, runs one on the test phone or a marked emulator, shows each step's result and a screenshot of where it failed, and saves a new flow.

See: Mobile flows window (see `reference/mobileflows.md`), Android tools (see `reference/android.md`)

## Mod

An add-on, packaged like a plugin, that changes Claude Code's own screen or behaviour, such as a line above its prompt, a slash command or a hook. CodeWorks' bridge mod is one. Its code runs inside Claude Code with your full access, so the Mods window freezes one exact version, has it checked and turns it on for one project only.

See: The top bar (see `reference/top-bar.md`), Terminal window (see `reference/terminal.md`), Mods window (see `reference/mods.md`)

## Mod calls

The things a mod's code asks Claude Code to do for it, as Claude Code lists them in its own check: reading or writing files, starting programs, making network requests, using your Claude plan for its own questions, sending prompts as if you typed them. The Mods window turns each into a plain sentence. A call CodeWorks has no plain words for is shown by its raw name.

See: Mods window (see `reference/mods.md`)

## Mod check

The reading Opus does of every file of a mod before it can be turned on, plus a scan of the files and Claude Code's own validation. It ends in a plain verdict: what the mod can reach (files, programs, network, environment) and why, where data goes, and what to be careful about.

See: Mods window (see `reference/mods.md`)

## Mode

Short for the permission mode: how much Claude asks before it acts. The Mode button in the Conversation window's toolbar shows it and changes it.

See: Permission prompts, Mode, Effort and Bypass (see `reference/permissions.md`), Conversation window (see `reference/conversation.md`), Status & helpers window (see `reference/status.md`)

## Model

Which Claude a session runs: Opus (most capable), Sonnet (fast and strong) or Haiku (quickest). You pick it in New session, Settings sets the default, and the Status & helpers window shows it.

See: New session (see `reference/new-session.md`), Settings (see `reference/settings.md`), Status & helpers window (see `reference/status.md`)

## Mods window

A window, for one project at a time, to find Claude Code mods, add them (each is frozen and checked first), turn them on for the project and turn them off again. Its tabs are Find more, My mods and This project.

See: Mods window (see `reference/mods.md`)

## Needs you

A session waiting for your answer: Claude asked a question, wants your permission, or has a console job waiting for your approval. Its worksheet tab flashes, the top bar shows "… needs you", and Home's Needs you card lists it, with the answers as buttons when they are a simple choice. The card's **X** and **Clear all** take a row off it (only off the card: the tab still flashes) until it happens again. A test session waiting never counts.

See: The Home page (see `reference/home.md`), Sessions and worksheet tabs (see `reference/sessions.md`), The top bar (see `reference/top-bar.md`), Question cards (see `reference/question-cards.md`)

## New-package check

A Safety feature: before a session adds a package (an install, `npx`, or a commit that adds one to a dependency list), CodeWorks looks the name up in its public registry and holds the command for your typed approval when the package doesn't exist, is very new, has a known advisory, or can't be checked there. Only package names leave this server. On to begin with.

See: New-package check (see `reference/package-check.md`)

## New project

A Home button that makes a new project folder with its CLAUDE.md, Claude's memory for it, git and a first commit, then starts a session in it.


See: New project (see `reference/new-project.md`), The Home page (see `reference/home.md`)

## New session

The box that starts Claude Code in a folder you pick, a project or any folder of yours, with the model, permission mode, effort and first message you choose, and opens its worksheet. Open it from Home, or press N.

See: New session (see `reference/new-session.md`), The Home page (see `reference/home.md`), Keyboard shortcuts (see `reference/shortcuts.md`)

## Notepad window

A window for your own notes on a project: plain files in `.codeworks/notes/` that save as you type. Give to Claude puts a note's path in your message box.

See: Notepad window (see `reference/notepad.md`), Timeline & notes window (see `reference/timeline.md`)

## Office-hours packet

The page **I'm stuck** in the Conversation window builds from what CodeWorks saw in a session (your last prompts, the errors still open, what was tried, the files and commits, the git branch), masked, with your own words at the top, for you to copy or download and take to office hours yourself. CodeWorks sends it nowhere.

See: I'm stuck (office-hours packet) (see `reference/office-hours.md`)

## Open to the world

The Browser window setting that lets it open any site on the internet, not just Our sites. Errors from pages opened this way aren't collected.

See: Browser window (see `reference/browser.md`), Error inbox (see `reference/errors.md`)

## Open VSX

The free, open store of editor add-ons (extensions) run by the Eclipse Foundation, not by Microsoft. CodeWorks takes the Code window's add-ons from it, each at one exact version it has checked (CodeLLDB alone comes from its author's own release page, as the store holds only a downloader for it); the store itself is turned off inside the editor.

See: Code window (see `reference/code.md`)

## OpenClaw

An open-source agent gateway you can install on this server (the installer's openclaw option). With **Settings › Features › OpenClaw** on (it starts off), the Control page has a column for it, where its config can be changed through a previewed patch, and the Tools & connectors window shows whether its gateway runs; nothing in CodeWorks restarts or upgrades it.

See: The Control page (see `reference/control.md`), Tools & connectors (see `reference/tools.md`)

## Opengrep

A free program (LGPL-2.1 licence, a fork of Semgrep) that finds code patterns, such as an SQL string built by joining a variable. The code check runs it, in a sandbox with no network, with rules CodeWorks wrote itself.

See: Free-licence code check (see `reference/code-check.md`)

## Opus

The most capable Claude model, and the one new sessions start with unless you change the default in Settings.

See: New session (see `reference/new-session.md`), Settings (see `reference/settings.md`)

## Outbound ledger

A list of every outside site CodeWorks' own browser (the Browser window) reached or was refused, with when and how many times, in the Tools & connectors window. A record of what was reached, not a judgement that it is safe.

See: Outbound ledger (see `reference/outbound-ledger.md`), Tools & connectors window (see `reference/tools.md`)

## Our servers

The servers, besides this server, that the Browser window may open while it is on Our sites; Edit our servers… changes the list. A server ticked Production shows a red PRODUCTION bar over its pages.

See: Browser window (see `reference/browser.md`)

## Own copy

A copy of a project that one session works in: a git worktree CodeWorks makes in its own copies folder, outside the project, on a branch of its own (`cw/<name>`), started from the commit the project is on. Another session in the project can't overwrite its edits. You merge it back or remove it from the Changes window's Own copy tab. It separates files only: ports and databases are still shared.

See: Own-copy sessions (see `reference/own-copies.md`), Two sessions in one folder (see `reference/same-folder.md`)

## Our sites

The Browser window's default setting: it opens only pages on this server and on Our servers, and stops anything else with a note. The same menu has Open to the world.

See: Browser window (see `reference/browser.md`), Error inbox (see `reference/errors.md`)

## Out-of-memory kill

What the kernel does when a program uses more memory than it may: it stops that program. It happens when the whole server runs out of memory, and also when a program goes over a limit set on it, such as the 1 GB cap on the checks CodeWorks runs. Linux keeps a running count of these since the machine started. Server health history (see `reference/server-health.md`) tells you when the count rises and says how many; it can't say which program or which of the two reasons, because only the kernel log names them.

See: Server health history and alerts (see `reference/server-health.md`), The top bar (see `reference/top-bar.md`)

## Package id

An Android app's permanent id on Google Play, written like a web address backwards, for example com.yourname.partsapp. It can't be changed once the app is published, so New project asks for it with care.

See: New project (see `reference/new-project.md`), Android tools (see `reference/android.md`)

## Package name

Android's own name for the package id, the app's permanent id. CodeWorks names each app's folder in the drop folder after it, and files an app's crashes and build errors under it in the Error inbox.

See: Android tools (see `reference/android.md`), Android builds window (see `reference/builds.md`), Error inbox (see `reference/errors.md`), Logcat window (see `reference/logcat.md`)

## Pairing

Letting a phone and this server trust each other for wireless debugging, once per phone: in the Phone window, scan the QR code with the phone, or type in the 6-digit pairing code the phone shows. The test phone, plugged in by USB, needs no pairing.

See: Phone window (see `reference/phone.md`), Android tools (see `reference/android.md`)

## Park the fleet

One press that asks every working session to stop at a safe point, write a handoff file and, where it is safe, commit on a branch of its own; Bring back resumes them later and points each at its file. It spends a turn of usage in each.

See: Park the fleet (see `reference/park.md`), Up next window (see `reference/upnext.md`)

## Parked idea

An idea set aside for later. Tell Claude to park one ("not now", "add it to my future options") and, where Claude knows the list, it goes into Future ideas (`.codeworks/ideas.md`) instead of PLAN.md.

See: Future ideas (see `reference/ideas.md`)

## Permission mode

How much Claude asks before it acts: Ask me first, Accept edits, Plan only, Auto or Bypass. The Conversation window's Mode menu changes it for a session; New session and Settings choose the one a session starts in.

See: Permission prompts, Mode, Effort and Bypass (see `reference/permissions.md`), New session (see `reference/new-session.md`), Settings (see `reference/settings.md`), Status & helpers window (see `reference/status.md`)

## Permission prompt

Claude Code asking for your OK before it runs a command or edits a file. CodeWorks shows it as a card in the Conversation window, with Claude Code's own choices as buttons.

See: Permission prompts, Mode, Effort and Bypass (see `reference/permissions.md`), Conversation window (see `reference/conversation.md`)

## Phone layout

The simpler, older layout CodeWorks shows in a window narrower than 600 pixels, such as a phone held upright: one panel at a time, with a Sounds switch of its own. To send files from the phone, the phone page is quicker.

See: Sending files from the phone (see `reference/phone-page.md`), Sessions and worksheet tabs (see `reference/sessions.md`), Settings (see `reference/settings.md`)

## Phone page

`/phone.html`, a small page made for the phone: pick a running session, add screenshots, photos or any other files and a note, and send them to Claude. The phone's Share menu sends to it once CodeWorks is installed on the phone.

See: Sending files from the phone (see `reference/phone-page.md`), Upload, drag and drop, paste (see `reference/upload.md`)

## Phone window

A window that connects an Android phone or an emulator: install and run the app Claude built, see its screen as a screenshot, a recording or live, hand what you see to Claude, and switch debugging off when you are done.

See: Phone window (see `reference/phone.md`), Android tools (see `reference/android.md`)

## PHP

The programming language many of the sites on this server are written in. PHP's warnings and errors from the Apache logs land in the Error inbox.

See: Error inbox (see `reference/errors.md`), Preview window (see `reference/preview.md`)

## Pick

The Browser window's way to show Claude what to change: switch Pick on, click each part of the page that should change and write a note on it, then send them all at once. Claude gets each note with a picture of the part and where it is made in the project's code.

See: Browser window (see `reference/browser.md`), Preview window (see `reference/preview.md`)

## PID

A process id: the number the system gives each running program. The Activity page's list of the busiest programs shows it.

See: Activity page (see `reference/activity-page.md`)

## Pin

Means several things in CodeWorks: pinning a note to a session's timeline, and pinning a Clipboard history item so it never drops off the list. You can also pin the installed app to the Windows taskbar.


See: Timeline & notes window (see `reference/timeline.md`), Clipboard history (see `reference/clipboard.md`), Tools & connectors (see `reference/tools.md`), CodeWorks as an app on the PC (see `reference/installed-app.md`)

## Pin (keep awake)

The pin beside Sleep on Home: it keeps that one session from being put to sleep, by the timer or by Sleep now, until you unpin it.

See: Sleep and wake (see `reference/sleep.md`)

## Piper

The text-to-speech program that reads Claude's messages aloud, on this server itself, in a US English voice.

See: Dictate and Read aloud (see `reference/dictation.md`)

## Plan only

The permission mode in which Claude researches and plans but changes nothing. Claude Code calls it plan.

See: Permission prompts, Mode, Effort and Bypass (see `reference/permissions.md`), New session (see `reference/new-session.md`)

## Plan window

A window with the project's roadmap board and its list of requirements. Features move from the Idea column to Planned, Building and Done, grouped into milestones; Hand to Claude and Check the work put a message in the message box for you to send. A professor can hand a class a plan as two plain files. Not to be confused with the To-do & plan window, which shows Claude's step checklist and PLAN.md.

See: Plan (see `reference/plan.md`), Future ideas (see `reference/ideas.md`), To-do & plan window (see `reference/todo.md`)

## PLAN.md

A project's plan: `- [ ]` checkbox lines under `##` headings, in the project's top folder (or docs/PLAN.md). The Whole plan meter counts its ticked boxes, and an interview's Send to planning writes one.

See: To-do & plan window (see `reference/todo.md`), Interview window (see `reference/interview.md`), The Home page (see `reference/home.md`)

## Plugin

A package that adds skills, agents, commands or connectors to Claude Code. The Tools & connectors window lists the installed ones, and the Control page installs, updates and removes them.

See: Tools & connectors (see `reference/tools.md`)

## Pop-up

A window a web page opens by itself. Browsers block them unless you allow them for the site, and extra screens come back by themselves at the next start only when pop-ups are allowed for CodeWorks.

See: Extra screens (see `reference/screens.md`), Browser window (see `reference/browser.md`)

## Port

A number that picks one program among the many a computer serves, written after a colon: localhost:5173 is the program on port 5173. Each dev server takes a port of its own, and the Preview window shows one port at a time.

See: Preview window (see `reference/preview.md`), Browser window (see `reference/browser.md`)

## Portfolio board

A card on Home with one row per project: its phase, open steps and Plan-board cards, last commit, new tokens used this week and a gone quiet flag. It reads each project's own files and git; nothing is typed into it.

See: Portfolio board (see `reference/portfolio.md`), Home (see `reference/home.md`)

## Practice score

The number of points the teacher's tests give your work when they run on your own server. It is labelled "as run on your server" because you control everything on it, so it is not a grade: your teacher re-runs the work to mark it.

See: Autograding (see `reference/autograding.md`), Course kit (see `reference/course-kit.md`)

## Preview window

A window that shows a web app running on this server on a port of its own, such as a dev server Claude started, so you can watch what Claude builds. It stays empty until you pick or type that port (only the last Preview window you opened a page in brings its page back by itself, on a recognised web server that is still running), and making its list sends nothing to any program; the Apache sites on the normal web port open in the Browser window instead.

See: Preview window (see `reference/preview.md`), Browser window (see `reference/browser.md`)

## Production

A server that runs the real, live system with real data. The Browser window shows a red PRODUCTION bar over pages from a server ticked Production in Our servers.

See: Browser window (see `reference/browser.md`)

## Project

A folder directly inside one of your project roots, hidden and dependency folders aside. A project gets the project windows (Files, Changes, Notepad and the rest) and remembers its own layout.


See: The Home page (see `reference/home.md`), Files window (see `reference/files.md`), Notepad window (see `reference/notepad.md`), New project (see `reference/new-project.md`), Settings (see `reference/settings.md`)

## Project roots

The folders CodeWorks scans for projects, set on the Settings page. Every folder directly inside one is a project.


See: Settings (see `reference/settings.md`), The Home page (see `reference/home.md`)

## Projector layout

The layout Present shows on a classroom projector: one session's Conversation, Changes and Preview windows, with a slim top bar that shows only the session's name, a small pause mark and an Exit button. It hides usage numbers, the account name, other sessions' names and the clipboard history. It hides CodeWorks' own parts only, not what is written in the windows.

See: Projector layout (see `reference/projector.md`), Layouts and templates (see `reference/layouts.md`)

## Prompt

A message you send to Claude. The Activity window marks each one with ❯, and the Timeline & notes window lists them.

See: Activity window (see `reference/activity.md`), Timeline & notes window (see `reference/timeline.md`)

## Prompt atlas

CodeWorks' checked-in list of the screens Claude Code can stop at, each with what recognises it, what CodeWorks shows for it and whether a key may ever be pressed for you. Today the only key is the Enter on the first-run text style screen. A screen Claude Code shows that isn't in the list raises "may be stuck" with a copy of the screen, so a new Claude Code release can't silently strand someone.

See: When a session may be stuck (see `reference/stuck.md`), Question cards (see `reference/question-cards.md`)

## Prompt panel

CodeWorks' first-version name for the message box, still used on the keyboard shortcuts sheet. Today it is the Prompt tab of the phone layout.

See: Keyboard shortcuts (see `reference/shortcuts.md`)

## Proof packet

The evidence of a session's work in one saved page, made in the Proof window: what was not verified (by rules), the test and build runs with their results, pictures and a recording of the session's Browser window, and what changed since the session began. It shows evidence, not a grade.

See: Proof packet window (see `reference/proof.md`)

## Proxy

A go-between that passes requests on to another program and brings the answers back. CodeWorks runs one at its preview address, on port 7444, that passes the Preview window's requests to the chosen port on this server.

See: Preview window (see `reference/preview.md`)

## Pull request

A proposal to merge the work on one branch into another, kept on a code host such as GitHub where others can review it and where checks run on it. CodeWorks reads a branch's pull request with GitHub's gh program (no tokens) and shows it as a line and a small chip.

See: Pull request strip (see `reference/pull-requests.md`), Changes window (see `reference/changes.md`)

## Question card

A multiple-choice question from Claude, shown as clickable buttons at the bottom of the Conversation window. Click an option, type your own answer, or press Don't answer.

See: Question cards (see `reference/question-cards.md`), Conversation window (see `reference/conversation.md`), Interview window (see `reference/interview.md`)

## Read aloud

A button under each of Claude's messages that reads it out on the device you are using, made by Piper on this server. Code blocks are skipped.

See: Dictate and Read aloud (see `reference/dictation.md`)

## Recipe

A project's setup kept as a starter: its files and folder layout, CLAUDE.md, Plan cards, skills and window layout. Pick one under Start from in New project to begin a new project with all of it in place. Each recipe carries the date and versions it was made with and a test, and shows amber when old and red when its test fails.

See: Project recipes (see `reference/recipes.md`), New project (see `reference/new-project.md`)

## Recommended (Mods)

The Mods window's short, fixed list of mods that ship with CodeWorks, grouped by what you are building. Each is pinned to one exact version and a hash of its files, and shows its licence and the date it was read, and some are method packs or role packs; and installing one goes through the same download, checks and decision as any mod: the list recommends and never skips a step.

See: Mods window (see `reference/mods.md`)

## Recovery password

The password that opens your backups. CodeWorks makes it at random, shows it once, and asks you to type its last four characters back before any backup runs. Without it nobody can open the copies, CodeWorks included.

See: Backups (see `reference/backups.md`)

## Remote Control

A Claude Code feature that also lets you read and drive a session from the Claude app on your phone or from claude.ai. Tick it in New session, or make it the default in Settings.

See: New session (see `reference/new-session.md`), Settings (see `reference/settings.md`), Permission prompts, Mode, Effort and Bypass (see `reference/permissions.md`)

## Repeating job

A message you write once that CodeWorks sends again on a schedule (for example weekdays at 6am), each time into a new helper session in the project. It stops at a token limit, is skipped rather than stacked, and only you can add one, from your own browser, after seeing exactly what it will send and when.

See: Repeating jobs (see `reference/repeats.md`), Up next window (see `reference/upnext.md`), Helper sessions (see `reference/helper-sessions.md`)

## Replay (a flow)

Running a saved flow again in a fresh page of CodeWorks' own browser. It says pass or fail; a failure goes to the Error inbox with the failing step and a picture. Not the same as the Replay window, which plays back a session.

See: Flows (see `reference/flows.md`)

## Replay window

A window that steps through a session moment by moment (your messages, Claude's replies and steps, an edit's removed and added lines, and the files just before a message while a copy is kept), masked and at no usage cost.

See: Replay window (see `reference/replay.md`)

## Repository

A folder whose history git keeps (a repo, with a .git folder inside). For a project that isn't one, the Changes window says "Not a git repository".

See: Changes window (see `reference/changes.md`), Files window (see `reference/files.md`)

## Requirement

One thing the finished project has to do, written as a sentence a person could check ("New users can make an account with an email and a password"). Requirements are numbered R1, R2 and so on in the Plan window's Requirements tab and can be linked to the features that build them. Only Claude marks one met, not met or unclear, and only when you ask it to check the work.

See: Plan (see `reference/plan.md`)

## Restore

What the Maximize button becomes while a window is maximized (two overlapping squares): it puts the window back at its own place and size. Double-clicking the title bar, or dragging the window away, does the same.

See: Windows in a worksheet (see `reference/windows.md`)

## Restore drill

Backups' check that a copy really comes back: it puts the newest copy into a throwaway folder, counts its files, checks CodeWorks' records in it, runs restic's own check on part of the stored data, then removes the throwaway folder. It never touches a live project. The card shows when it last passed.

See: Backups (see `reference/backups.md`)

## Restore point

A copy of one project's files that CodeWorks keeps for about 48 hours, taken each time you send a prompt, each time a checklist step is ticked, or when you press Take a point now (only for projects you switch it on for). The starter is the one kept until it is replaced or removed. It never touches the project's git branches or commits. The Changes window's Restore points tab lists them and puts files back.


See: Changes window (see `reference/changes.md`)

## Resume

Home's Resume button: it carries on an ended session's conversation in a new CodeWorks session. It keeps the model, mode, effort and Remote Control the session last ran with (and Coordinator, if it was a Coordinator session, or when CodeWorks has no record of what it was and Settings › Start sessions as Coordinator sessions is on) when CodeWorks still knows them, and uses your Settings defaults for the rest. With two Claude accounts it is a split button: the button resumes on the account the conversation last ran on, and its arrow offers Resume on Main and Resume on claude2.

See: The Home page (see `reference/home.md`), Start here (see `reference/start.md`)

## Review debt

The number of finished jobs nobody has looked at yet (not landed, not sent back, not parked), shown in the top bar and on Home, with the age of the oldest. It only counts: it never makes a sound, pushes to the phone or stops new work.

See: Finished work window (see `reference/finished.md`), The top bar (see `reference/top-bar.md`), The Home page (see `reference/home.md`)

## Rewind (Changes window)

The Changes window's tab that lists a session's messages, the copies of the project's files CodeWorks kept for them, and the project's commits on one list, and puts the files back to just before a message you pick. It moves files only; Claude Code's own `/rewind` goes back in the conversation. Its **Start a new session from here** starts a new session in a new own copy with a brief of the conversation up to that message (and, if you want, that moment's files), leaving this session alone.

See: Rewind: put the files back to before a message (see `reference/rewind.md`), Changes window (see `reference/changes.md`)

## Risk-tiered approvals

A Safety feature: before a session runs a shell command in a dangerous class (deleting files in bulk or throwing away changes, force-pushing, changing a database, deploying or publishing, skipping checks, or one it couldn't read in full), CodeWorks holds it, takes a restore point of the project, and waits for you to type a word on a card in the Conversation window. On to begin with. It reads the command's text, so it is a net against slips, not a wall.

See: Risk-tiered approvals (see `reference/risk-approvals.md`)

## Ribbon

The row of commands beside the menu tabs in the menu bar; it changes with the page you are on.

See: Start here (see `reference/start.md`), The top bar (see `reference/top-bar.md`)

## Roadmap board

A board of the features a project is going to have, in columns that show how far each one has got: Idea, Planned, Building, Done. The Plan window is one; each feature is a card you can drag from column to column.

See: Plan (see `reference/plan.md`)

## Role pack

A mod on the Recommended tab that brings the workflows of one job, such as finance, legal, data or product work. When it is on, each session connects to the services it names, with your own accounts, and some connector addresses in it are empty and need filling in. What it writes is a draft for a qualified person to check, never advice, and it can be wrong. See also method pack.

See: Mods window (see `reference/mods.md`)

## Rotate-by day

The day a key should be replaced by a new one (rotated) on the Key ring. The console helper gives one only when it can say why; otherwise it is "not set" until you set it. Nothing is rotated for you: the day only marks the key once it has gone by.

See: Key ring (see `reference/key-ring.md`)

## Rule budget

A list in the Rules & memory window of what the instruction files Claude loads cost on every request (an estimate, characters divided by four), what falls past the memory index's cut-off, repeated lines and lines naming files that aren't there. It changes nothing.

See: Rule budget (see `reference/rule-budget.md`), Rules & memory window (see `reference/rules.md`)

## Rules & memory window

A window for reading and changing what Claude is told about a project: its CLAUDE.md on the left, and Claude's memory of the project on the right.

See: Rules & memory window (see `reference/rules.md`), New project (see `reference/new-project.md`)

## Said more than once

A block in the Rules & memory window that notices a correction you typed more than once to a project's sessions and offers to write it down as a rule. It only suggests; you press Save.

See: Said more than once (see `reference/remember-this.md`), Rules & memory window (see `reference/rules.md`)

## Save conflict

What the Files window shows when the file you are saving changed on disk after you opened it: Cancel, Reload from disk (discard mine) or Overwrite. Saving never quietly writes over someone else's change.

See: Files window (see `reference/files.md`)

## School sign-in path

An Education feature for signing in to Claude with an account a school gives you: Help on doing it with a Team or Enterprise seat, and an Anthropic Console account as a second choice on Settings › Sign in to Claude. It never changes who may reach the server.

See: School sign-in path (see `reference/school-signin.md`), Sign in to Claude (see `reference/claude-signin.md`)

## Scratch folder

A temporary folder Claude works in, which gets cleared. CodeWorks keeps its own copy of each file Claude sends you, because the original usually sits there.

See: Conversation window (see `reference/conversation.md`)

## Screen

Screen 2 or Screen 3: an extra screen, another CodeWorks window for another monitor. A window's Move to menu lists them beside Main, the main CodeWorks window.

See: Extra screens (see `reference/screens.md`), Windows in a worksheet (see `reference/windows.md`)

## Screen flow

A kind of diagram in the Flowchart window where each box is a screen of an app and each arrow is what the user does to get to the next one: tap Sign in, go to the home page. It is a flowchart whose first comment line says `%% Screen flow`.

See: Flowchart window (see `reference/flowchart.md`)

## Scrollback

The text that has scrolled up out of a terminal's view; the Terminal window keeps the last 10,000 lines of it. Ctrl+Shift+F searches it, and Export scrollback saves it as a file.

See: Terminal window (see `reference/terminal.md`), Keyboard shortcuts (see `reference/shortcuts.md`)

## Sealed frame

The box in the Artifacts window that shows a saved artifact page. The page's own scripts run, but it is kept apart from everything else: it can't see or change CodeWorks or your sign-in, can't keep anything in the browser, and its ordinary ways of sending things out are blocked. It may only load the usual script and font libraries artifact pages use (cdnjs, jsDelivr, unpkg, Tailwind, jQuery and Google Fonts).

See: Artifacts window (see `reference/artifacts.md`)

## Secrets file

A file named `.secrets.env` in a project, with lines like `LOGIN_PASSWORD=the-value`. A mobile flow never holds a password: it names one (`{"type": {"secret": "LOGIN_PASSWORD"}}`) and CodeWorks reads the value from this file only while the flow runs. Keep the file out of git and out of anything you share; CodeWorks never shows its values in a result.

See: Mobile flows window (see `reference/mobileflows.md`)

## Secret scan

A check on Claude's `git commit` and `git push`, while the Secret scan is on in Settings › Features (Safety). CodeWorks reads what would go out and refuses the command if it holds what looks like a real key, password or key file, telling Claude the rule, file, line and fingerprint but never the value. Only you can allow a false alarm, by typing its fingerprint in the Secret scan button's list in the Error inbox.

See: Secret scan (see `reference/secret-scan.md`), Error inbox window (see `reference/errors.md`)

## Security check

A button in the Error inbox, while the Security lane is on in Settings › Features (Safety). It lines a request up in the session's Up next: Claude runs its built-in /security-review on the project's git changes and records what it finds as rows under the Security filter. It uses your Claude allowance only when you press it, and a quiet result never means the project is secure.

See: Security lane (see `reference/security-lane.md`), Error inbox window (see `reference/errors.md`)

## Security lane

Findings about the code Claude writes, kept in the Error inbox under a Security filter. Two checks feed it: a free pattern check on each edit (a short list of risky code shapes, no model involved) and the Security check button. It is a Safety feature in Settings › Features. A Weekly pass button can also run the check once a week as a repeating job, off until you turn it on.

See: Security lane (see `reference/security-lane.md`), Error inbox window (see `reference/errors.md`)

## Security scan

A button on each project's row on Home, while the Security scan is on in Settings › Features (Safety). It starts a session that runs Anthropic's Claude Security plugin on the branch's changes (the cheaper default) or the whole repository, reads the report the plugin writes, files the findings under Security in the Error inbox, and lines up patch drafts for the ones you tick. It spends your Claude allowance, and no findings never means the code is safe.

See: Security scan (see `reference/security-scan.md`), Security lane (see `reference/security-lane.md`)

## Second look

A fresh helper session that has not seen how your work was done. One press in the Changes window starts it; it reads a pinned copy of your changes and your project's Requirements and reports ranked findings, and it can only report: it cannot edit, commit or merge. It counts toward your own Claude usage. "Found nothing" does not mean it is safe.

See: Second look (see `reference/second-look.md`), Changes window (see `reference/changes.md`)

## Selector

A short path that finds one element on a web page. Pick sends Claude one for each part you picked, with a piece of the part's HTML and a picture of it.

See: Browser window (see `reference/browser.md`)

## Sequence diagram

A diagram of who sends what to whom, from top to bottom in time: a user asks a website, the website asks a database, the answer comes back. In the Flowchart window it opens as text with the picture beside it, because dragging boxes doesn't fit a timeline.

See: Flowchart window (see `reference/flowchart.md`)

## Send to (code block)

The button beside a code block's Copy button in the Conversation window. Pick another running session and the block goes into that session's message box, not sent, and CodeWorks switches to its tab, so you read it and press Send yourself. A session waiting on your answer is left alone.

See: Send a code block to another session (see `reference/send-to.md`), Conversation window (see `reference/conversation.md`)

## Send to Claude

A button in many windows (Browser, Style guide, Design board, Future ideas) that puts what you are looking at into the session's message box, or Claude's input line, for you to send. Most of them never send by themselves: you press Send.


See: Browser window (see `reference/browser.md`), Style guide window (see `reference/style.md`), Future ideas (see `reference/ideas.md`)

## SendUserFile

Claude Code's tool for sending you a file, such as a sketch or a screenshot. The Conversation window shows pictures right in the message, and other files as a box with Open and Save.

See: Conversation window (see `reference/conversation.md`)

## Server health history

A reading of CPU, memory, swap, disks and services that CodeWorks takes once a minute and keeps for 30 days, with top-bar alerts for a filling disk, a stopped service and an out-of-memory kill. It only tells; it is not a check from outside the server.

See: Server health history and alerts (see `reference/server-health.md`), Activity page (see `reference/activity-page.md`)

## Service

A program the system keeps running in the background, such as apache2, mariadb or codeworks. The Activity page shows whether each one is running, and the Control page can restart a few of them.


See: Activity page (see `reference/activity-page.md`), Tools & connectors (see `reference/tools.md`), The Control page (see `reference/control.md`)

## Session

One run of Claude Code working in one folder, with its own conversation. CodeWorks starts its sessions in tmux on this server, so they keep running while CodeWorks is closed; an open one is a worksheet tab on the Sessions page.

See: Start here (see `reference/start.md`), The Home page (see `reference/home.md`), Sessions and worksheet tabs (see `reference/sessions.md`), New session (see `reference/new-session.md`)

## Session blame

An Engineering feature that saves a short, masked copy of the moment each commit a session makes, so the Changes window's **Which session?** tab can say which session made a commit, or the line of a file it came from, what it was asked and how sure that is. Off to start with; copies are kept 180 days.

See: Which session made this? (Session blame) (see `reference/session-blame.md`)

## Session guard

A check Claude Code runs before every command a session runs, once you install it in Settings › Claude Code hooks. It refuses the few commands that would end every session at once, such as 'tmux kill-server' or 'pkill tmux', and tells Claude to ask you with a question card instead. It is a safety net against accidents: it reads the command's text, so it can't catch every spelling a session sets out to write on purpose. Off until you install it.


See: Session guard (see `reference/session-guard.md`), Settings (see `reference/settings.md`)

## Session id

The long id Claude Code gives each conversation. CodeWorks puts its first 8 characters in file names, such as the step checklist `.codeworks/task-dd4d1be0.md`, and after /clear the session carries on under a new id.

See: To-do & plan window (see `reference/todo.md`), Ask AI window (see `reference/askclaude.md`), Upload, drag and drop, paste (see `reference/upload.md`)

## Session mail

The notes Claude sessions send each other with Claude Code's own cross-session messaging, shown by CodeWorks as a strip in the Conversation window and a list in Status & helpers: who sent one, to which session, and its first line (masked). Each session can also be started refusing notes from other sessions; a delivered note uses usage like a message you type.

See: Session mail (see `reference/session-mail.md`), Status & helpers window (see `reference/status.md`), New session (see `reference/new-session.md`)

## Session role

A named job for a new session, kept as a plain Markdown file in a `.claude/roles` folder (yours, or a project's). Picking one in New session fills in the model, mode, effort and first message, which you can still change. A role is read by CodeWorks, not by Claude Code, and it cannot set tools, hooks or settings.

See: Session roles (see `reference/session-roles.md`), New session (see `reference/new-session.md`)

## Sessions page

The Sessions tab in the menu bar: a workbook with a worksheet tab along the bottom for each open session. The number after Sessions is how many tabs are open in this CodeWorks window.

See: Sessions and worksheet tabs (see `reference/sessions.md`), Start here (see `reference/start.md`)

## Settings page

The Settings tab: theme and text size, the terminal, what new sessions start with, notifications, project roots, snippets, the Claude Code hooks, the logo and the password. Settings are kept on this server, so every device uses the same ones, apart from the logo.


See: Settings (see `reference/settings.md`)

## Share link

A temporary link on the internet to a project's running dev server, made with Preview's **Share** button for one person, by email address: Cloudflare sends them a one-time code, and only that address gets in. It lasts 15 minutes to 4 hours and ends when you stop it. Clean servers only; a Server feature in Settings › Features, off to start with.

See: Share a preview (see `reference/share.md`)

## Single sign-on (SSO)

Signing in with the account a school or company already gave you (a school Microsoft, Google or Okta login, say) instead of a separate password. For Claude, a school with Team or Enterprise seats can turn it on at Anthropic: you type your school email on Anthropic's sign-in page and it sends you on to the school's own page. CodeWorks never sees that sign-in.

See: School sign-in path (see `reference/school-signin.md`), Sign in to Claude (see `reference/claude-signin.md`)

## Skill

A packaged set of instructions Claude loads for one kind of task, like making a PDF or reviewing code. Skills come with Claude Code, from your claude.ai account or with plugins, or are your own; the Commands menu and the Tools & connectors window list them.

See: Tools & connectors (see `reference/tools.md`), Conversation window (see `reference/conversation.md`)

## Skill lab

A course unit where the assignment is writing a skill. The student presses Check my skill (a quick check of the skill alone, or a full check with and without it), hands in the skill and the report, and the teacher runs held-back cases on it. Checking is held with every real behaviour test for now.

See: Course kit (see `reference/course-kit.md`)

## Skill score

A teacher's test of a course assignment's skills: Claude Code runs the teacher's canned prompts with the skills and again without them, and the card shows both scores. A version of the course can be frozen (pinned to one commit) only with a score that did not drop, or by the teacher's own say-so.

See: Course kit (see `reference/course-kit.md`)

## Skills pack

Six typed-only slash commands that fit CodeWorks' windows (`/cw:ready-for-review`, `/cw:park`, `/cw:verify-in-preview`, `/cw:explain-this-change`, `/cw:plan-from-requirements` and `/cw:fault-first-tests`), added to new project sessions while its switch is on.

See: CodeWorks skills pack (see `reference/skills-pack.md`)

## Slash command

A command for Claude Code that starts with /, such as /clear or /cw-note. Typing / at the start of the message box, or opening the Commands menu, lists the ones this session can use.

See: Conversation window (see `reference/conversation.md`), Timeline & notes window (see `reference/timeline.md`), Keyboard shortcuts (see `reference/shortcuts.md`)

## Sleep and wake

Letting an idle session close to free its memory and come back, with the same conversation, when you answer it. You turn it on, it checks that nothing is running in the session first, and a wake re-reads the whole conversation once, which uses some usage.

See: Sleep and wake (see `reference/sleep.md`), Helper sessions (see `reference/helper-sessions.md`)

## Snippet

Text you use often, saved under a name. The Conversation window's Snippets menu adds one to your message; snippets are kept on this server, so every device shares them.

See: Conversation window (see `reference/conversation.md`), Settings (see `reference/settings.md`)

## Sonnet

The fast and strong Claude model, between Opus and Haiku.

See: New session (see `reference/new-session.md`), Settings (see `reference/settings.md`)

## Spec

A plain description of what to build: who uses it, its screens, its data, its rules, and how you will know it is done. Interview me writes one in `docs/specs/` as you answer.

See: Interview window (see `reference/interview.md`)

## Spec Kit

GitHub's open-source spec tool: each feature lives in `specs/NNN-name/` with a `spec.md` and a `tasks.md`, and the project's principles in `.specify/memory/constitution.md`. Right-sized specs can write a finished spec out in that layout, or read a Spec Kit folder as the start of an interview.

See: Right-sized specs (see `reference/right-sized-specs.md`)

## Spec size

How deep an interview goes: Quick (two to four questions, a short spec for a small job), Standard (the usual interview, about 8 to 15 questions) or Full (about 15 to 25 deeper questions, with project principles and checkable requirements). It is the Size choice in the Interview me box.

See: Right-sized specs (see `reference/right-sized-specs.md`), Interview window (see `reference/interview.md`)

## SSH

A secure way to log in to a computer's command line over the network. Sessions started in an SSH terminal show on Home as "· elsewhere", and the Preview never shows SSH's port, 22.

See: Preview window (see `reference/preview.md`), Browser window (see `reference/browser.md`), Terminal window (see `reference/terminal.md`), The Home page (see `reference/home.md`)

## Staged

Marked in git to go into the next commit. When a file has both, the Changes window shows its staged and unstaged edits separately.

See: Changes window (see `reference/changes.md`)

## Start link

A web address ending `#start?project=...&mode=...&q=...` that opens New session with the project, mode and first message filled in. It never starts a session: the person reads a banner and presses Start. Only Ask me first, Plan only and Accept file edits can come from a link.

See: Start links (see `reference/start-links.md`), New session (see `reference/new-session.md`)

## Starter

The files an assignment began with, kept as a pinned restore point: never removed after 48 hours like the others; it goes only when you mark the starter again or remove it, or 14 days after its project folder is gone. **Reset to starter** in the Changes window's Restore points tab puts the project back to it, after copying your version of each file it overwrites or deletes into `.codeworks/reset/<date and time>/`. Part of the Education features.

See: Reset to starter (see `reference/reset-starter.md`), Changes window (see `reference/changes.md`)

## Startup default

The layout template used for any project that has no layout of its own yet, in place of the standard layout.

See: Layouts and templates (see `reference/layouts.md`), Start here (see `reference/start.md`)

## State diagram

A diagram of the states something can be in and what moves it from one to the next: an order goes from new to paid to shipped. One of the five kinds in the Flowchart window.

See: Flowchart window (see `reference/flowchart.md`)

## Status & helpers window

A window with the session at a glance: its state, what it is doing, its model and mode, how full its context is, and the helpers it has running. It only shows.

See: Status & helpers window (see `reference/status.md`)

## Status line

One line that says what a session is doing, with real times, the same everywhere it shows: its worksheet tab's tooltip, Home's **Needs you** and **Running now**, the top bar's **… needs you** button (point at it) and the **Doing** row of Status & helpers. For example "Waiting for your answer 2 h 10 min: Which layout?" (since the question came), "Running: npm test · 6 min" (how long the step running now has run), "Working 12 min" (between steps), "Finished 2:10 PM" or "Ended 1:00 PM". When the session has a step checklist (or Claude's own to-do list), its step follows: "Step 3 of 7 · about 25 min left (by Claude's estimates)", the same work left as the To-do & plan window's meter.

See: Status & helpers window (see `reference/status.md`), Sessions and worksheet tabs (see `reference/sessions.md`), The Home page (see `reference/home.md`), The top bar (see `reference/top-bar.md`), To-do & plan window (see `reference/todo.md`)

## Status dot

The coloured dot that shows a session's state, on its worksheet tab and elsewhere: green working, amber needs you, grey idle, blue finished, red error.

See: Sessions and worksheet tabs (see `reference/sessions.md`), The Home page (see `reference/home.md`), Extra screens (see `reference/screens.md`)

## Status page

Anthropic's public page that says whether Claude Code and the Claude API are having a problem (status.claude.com). After a turn fails with an API error, CodeWorks reads it once and adds a line saying what it reports (an incident's own title and when it began, or that it reports nothing), so you can tell an outage from a limit on your account. It sends no project data. A status page can lag a few minutes behind a real problem.

See: Is it me or the service? (see `reference/claude-status.md`)

## stdout and stderr

A command's two kinds of output: stdout is what it prints, stderr its error messages. The Activity window shows both under each command.

See: Activity window (see `reference/activity.md`), Activity page (see `reference/activity-page.md`)

## Step checklist

The list of steps Claude writes before a task of more than one step, each with When, How, Who and ETA lines, ticking each step as it is done. It is a Markdown file, `.codeworks/task-<first 8 characters of the session id>.md` (a folder session keeps its own), and the To-do & plan window and the Current task meter show it.

See: To-do & plan window (see `reference/todo.md`), Conversation window (see `reference/conversation.md`), Handoff to a fresh session (see `reference/handoff.md`), Ask AI window (see `reference/askclaude.md`)

## Style guide window

A window that sets how a project's screens should look: colours for light and dark mode, fonts, text sizes, spacing and corners. Save writes `docs/STYLE.md`, which Claude follows, and Check lists the places in the project that don't.

See: Style guide window (see `reference/style.md`), Design board window (see `reference/design.md`)

## Subagent

A separate Claude that a session's Claude starts to do one piece of work, such as searching the code, while it carries on; CodeWorks also calls it a helper or an agent. Each has a type (Explore, Plan, general-purpose and so on), and the Status & helpers window lists the ones running.

See: Status & helpers window (see `reference/status.md`), Activity window (see `reference/activity.md`), Activity page (see `reference/activity-page.md`), Ask AI window (see `reference/askclaude.md`), To-do & plan window (see `reference/todo.md`), Tools & connectors (see `reference/tools.md`), Conversation window (see `reference/conversation.md`), Permission prompts, Mode, Effort and Bypass (see `reference/permissions.md`)

## sudo

Running a command as the system's administrator (root). New session won't start Claude in a folder it would need sudo to write in, such as one owned by root.

See: New session (see `reference/new-session.md`)

## Swap

Disk space the system uses as overflow when its memory (RAM) is full. The Activity page shows how much is in use, when the machine has some.

See: Activity page (see `reference/activity-page.md`)

## System prompt

The instructions a session starts with, before your first message. CodeWorks adds its own lines there, such as where the step checklist goes, and the Context meter's breakdown counts them under Instructions.

See: Conversation window (see `reference/conversation.md`)

## Tab (in a window)

One of the windows in a window group. Its header shows the tab's name with a colour chip and its own ✕; the tab in front is underlined and bold. Not the same as a worksheet tab, which is a whole session along the bottom.

See: Window groups and the first-run tour (see `reference/window-groups.md`), Windows in a worksheet (see `reference/windows.md`)

## Tailwind

A way of styling web pages with class names such as bg-blue-500. The Style guide window's Scan and Check don't see colours written that way.

See: Style guide window (see `reference/style.md`)

## Take everything with me

Backups' button that makes one archive of your projects, their conversations and what CodeWorks kept about them, with a README, to keep when the server goes away. It is not encrypted.

See: Backups (see `reference/backups.md`)

## Temp space

/tmp, the folder every program and Claude session keeps temporary files in. It is shared and has a size limit for your user; when it is full, every session's commands fail with "Disk quota exceeded". The Conversation window's Temp gauge shows how full it is and what the session holds, its Temp cleanup button asks Claude to clear out its own temp files and make its tests clean up after themselves, and the top bar warns from 80% full. Clicking the gauge or the top bar's Temp pill opens the Temp space list: every session across all projects, biggest first, each with a Clean up button.

See: Temp space gauge, list and Temp cleanup (see `reference/temp-space.md`), Conversation window (see `reference/conversation.md`)

## Terminal window

Claude Code's own screen for a session, live: what you type goes straight to Claude Code. Closing it never stops Claude, which keeps running in tmux.

See: Terminal window (see `reference/terminal.md`), Conversation window (see `reference/conversation.md`)

## Telemetry

The numbers and event records Claude Code can send about itself, in a standard form called OpenTelemetry (counts of tokens by kind and model, edits accepted or rejected, skills started). CodeWorks' Usage ledger (see `reference/usage-ledger.md`) asks the sessions it starts to send them only to CodeWorks itself, on the same server, and keeps daily totals. What you typed and what Claude answered are never part of what it asks for.

See: Usage ledger (see `reference/usage-ledger.md`)

## Test phone

A spare Android phone that stays plugged into this server by USB for testing. Once marked in the Phone window it never lights the red Debugging ON badge, and only it (or a marked emulator) gets Uninstall and Clear app data.

See: Android tools (see `reference/android.md`), Phone window (see `reference/phone.md`)

## Test session

A session CodeWorks' own automatic tests started, in a throwaway test project. About a hundred of them run each time a CodeWorks feature ships. They never ask for you: the needs-you button, notifications, the context alert, Home's Needs you, At a glance and Running now, the Home menu bar's session buttons and the phone page all leave them out. Home's Sessions list shows them only with Show test sessions ticked.

See: Home (see `reference/home.md`), The top bar (see `reference/top-bar.md`), Sending files from the phone (see `reference/phone-page.md`)

## Tested version

The one Claude Code version this CodeWorks was last confirmed to work with, and the day that was. CodeWorks reads Claude Code's hooks, logs and screens, so a Claude Code newer than the tested version isn't broken but isn't tested yet: a button in the top bar says so. A clean install follows Anthropic's stable channel.

See: New versions (see `reference/claude-compat.md`), The test bench

## Third-party notices

The copyright lines and licence texts of the open-source parts CodeWorks is built with (Monaco, Excalidraw and its fonts, Fluent UI, xterm.js, Fastify and the rest), which their licences ask to go with the software. Made from the packages CodeWorks really ships, and checked before every update.

See: Third-party notices (see `reference/notices.md`)

## Timeline & notes window

A window with a session's milestones, newest first (prompts, errors, permission requests, helpers starting, compactions), and the one-line notes you pin to it.

See: Timeline & notes window (see `reference/timeline.md`)

## TLS

The encryption behind https addresses.


See: Tools & connectors (see `reference/tools.md`)

## tmux

A program on this server that keeps terminal sessions running when no one is looking at them. Every CodeWorks session runs in one, named like cw-myproject-1, so closing CodeWorks or the browser never stops Claude. CodeWorks' tmux server refuses the command 'tmux kill-server', which would end every session at once; an alias a session adds could still get round that, and the session guard refuses those (see Session guard (see `reference/session-guard.md`)).

See: Terminal window (see `reference/terminal.md`), Start here (see `reference/start.md`), New session (see `reference/new-session.md`), Session guard (see `reference/session-guard.md`)

## To-do & plan window

A window with Claude's step checklist for the current task (click a step for When, How, Who and ETA), the progress of the project's PLAN.md, and the tokens the project has used.

See: To-do & plan window (see `reference/todo.md`)

## Toolchain file

A small file in a project (mise.toml) that says which language versions the project uses, so every server gets the same ones. New project can write one from a ready-made choice, and Settings can check a project's against what a server has installed.

See: Toolchain file (see `reference/toolchain.md`), New project (see `reference/new-project.md`)

## TODO(human)

A comment Claude leaves at the Pair level where you should write the code. Each one becomes a Your turn task in Waiting On You.

See: Learning dial (see `reference/learning-dial.md`), Waiting On You window (see `reference/waitingonyou.md`)

## Token

The unit Claude reads and writes text in, a little less than a word each; context windows and usage limits are counted in tokens. A token can also mean a secret key, such as the one CodeWorks' hooks use to report.

See: To-do & plan window (see `reference/todo.md`), Status & helpers window (see `reference/status.md`), Settings (see `reference/settings.md`)

## Tokens

The units Claude's work is counted in (see Token), as CodeWorks counts them: the project's total in the top bar, and Tokens used in the To-do & plan window. The counts split into Claude's output, new input and cache re-reads, and the usage credits alert counts the new tokens used since a plan limit ran out.

See: The top bar (see `reference/top-bar.md`), To-do & plan window (see `reference/todo.md`)

## Tool

Something Claude Code does when Claude asks for it: run a command (Bash), read, edit or write a file, search, start a helper or load a skill; connectors add more. The Activity window shows every tool call.

See: Activity window (see `reference/activity.md`), Tools & connectors (see `reference/tools.md`)

## Tools & connectors window

A window showing what a session can use (connectors, skills, agents, plugins) and how much it used each. It only looks and never changes anything.


See: Tools & connectors (see `reference/tools.md`)

## Top bar

Another name for the menu bar, the bar across the top of CodeWorks. Extra screens have a slimmer bar of their own.

See: The top bar (see `reference/top-bar.md`), Extra screens (see `reference/screens.md`)

## Transcript

Claude Code's saved record of a session, every message and tool step, in a file under `~/.claude/projects`. CodeWorks reads it for the Conversation window, Home's sessions list and the Tools & connectors counts.

See: Conversation window (see `reference/conversation.md`), The Home page (see `reference/home.md`), Tools & connectors (see `reference/tools.md`)

## Triage Run

A walk through everything waiting on you, the longest wait first, one card at a time with its real answer buttons: press T or use the top bar button. Permission cards have a heavy frame and their buttons unlock after three seconds; no key answers anything.

See: Triage Run (see `reference/triage-run.md`), The Home page (see `reference/home.md`)

## Trust question

The question Claude Code asks, "Do you trust this folder?", before it starts in a folder it hasn't been told to trust. It shows as a card in the Conversation window; CodeWorks never answers it for you, and No, exit ends the session.

See: New session (see `reference/new-session.md`), Permission prompts, Mode, Effort and Bypass (see `reference/permissions.md`)

## Turn

One round of Claude's work: from your message until Claude finishes and waits for the next one. Step checklist reminders and Ask AI questions reach Claude between the steps of a turn.

See: Activity window (see `reference/activity.md`), Ask AI window (see `reference/askclaude.md`)

## Typed approval

An approval you give by typing a short word (the one the card shows, such as `force-push`; one word per kind of risk when there are several), not by pressing a button. Used by Risk-tiered approvals: only your own browser can send it, never a Claude session, and it counts only for the exact command the card showed.

See: Risk-tiered approvals (see `reference/risk-approvals.md`)

## Untracked

A new file git doesn't know yet. The Changes window marks it with a ?.

See: Changes window (see `reference/changes.md`)

## Upload

Handing Claude a file from your computer: the Upload button, dragging files onto the worksheet, or pasting. The file is saved in the session's uploads folder and its path goes into your message.

See: Upload, drag and drop, paste (see `reference/upload.md`), Sending files from the phone (see `reference/phone-page.md`)

## Uploads folder

Where the files you send a session are saved: the project's `.codeworks/uploads/`, or a folder session's own uploads folder. Phone screenshots and Browser window screenshots land there too.


See: Upload, drag and drop, paste (see `reference/upload.md`), Sending files from the phone (see `reference/phone-page.md`), Browser window (see `reference/browser.md`)

## Upstream

The branch on a server that a local branch follows. The Changes window's ↑ and ↓ count the commits this branch is ahead of and behind it, as of the last time git talked to that server.

See: Changes window (see `reference/changes.md`), Files window (see `reference/files.md`)

## Usage ledger

Daily totals kept from Claude Code's own telemetry: new tokens by project, session and model as shares of the period's total, how much the cache supplied, skills started, and edits accepted and rejected. It is off until you turn it on, reaches only sessions started after that, keeps tokens and shares (no prices) and no prompt text, and stays on the same server.

See: Usage ledger (see `reference/usage-ledger.md`), Telemetry

## Usage credits

Extra usage you buy for your Claude plan, spent when a plan limit runs out. While Claude works on them the top bar flashes "⚠ Using usage credits" and counts the new tokens (with two Claude accounts, one pill per account such as "⚠ Main on usage credits · back in …", without a token count); only claude.ai shows your balance.

See: The top bar (see `reference/top-bar.md`), Start here (see `reference/start.md`)

## Usage limits

The two limits on how much of your Claude plan you can use: one over 5 hours, one over a week. The top bar's 5-hour limit and Weekly limit meters show how much is used and when each resets; click them for Claude Code's own usage report. Each Claude account has its own limits: with two accounts the meters show a row per account.

See: The top bar (see `reference/top-bar.md`), Claude accounts (see `reference/accounts.md`), Start here (see `reference/start.md`)

## UTC

The world's reference time. Some file names CodeWorks makes include it: pictures from the phone page and Browser window screenshots.


See: Sending files from the phone (see `reference/phone-page.md`), Browser window (see `reference/browser.md`), Upload, drag and drop, paste (see `reference/upload.md`)

## Vite

A popular dev server for web apps, usually on port 5173. The Preview window's list of ports shows one as, for example, "5173 · myproject · Vite dev server".

See: Preview window (see `reference/preview.md`)

## Waiting On You window

A window holding everything in a project that only you can do: what Claude asked you to do, each with its links, exact steps and why, plus the plan items and checklist steps marked for you. Done, Explain more, Ask…, Handle it for me and Refuse… go to Claude at its next step, without typing into the terminal, and Check the list has each item's session clear out what doesn't belong.

See: Waiting On You window (see `reference/waitingonyou.md`), Everything waiting on you (see `reference/waiting.md`)

## Watch my site

A card in the System pane where you list web addresses CodeWorks asks every few minutes whether they answer, and scheduled jobs that each get a heartbeat. It tells you in the top bar when a site stops answering or a job doesn't run. It checks from inside this server, so it is not an outside check.

See: Watch my site (see `reference/watch-my-site.md`), Activity page (see `reference/activity-page.md`)

## WCAG

The Web Content Accessibility Guidelines, the usual standard for readable web pages. Its AA level asks for a contrast of at least 4.5:1 between text and its background, and the Style guide window checks each colour pair against it.

See: Style guide window (see `reference/style.md`)

## WebSocket

A connection between a page and a server that stays open, so news arrives at once. The Activity page's CodeWorks health counts CodeWorks' open ones.

See: Activity page (see `reference/activity-page.md`)

## Where the usage went

A ranked list, per session, of what is using room: long rules and memory files, connectors and plugins never or rarely used in the session, the saved context going cold after a break, and turns the session started itself. Each row has a share, how far back it looks and a fix whose command is shown first. Figures are approximate, and CodeWorks never runs a fix by itself.

See: Where the usage went (see `reference/usage-where.md`), Tools & connectors (see `reference/tools.md`)

## Whisper

The speech-to-text program (whisper.cpp) that writes out what you dictate, on this server itself; the recording is deleted right after.

See: Dictate and Read aloud (see `reference/dictation.md`)

## Whole plan meter

The meter for the project's PLAN.md, at the top of the Conversation window and in the To-do & plan window: the items ticked of the total, and the time left. Home's Projects card shows the same share as a green bar on each project's row.

See: To-do & plan window (see `reference/todo.md`), Conversation window (see `reference/conversation.md`), The Home page (see `reference/home.md`), Interview window (see `reference/interview.md`), Future ideas (see `reference/ideas.md`)

## Whole-box recovery

After a reboot or crash that takes several sessions at once, a card on Home lists what was lost, what each was doing and what resuming would re-read, and starts the ones you pick one after another. It never resumes by itself.

See: Whole-box recovery (see `reference/recovery.md`), Sessions and worksheet tabs (see `reference/sessions.md`)

## Window

One panel of a worksheet, such as Conversation, Terminal or Files, each showing one part of the session. Its coloured header holds its name (a menu to change it, move it, or open its help), its text size and ✕, which closes only the window.

See: Windows in a worksheet (see `reference/windows.md`), Start here (see `reference/start.md`)

## Window group

One spot on a worksheet that holds several windows as tabs, with only the tab in front shown. Add window offers ready-made ones (Inbox, Watch, Plan and more), and **Join with** or a drag onto another window's header makes your own.

See: Window groups and the first-run tour (see `reference/window-groups.md`), Windows in a worksheet (see `reference/windows.md`)

## Window use

A count, kept on this server only, of which kinds of window you add or bring to the front. It keeps the kind, how it came up, how many times and when; no project, session or text, and nothing is sent anywhere. It guides defaults and never hides a window.

See: Window use (see `reference/window-use.md`)

## Wireframe

A plain sketch of a screen's layout, without colours or detail. The Design board has wireframe templates for phone, tablet and web pages.

See: Design board window (see `reference/design.md`)

## Wireless debugging

An Android setting, in Developer options, that lets a computer on the same Wi-Fi install apps on the phone, read its log and see its screen. Switch it on on your daily phone only while you need it; the Phone window's Turn off debugging & disconnect switches it off.

See: Android tools (see `reference/android.md`), Phone window (see `reference/phone.md`)

## Work health

A section of the To-do & plan window that shows, week by week, how long turns take, how long you wait, whether tests passed when a turn ended, and signs that work was redone. Trends and counts only: no targets, scores or rankings, and "not enough data" for small samples.

See: Work health trends (see `reference/work-health.md`), To-do & plan window (see `reference/todo.md`)

## Work journal

An Education feature that keeps a masked record of how the work in a project was made (your prompts, your card answers, Claude's replies and one-line steps, commits, test runs, refusals and tokens), in CodeWorks' own database, for each project you turn it on for (it is off until then). Its button is on each project's row on Home and says whether that project is recording, paused or off.

See: Work journal and hand-in packet (see `reference/work-journal.md`)

## Workbook

The Sessions page, seen as an Excel file: each open session is one worksheet, with its tab along the bottom.

See: Sessions and worksheet tabs (see `reference/sessions.md`)

## Workflow

A script Claude runs with its Workflow tool to take a team of helpers through a bigger job in a set order. The Tools & connectors window counts the workflows a session ran, and the Status & helpers window lists the ones running now.

See: Tools & connectors (see `reference/tools.md`), Workflows and goal (see `reference/workflows.md`)

## Working time

The time Claude actually works, which CodeWorks counts for steps and estimates: not the time it waits for you, the time between turns, or nights.

See: To-do & plan window (see `reference/todo.md`)

## Working tree

The project's files as they are on disk now, as opposed to what git has recorded. "working tree vs index" in the Changes window compares the two.

See: Changes window (see `reference/changes.md`)

## Worksheet

The page of windows that belongs to one open session on the Sessions page, like one sheet of an Excel workbook. Its tab sits along the bottom, and its windows all show that session.

See: Sessions and worksheet tabs (see `reference/sessions.md`), Windows in a worksheet (see `reference/windows.md`), Layouts and templates (see `reference/layouts.md`), Start here (see `reference/start.md`), Conversation window (see `reference/conversation.md`)

## Worksheet tab

The tab along the bottom of the Sessions page for one open session: a status dot, its name ("project › folder" for a session started in a folder inside its project) and a small context bar. The tab of the session you are in has orange text on bright blue, a tab flashes when its session needs you, a double-click renames the session, and a small × closes the tab only (the session keeps running).

See: Sessions and worksheet tabs (see `reference/sessions.md`), Start here (see `reference/start.md`)

## Worktree

A second checked-out copy of a git repository, in its own folder and on its own branch, sharing the same history (`git worktree`). An own copy is one.

See: Own-copy sessions (see `reference/own-copies.md`)

## .codeworks folder

The folder CodeWorks keeps in each project for its own files: step checklists, handoffs, uploads, notes, the Ask AI lists, the Future ideas list (and its earlier versions, in ideas-history) and the Design board history. The first time CodeWorks saves something there (a note, an upload, the ideas list, a board's history, the Ask AI list), it makes the folder open only to your own account, if it isn't already; until then it stays as it was made. A .codeworks folder that is a link or belongs to another account is left as it is.


See: Handoff to a fresh session (see `reference/handoff.md`), Upload, drag and drop, paste (see `reference/upload.md`), Notepad window (see `reference/notepad.md`), To-do & plan window (see `reference/todo.md`), Future ideas (see `reference/ideas.md`), Design board window (see `reference/design.md`)

## .gitignore

A file listing what git should leave out, such as node_modules. Files it names don't show in the Changes window, and the Style guide's Scan and Check skip them.

See: Changes window (see `reference/changes.md`), Style guide window (see `reference/style.md`)

## /clear

Claude Code's command to start the conversation afresh in the same session. In CodeWorks the tab keeps its windows, its name and your half-typed message, but Claude carries on under a new session id, so the timeline starts over and an Activity window already open keeps showing the old one.

See: Sessions and worksheet tabs (see `reference/sessions.md`), Activity window (see `reference/activity.md`), Timeline & notes window (see `reference/timeline.md`), Rules & memory window (see `reference/rules.md`)

## /cw-board

A command the bridge mod adds: `/cw-board login screen` opens that Design board, making it first if it doesn't exist yet.

See: Design board window (see `reference/design.md`)

## /cw-note

A command the bridge mod adds: `/cw-note deployed to test` pins that note to the session's timeline.

See: Timeline & notes window (see `reference/timeline.md`)

## /loop

A Claude Code command that runs a prompt again and again on a schedule. CodeWorks won't restart a session with Bypass while one runs.

See: Permission prompts, Mode, Effort and Bypass (see `reference/permissions.md`)

## /powerup

Claude Code's built-in interactive lessons. Type `/powerup` in a session's Terminal window to start them. They are Anthropic's; CodeWorks only tells you they are there.

See: Learn Claude Code (see `reference/start.md`), Terminal window (see `reference/terminal.md`)

## /usage

Claude Code's own usage report: each plan limit and when it resets. Click the top bar's usage meters to see it (with two Claude accounts, one column per account).

See: The top bar (see `reference/top-bar.md`)
