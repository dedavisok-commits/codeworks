---
id: mods
title: Mods window
kind: window
covers:
  - web/src/win/parts/Mods.tsx
  - web/src/win/parts/mods.ts
  - web/src/win/control/Plugins.tsx
  - server/src/services/mods/
  - server/src/routes/mods.ts
  - web/src/win/views/mods.tsx
  - server/src/lib/projectLangs.ts
  - server/src/lib/evalRunner.ts
  - server/src/lib/evalHold.ts
  - web/src/win/parts/ModEval.tsx
slots: mods.tab
keywords: test its behaviour, behaviour test, eval, with and without the mod, language help, language server, lsp, type errors, recommended, starter shelf, shelf, starter mods, cost, tokens, always-on cost, calls, what it costs and calls, cost not available, mods, mod, claude code mods, add-on, add on, extension, plugin, find more, my mods, this project, install, check, opus check, frozen version, freeze, commit, turn on, turn off, emergency off, restart session, side pane, flightdeck, check for updates, use the new version, keep this version, community list, anthropic directory, stars, installs, reach, remove, read the check, dont add
screenshots: v2-mods-step-find.png, v2-mods-step-checking.png, v2-mods-step-ready.png, v2-mods-step-project.png, v2-mods-mine.png, v2-mods-check.png
stamp: 8485e5711daf
---
# Mods window
Find Claude Code **mods**, add one, read the plain-words check of it, and turn it on for one project. A mod is an add-on whose code runs inside Claude Code with your full access, so nothing here is turned on by itself: CodeWorks saves one exact version, an Opus check reads every file of it, and only you decide. A mod never updates by itself. (New on 2026-10-30.)

## How to open it

- In the **Sessions** tab, with a session's [worksheet](help:glossary#worksheet) open, click **Add window** in the menu bar and choose **Mods**. The new window floats in the middle of the worksheet with a plum-coloured header.
- Or turn a window you already have into it: click the name at the left end of that window's header (the name with ▾) and choose **Mods**.

It works on the project the worksheet's session was started in, so every session of that project shows the same mods. A session started in a folder that isn't a project has nothing to show: the window says "This folder isn't a project".

## Walkthrough

1. Open the **Find more** tab. It lists the community's mods and Anthropic's own, thousands in all. Type in **Search** (it waits a moment after you stop typing), narrow the list with **Reach**, **Check** and **Source**, or tick **Installed only** or **Side panes only**. Click a column's name (Name, Stars, Installs, Updated, Reach, Check) to sort by it; click it again to reverse the order. If one list couldn't be read, a note above the table says so and which list you are looking at. **Refresh the list** reads both lists again. **Load more** shows the next page.
   - **Reach** is how much a mod can do, as its listing grades it: **Draws only**, **Reads**, **Writes or runs**, **Network**, or **Not graded**. **Check** is the listing's own check of the mod, which is not the check CodeWorks makes in step 3.

   ![1: the Search box, a column name you can click to sort by (Stars, with its arrow, and Reach); 2: Install, on the mod's line](shot:v2-mods-step-find.png)
2. Find a mod and push and release **Install** on its line. Install does not turn anything on. A card appears at the top of the window.
3. The card shows how far along it is, in plain words: **Waiting for another check to finish**, then **Downloading the frozen copy (one exact version)**, **Claude Code's own check of the files**, and **Opus is reading every file (this can take several minutes)**. **Cancel** stops it and nothing is kept. Before downloading, a version that only the community list names is checked against GitHub: it must be part of its own repository's history (a copy of someone else's code under the same name is refused).

   ![3: the card while Opus reads the mod: the step it is at, in plain words, and Cancel](shot:v2-mods-step-checking.png)

   When it is done the card shows the **check**:
   - a short summary of what the mod does;
   - four lines, **Files**, **Programs**, **Network** and **Environment** (the settings a program is started with), each saying either "Doesn't use it" or "Uses it: what, and why";
   - where its data goes, whether it reaches for secrets (passwords, keys, logins) or the off-limits places, and how it changes what Claude does (red when it does);
   - **What it costs and calls**: one line on what the mod adds to every session, in [tokens](help:glossary#token) (the small pieces of text Claude is billed and limited by), for example "About 146 tokens added to every session", or "Nothing added to the conversation: it only runs in the background". A zero is not "free": the next lines, the mod's [calls](help:glossary#mod-calls) in plain words ("Can read and write files anywhere you can", "Can use your Claude plan for its own questions"), say what it can still do. The cost is Claude Code's own estimate from `claude plugin details`, kept beside the version of Claude Code that gave it; it counts names and descriptions only, not the tools of an MCP server, and it is never a bill. CodeWorks asks only after the check has allowed the mod, in a sandbox with no network and the mod's files read-only; a mod that can't be turned on is never asked about its cost. If Claude Code's answer can't be read, the line says "Cost not available" and shows no number. A call CodeWorks has no plain words for is shown by its raw name, in orange;
   - its concerns, and, highlighted, any place where CodeWorks' own scan of the files disagreed with the check;
   - when the mod draws a side pane, the width it needs.

   A yellow box lists reasons for care. A red box says why a mod can't be turned on at all; then the only button is **Don't add**. CodeWorks' own scan decides some of this whatever the check says: a mod is never turned on when its code names a secret (a login, a key file, Claude's own settings or the CodeWorks key) or an off-limits place, when it fetches or installs code while it runs (then the checked copy would not be what runs), when it hands a shell to another computer, when a command it gives Claude Code to run (a hook, a server, a status line) isn't one of the plain shapes the check can follow (node, python or bash running one of the mod's own files with plain words after it; no package managers such as npm or npx, no shell tricks), or when it holds files that aren't what they claim to be (a picture with something hidden in it; PDFs are never allowed). A mention only in its README makes it "use with care" instead, and the box lists the lines.

   ![3: the yellow box that lists the reasons for care, under the end of the check (the card scrolls; the check starts above); 4: Turn on for this project and Don't add](shot:v2-mods-step-ready.png)
4. Push and release **Turn on for this project** to turn it on here, or **Don't add** to throw the saved copy away. Nothing else happens yet: a Claude Code that is already running does not have the mod.
5. Restart the sessions that should have it. Open **This project**: each session that doesn't have the mod loaded yet is listed under **Not loaded yet in**, with a **Restart session** button. It restarts that session with the same conversation, so the mod loads. A session you start from now on loads it by itself.
6. **This project** then shows, for each mod, which sessions have it loaded, and a history of what was turned on and off.

   ![6: Loaded in, the sessions that have the mod; Turn off and Emergency off under it; History, what happened and when](shot:v2-mods-step-project.png)

## Recommended

A short list that comes with CodeWorks, grouped by what you are building (**Any code**, **Building features**, **Web pages**) and two kinds of pack, for a first-time user who doesn't know what to pick among thousands. Each line has the mod's name, why it is there, the first seven letters of the exact version it is pinned to, and **Install**. A line that is already in My mods says so, and one being checked says its card is at the top.

- **Method packs** change how Claude works rather than adding a tool (today: one that has Claude hand you small pieces of code to write, and one that has it add short insights about its choices). They do it with instructions a small script adds every time a session starts, resumes or is cleared, so they affect every session where they are on, and their card says so. Nothing here claims they make Claude better, only different.
- **Role packs** bring the workflows of one job (finance, legal, data, product work). When one is on, each session connects to the services it names, with your own accounts; some connector addresses in them are empty (checked in all four) and need filling in; and the card says what they write is a draft for a qualified person to check, and that it can be wrong.
- Every card shows its licence (only MIT, Apache-2.0 and BSD are allowed on the list) and the date it was read. When the folder holds its licence file, CodeWorks also checks that the file opens as the licence the card says, and refuses the install if it doesn't. The list leaves out anything the file scan refuses: the Superpowers method pack is left off because its release notes name a secret path, which can never be turned on, and Anthropic's document skills (docx, pdf, pptx, xlsx) are not open source and are never listed.
- **Install** here is the same as in Find more: it downloads that one exact version (and only that one: it must also hash to the value the list was checked against, or it is refused), Claude Code and Opus check every file, and nothing is turned on until you push **Turn on for this project**. The list recommends; it never skips a check, and **Find more** still shows every mod.
- The list was chosen on the date at the top of the tab, after CodeWorks' file scan and Claude Code's own check of each; the full Opus check runs when you install. It is fixed text inside CodeWorks, not fetched from anywhere, and it changes only when CodeWorks is updated. Mods that the file scan refuses outright (a program the check can't follow, a name Claude Code reserves) are left off.
- **Check for updates** on a mod from this list says "This is the version the Recommended list pins; a newer one may be in Find more": the list never offers a newer one by itself. A plugin already in My mods is shown as installed in both tabs, so it can't be added twice.

## My mods

Every mod you have added, wherever it is on: its name, **Approved** or **Waiting for your decision**, the saved version (the repository and the first seven letters of the commit, a link to exactly that version on GitHub), the summary, and the project folders it is on for.

- A mod that brings a language server (Claude Code starts it the first time a matching file is edited) also shows a line with how much memory is free right now; how much the language server needs is not measured yet. See [Memory headroom check](help:memory-headroom).
- Under the summary a short **Cost:** line repeats the cost in a few words (for a mod added before this line existed it is missing; remove the mod and add it again to see it). A mod's cost is asked once, when it is added, and never changes by itself.
- **Read the check** opens the whole check: the verdict, what it costs and calls, what the scan of the files found (by kind, with the file and line), Claude Code's own validation, and the words the check wrote.
- **Check for updates** looks for a newer version. If there is none it says "This is the newest version". If there is, a card appears at the top; see below.
- **Turn on for this project** shows on an approved mod that isn't on here.
- **Remove** shows only on a mod that is on for no project. It deletes the saved copy and its check, after you confirm.

## This project

- **Loaded in** names the running sessions that have the mod; **Not loaded yet in** the ones that don't, each with **Restart session**. If a mod's saved files no longer match what was checked, it is not loaded, and the line says "Not loaded: ..." in red.
- **Turn off** takes the mod off the project's list. Sessions already running keep it until they restart, so the window then shows a box, "<name> is not on here, but running sessions still have it loaded", with **Restart session** for each one and **Emergency off**. The box stays until those sessions restart, even if you close the window; it also shows for a session still running an older version after an update.
- **Emergency off** does both at once, after you confirm: it turns the mod off and restarts every session of this project that loaded it, right now. The conversations are kept. It restarts them even while Claude is working or something is running in the background, since a bad mod could keep a session busy on purpose, and it stops any program still running from the mod's files (but never one started by another project's session that still has the mod on). It never uses Claude Code's safe mode, which would also drop your rules and hooks.
- **Approved mods not on here** lists mods you added for another project, each with **Turn on**.
- **History** lists what happened, newest first.

## Language help

At the bottom of **This project**, **Language help for this project** lists the programming languages CodeWorks finds in the project (from file names and a few marker files such as `composer.json`; it reads no file's content, follows no link, enters no dot folder such as `.ssh`, skips folders like `node_modules`, `vendor`, `storage` and `uploads`, stays on the project's own disk and stops after 4000 names). The answer is kept for about a minute; **Check again** looks again. For each language it says whether a file named like the language's [language server](help:glossary#language-server) exists on CodeWorks' PATH (the list of folders programs are looked for in): that is only a file with that name, not checked or run. For TypeScript and JavaScript, and Python, it shows the exact command that installs a pinned version of it into a folder of CodeWorks' own, never system-wide, with a **Copy** button. If a lock file in that folder records the pinned version and hash it says so; the installed files themselves are not checked.

- **It only reports.** Nothing here installs or runs a program: copy the command and run it yourself. A pinned version that needs a newer Node.js than this server has says so, and shows no command.
- **CodeWorks' tools folder is not on a session's PATH yet**, so Claude Code will not use a copy installed there until that part is built.
- **Not built yet:** CodeWorks installing the program itself (it needs network, which the sandbox for commands never gives), putting the tools folder on a session's PATH, and a block showing whether a language server is running and how much memory it uses (the memory is shown as **not measured**: no language server was run to measure it).
- Claude Code also needs a mod that names the program (look for the name shown, such as `typescript-lsp`, in **Find more**). That mod goes through the same download, check and decision as any mod, and is not on the Recommended list: CodeWorks' check cannot follow a program started by name from the PATH, so it refuses those mods outright, and it was not loosened for this.
- **Left out, with the reason:** PHP (Intelephense is proprietary, and Phpactor comes from composer with no hash to pin), Go (gopls) and Rust (rust-analyzer) (each comes from the language's own installer, with no hash to pin). C and C++ use clangd from the server's system packages.

## Test its behaviour

**Run is held for now.** Pressing Run answers "Behaviour tests are held: a tested mod could read this account's Claude login. Waiting on a decision." A tested mod's own code would run with this account's Claude login readable and the network open, including this server's own programs and the local network, so nothing runs for now. **Show what it will use** and the last saved result still work. The rest of this section says how a test works once Run is back.

In **Read the check**, a mod you have already approved (and that may be turned on) has **Test its behaviour**. You write a few things a person might ask and one check for each: the reply contains (or doesn't contain) a word or pattern, or Claude uses (or never uses) a tool (for a skill, the tool is `Skill`). Claude Code then runs each case with the mod loaded and again without it, and the result shows each case's score with the mod and the **difference**. A case that passes just as well without the mod shows the mod did nothing for it.

- **It spends your Claude plan, so you decide each time.** **Show what it will use** gives the count first, in runs and never in dollars: cases × runs × 2 (with and without the mod), and no other model calls. **Run** carries exactly that count, and nothing runs by itself, on a timer, or from a session. **Stop** ends the run and everything it started, and the window says stopped only once they have ended; so do Emergency off of that mod and CodeWorks shutting down. One test runs at a time, and no mod check starts while it runs.
- Only checks that cost nothing to judge are offered. The ones where a second model judges the reply are left out, because each adds model calls the count would not show.
- The test runs on a copy of the mod's files in a scratch folder. The saved copy never changes, the mod's own tests (an `evals` folder in it) are not run, no result or transcript is published, the cases let Claude use skills and nothing else (file, search, shell, web and helper tools are switched off, and so is every MCP tool: none of your own MCP servers and none of your claude.ai connectors can be reached), and Claude Code is always told to read only CodeWorks' own `cw-evals` folder of cases, never a suite the mod names. The copy is checked against the fingerprint taken when the mod was added before anything runs. A case may not name a secret or an off-limits place.
- **The whole test runs in a sandbox**, because the mod's own hooks run as programs during it: it needs the network for Claude's answers, and it sees nothing of this server but its system programs, Claude Code's program, the test's scratch folder and your Claude login, which it can read but not change. No home folder, no projects, no CodeWorks data. With no sandbox program (bubblewrap) on this server, no test runs. If your login needs renewing while a test runs, the test can't renew it and fails: use a session once and test again. If anything the test started is still running after it ended, the result is not used. The result is a guide, not proof: the mod's own hooks run during the test and could change the result file Claude Code writes.
- The test is started, stopped and read only from your own browser, never by a session or another program on this server.
- **It cannot test a project's rules** (a `CLAUDE.md`): a test run loads no `CLAUDE.md` and no project settings, only the mod.
- A few cases is a sample, not proof. If Claude Code's answer has a layout CodeWorks doesn't know, the card says the test did not finish rather than showing a number. The last result is kept with the mod and goes when the mod is removed.
- Because a test runs the mod's hooks and tools the way a session would, it is the same decision as turning the mod on, so it is offered only after you have approved it.

## Check for updates

A mod stays at the version you checked, however much its author changes it. When you push and release **Check for updates** in My mods and a newer version exists, CodeWorks downloads it and Opus checks the new version, with what changed shown to it first: the card at the top lists the files added, removed and changed, with the same plain check. **Use the new version** switches every project where the mod is on to the new version (it never turns it on anywhere new); **Keep this version** leaves things as they are. A running session switches over when it restarts. While a newer version's card waits for you, Check for updates says so instead of starting another check.

## Side panes

Some mods draw a pane inside the **Terminal** window, beside Claude Code's own screen (flightdeck is one). The check says so, and says how wide the terminal must be. Where the Terminal window is narrower, the pane doesn't have room: make the window wider.


## What each part does

**The job card** (above the tabs; one for each install or update of this project that is working or waiting for you)

- While it works: a small spinner, the mod's name, the step in plain words, and **Cancel**. Under it: "Nothing is turned on while this runs. When it is done you decide."
- When it is done: "<name>: the check is done" (for an update: "<name>: what changed, checked", with the files added, removed and changed). Next to it a badge, **Looks fine**, **Use with care** or **The check says don't turn it on**, and how many files Opus read. Then the check itself, as in step 3, and the buttons of step 4. For an update the buttons are **Use the new version** and **Keep this version**.
- If the check didn't finish, or you cancelled it, the card says why (in red when it failed) and has one button, **Dismiss**. Nothing is kept.

**Find more**

- **Search**, **Reach**, **Check**, **Source** (All, Community or Anthropic), **Installed only**, **Side panes only** and **Refresh the list** narrow and reload the list. The count under them ("10,391 mods") is how many match.
- Each line: the mod's name (with **Archived** if its owner has retired it, and **Side pane** if it draws one in the Terminal window), what it says it does, its author, its **Stars** and **Installs**, when it was **Updated**, its **Reach** and **Check** badges, and where it is listed (**Community**, **Anthropic**, or both).
- The last cell of a line is **Install**, or a note in its place: "In My mods" (you added it already), "Being checked", "Waiting for your decision", or the reason it can't be added.
- **Load more**, under the list, shows the next page.

**My mods**

![1: Read the check; 2: Check for updates](shot:v2-mods-mine.png)

One box for each mod you added, as described under My mods above. The picture shows flightdeck: **Approved**, the exact version it was saved at, what it does, and "On for:" the project folders it is on in. A mod's own side pane, if it draws one, is mentioned in the box with how many columns the Terminal window needs.

**This project**

- A box for each mod that is on here: its name and exact version, its summary, **Loaded in** and **Not loaded yet in** (with **Restart session**), then **Turn off** and **Emergency off**. If no session is running it says so; the mod loads when one starts.
- After you push and release **Turn off**, the mod leaves the list of mods on here; while running sessions still have it loaded, a box "<name> is not on here, but running sessions still have it loaded" offers **Restart session** for each and **Emergency off**.
- **Emergency off** asks first. Its question box has **Cancel** and **Emergency off**.
- **Approved mods not on here**, then **History**, newest first: "Added to My mods", "Turned on for this project", "Turned off", "Emergency off", "Switched to a newer version", "Not added" (you pushed Don't add or Keep this version), "Session restarted", or "Not loaded" (with why: its files changed since the check, or they are missing), each with the mod's name and how long ago.

**The Read the check box**

![1: the check, as the card showed it; 2: where a scan of the files disagreed with the check, in yellow (the picture shows the top of the box; Close is at its bottom)](shot:v2-mods-check.png)

It opens over the window and holds, from the top: the check (as on the card), **What a scan of the files found**, **Claude Code's own validation**, and **What the check wrote, word for word**. The scan is a plain search of the files that does not depend on Opus: it lists, by kind (files, programs, network, environment, secret places, off-limits names, hidden or hard-to-read code, code fetched when it runs), each file and line number where it found something. Validation says "Claude Code would load it." or "Claude Code wouldn't load it.", with any errors, warnings and notes. **Close** closes it.

## What it never touches

- Your Claude Code setup for every session, and the plugins on the [Control page](help:control). Nothing here installs, enables or disables anything there.
- Other projects. A mod is on only where you turned it on.
- Sessions started outside CodeWorks. They load no mods.

## Plugins card or Mods window

The Control page's **Plugins** card manages plugins installed for every session you start. This window is for one project at a time, and only for mods that were saved at one exact version and checked first. The card has a note that points here.

## Tips and limits

- At most two checks run at once; the rest wait their turn.
- A check can take several minutes. You can leave the window; the card is waiting when you come back.
- A mod that is too big to check is refused with that reason, and nothing is saved.
- **What the check is and isn't.** Opus reading every file of the exact version is the main check. CodeWorks' own scan of the files is a hard backstop: it refuses the clear cases whatever Opus says (secrets, off-limits places, code fetched while the mod runs, a shell handed to another computer, commands whose files can't be told, files that aren't what they claim to be). Neither is a guarantee: a mod written on purpose to hide what it does can get past both. Every card and Read the check box says this under the verdict. Read the summary and the red and yellow boxes before you turn anything on, and keep mods to the projects that need them.

## Related

- [Control page](help:control)
- [Terminal window](help:terminal)
- [Windows and docking](help:windows)
- [Sessions and worksheet tabs](help:sessions)
- [Security scan](help:security-scan) (the Claude Security plugin, once it is on for a project)
