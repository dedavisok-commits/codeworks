---
id: settings
title: Settings
kind: feature
covers:
  - web/src/panels/Settings/
  - web/src/win/pages/Wrapped.tsx
  - web/src/win/Shell.tsx
  - web/src/win/theme.ts
  - web/src/theme/theme.css
  - web/src/win/parts/Logo.tsx
  - server/src/services/settings.ts
  - server/src/routes/projects.ts
  - server/src/services/hookInstaller.ts
  - server/src/routes/hooksAdmin.ts
  - server/src/routes/hooks.ts
  - server/src/routes/auth.ts
keywords: ctrl+v in the terminal, paste or send to the program, claude accounts card, rename account, sign in button, default account, settings, preferences, options, theme, dark mode, light mode, text size, bigger, smaller, automatic, font, terminal font, links, new window, new tab, features, feature switch, turn off, turn on, education, hostname, localhost, copy on select, default model, default mode, default effort, bypass, remote control, notifications, permission, project roots, lan, ssh, one-way, authorized_keys, snippets, hooks, hook key, wrong key, refused calls, can't hear claude, logo, password, change password, install as app, full screen, session guard
screenshots: v2-fix-settings.png, v2-settings-step-bar.png, v2-settings-step-appearance.png, v2-settings-step-hooks.png, v2-settings-step-roots.png, v2-settings-step-snippets.png, v2-settings-step-password.png
stamp: 7cbf0db2278c
---
# Settings

Settings is where CodeWorks itself is set up: the theme and text size, the terminal, what new sessions start with, notifications, your Claude accounts (their names, whether each is signed in, and which one new sessions start on), which folders hold your projects, the console helper's sites, your reusable snippets, which optional features are switched on, the Claude Code hooks, the logo and your password.

## How to open it
- Click **Settings** in the menu bar at the top, or press **G** then **,** (while not typing anywhere).
- The page shows nine cards side by side, among them **Claude accounts**: rename Main and claude2, see whether each is signed in, click **Sign in** when a login has expired, and pick which account new sessions start on ([Claude accounts](help:accounts)). The Settings menu bar above it holds the app-wide buttons: install, full screen, text size and theme.

## Walkthrough
1. Pick **Light** or **Dark** in the menu bar (or with the **Theme** switch on the page).
2. Set the text size of all of CodeWorks with **Bigger** and **Smaller** in the menu bar, or click **Automatic** to let CodeWorks choose for the screen.

   ![1: Light and Dark; 2: Bigger, Smaller and Automatic](shot:v2-settings-step-bar.png)
3. Under **New sessions start with**, pick the model, the permission mode and the effort that New session should offer first.
4. Make sure **Browser notifications** is ticked (it is to start with), then click **Request permission** and allow it in the browser, so CodeWorks can show desktop notifications.

   ![1: the Theme switch; 3: New sessions start with (model, mode, effort); 4: Browser notifications and Request permission](shot:v2-settings-step-appearance.png)
5. Check that **Claude Code hooks** says **Installed**. If it doesn't, click **Install**.
6. If you want the session guard, click **Install guard** under **Session guard** in the same card (it is off until you do).

   ![5: the hooks' Status and Install (Reinstall once installed); 6: Install guard under Session guard](shot:v2-settings-step-hooks.png)
7. If projects live in a folder CodeWorks doesn't scan yet, type that folder in the box under **Project roots**, click **Add**, then click **Save roots** (nothing changes until you do).

   ![7: the box for a new project root, Add, and Save roots (nothing changes until Save roots)](shot:v2-settings-step-roots.png)
8. To run sessions on another computer on your network, first turn on **Other boxes** under **Features** in this window (it starts off). Its card then shows here: click **Add box**, fill in the form, click **Add to list**, then **Save boxes**. Every field and check is explained in [Other boxes](help:other-boxes).

9. To let the console helper set things up on developer console websites for you, add or remove sites under **Sites** in **Console helper** ([Dev Console window](help:devconsole)).


10. Add the prompts you type often under **Snippets**.

   ![9: the name, the text and Add for a new snippet (the snippets you already have are hidden in this picture)](shot:v2-settings-step-snippets.png)
11. When you need to, change the password under **Change password**.

   ![10: Current password, New password and Change password](shot:v2-settings-step-password.png)

## What each part does
![The Settings page's Appearance and terminal card](shot:v2-fix-settings.png)

**The Settings menu bar**
- **All settings**: shows this page.
- **Install as app**: installs CodeWorks as an app in its own window, like Excel. Shown only while CodeWorks isn't running as the installed app. When Chrome can't offer the install right there, a box explains the way: "In Chrome: click the install icon at the right end of the address bar, or menu ⋮ → Cast, save and share → Install page as app. (Trust the CodeWorks certificate first.)" See [The installed app](help:installed-app).
- **Full screen** / **Exit full screen**.
- **Bigger (…%)** and **Smaller**: the text size of everything in CodeWorks (menus, pages and windows), 10% at a time, from 80% to 200%. The number on **Bigger** is the size now, for example **Bigger (120%)**. Each window's own − and + work on top of it.
- **Automatic**: CodeWorks picks the size from the screen's width: 120% on a screen 4000 pixels wide or more, 115% from 3000, 112% from 2400, else 100%.
- **Light** and **Dark**: the theme.

**Appearance and terminal** ("Changes apply immediately, including in pop-out windows.")
- **Theme**: **Dark** or **Light**, the same as the menu bar's buttons.
- **Terminal font family**: the font Terminal windows use. Saved when you press Enter or click elsewhere.
- **Terminal font size**: 8 to 32 pixels (14 to start with). A Terminal window's − and + scale it further.
- **Open links in**: **New window** or **New tab**: how a link opens when you click it in a Terminal window, on a Design board, or with Preview's **Open in new window ↗**.
- **Hostname for localhost links**: when Claude prints an address like http://localhost:5173 in the Terminal and you click it, CodeWorks opens it through its Preview port on this host name (see [Terminal window](help:terminal)). Left empty, it uses the address you opened CodeWorks with (shown greyed in the box).
- **Copy on select**: "Selecting text in the terminal copies it." On to start with.
- **Ctrl+V in the Terminal**: **Paste** (to start with) or **Send to the program**. **Paste**: Ctrl+V in a Terminal window pastes your PC's clipboard, as in Windows Terminal. **Send to the program**: Ctrl+V goes to Claude Code (or whatever runs in the session) as a key, for a program that uses it. **Ctrl+Shift+V** pastes either way. Like the other settings here, it is the same on every device.
- **New sessions start with**: three lists. The model: **Opus (latest)**, **Sonnet** or **Haiku**. The [permission mode](help:glossary#permission-mode), meaning how much Claude asks before acting: **Ask me first**, **Accept edits**, **Auto**, **Plan only** or **Bypass**. The [effort](help:glossary#effort), meaning how hard Claude thinks: **Low effort**, **Medium effort**, **High effort**, **Extra high effort** or **Max effort**. New session starts with all three, and you can still change each one there. New project starts with the model and the mode (you can change both there) and always uses this effort. Interview me starts with this model (you can pick another there) and always uses this effort. A resumed session keeps the model, mode and effort it last ran with when CodeWorks still knows them (else it gets these). New session opened from a [handoff](help:handoff) (Home › **From handoff**, or **Start the new session** in the Conversation window) fills in the model, mode, effort and Remote Control of the session that wrote the handoff, when CodeWorks knows that session, and says so ("Filled in from …"); you can still change each one. To start with: Opus, Auto, High effort.
- **Allow Bypass mode in new and resumed sessions**: "Adds Bypass to each session's mode menu (Claude Code's --allow-dangerously-skip-permissions). Sessions still start in the mode you pick." On to start with.
- **Start sessions as Coordinator sessions**: "On: Coordinator is ticked to begin with in New session, New project and Interview me, and Resume brings back a conversation CodeWorks has no record of as one: an Opus coordinator you talk to, which hands all the work to background agents. Untick the box when starting for a plain session." Off to start with. On, those three start with **Coordinator** ticked and the model set to Opus, and **Resume**, **Continue last** and a handoff bring back a conversation CodeWorks has no record of either way (one from before 22 November 2026, or one it never started) as a Coordinator session (never a helper session, a session on another box or one on the second Claude account). A session started from a handoff otherwise keeps the old session's choice, a resumed or restarted session stays what it was, and a plain session you started stays plain ([Coordinator session](help:glossary#coordinator-session)). Off, all of them start as plain sessions unless you tick the box.
- **Start sessions with Remote Control**: "Also lets you drive new sessions from the Claude app on your phone or claude.ai. You can still change it per session when starting." Off to start with. A resumed session keeps the Remote Control CodeWorks last started it with, and a session started from a handoff takes the old session's; this applies only to a session CodeWorks didn't start or no longer remembers.
- **Browser notifications**: "Desktop notification when a session needs you." It also covers a session that stops with an error, a context window that is nearly full, an error that came back, sessions that vanished at once, and a session that may be stuck ([When a session may be stuck](help:stuck)). CodeWorks' own [test sessions](help:glossary#test-session) never notify. On to start with.
- **Notification permission**: what the browser allows now (granted, denied or default; unsupported in a browser that has no notifications). **Request permission** asks the browser for it. "Blocked: allow notifications for this site in the browser's site settings." shows when it was refused.

**Claude accounts** (shown beside the Appearance card; the full walkthrough is in [Claude accounts](help:accounts))
- A row for each Claude account on this box: a **name box** (type another name, up to 24 characters, and **Save**; an empty box goes back to the starting name), **Signed in** (with the plan) or **Not signed in**, and a **Sign in** button that opens a session on that account for logging in again.
- **Check again**: asks right now whether each account is signed in (CodeWorks asks about once a minute by itself).
- **New sessions start on**: **Main**, **claude2** (or the names you gave them) or **Whichever has more room left**. It shows only when a second account exists, and a line under it says which account that means right now.

**Project roots** ("Folders CodeWorks scans for projects. Everything under them can be browsed and used as a session folder. Allowed: absolute folders under ~, /home or /srv.")
- Each root, with **Remove**. Below them, a box for a new one (it shows an example folder) and **Add**.
- **Save roots**: saves the list, and the project list updates at once. **Revert** (shown while you have unsaved changes) puts the saved list back.
- Every folder directly inside a root is a project; hidden folders and dependency folders are skipped. To start with, the roots are the ones CodeWorks was set up with (a root that doesn't exist is skipped).


- CodeWorks only takes a folder under ~ or /srv, or a folder inside a home folder (not the home folder itself, and not hidden ones like ~/.config), and never one that holds logins or keys. **Add** only puts a folder on the list; **Save roots** checks it, and when one is refused nothing is saved and the card says in red: "Project roots must be folders under ~ or /srv, or a folder inside your home directory (not the home directory itself, / or system folders)".
- With no roots at all the card says "No roots: the project list will be empty."

**Other boxes** (shown only while **Settings › Features › Other boxes** is on; it starts off. "Other computers on your network that CodeWorks can run Claude sessions on, over SSH, one way only (CodeWorks reaches into a box; nothing on a box can reach back). Nothing connects to a box until it is prepared: save it, put its key line on the box, then press Prepare box.")
- The list of the other boxes, **Add box**, each box's **Edit** and **Remove**, then **Save boxes** and **Revert**. Each field and every check is explained in [Other boxes](help:other-boxes).

**Snippets** ("Reusable prompt text. Insert them from the Prompt panel's Snippets menu.")
- Each snippet: its name and its text, which you can edit in place (saved when you click elsewhere), and **Delete**.
- New: **Name**, **Text to insert** and **Add**. Adding one under a name that exists replaces it.
- On the PC you use them from the Conversation window's **Snippets ▾** menu, which can also save what you typed as a new snippet. Three come with CodeWorks: Plan first, Run tests and Commit.

**Claude Code hooks** ("Hooks let Claude Code report tool calls and prompts to CodeWorks. The installer edits ~/.claude/settings.json (a backup is kept).")
- **Status**: **Installed**, **Partly installed** or **Not installed**, and how many of the first 17 events are registered (the newer ones have their own row below). **Installed, but CodeWorks can't hear them** (amber) means every hook is there, yet a key below is missing or doesn't match CodeWorks' own, the hooks are of the kind before session keys (**Reinstall** brings them up to date), the hooks send to another port, or calls were refused for a wrong key in the last 10 minutes.
- **Missing events**: the ones that aren't, when some are missing.
- **Claude Code**: which Claude Code is installed and which version this CodeWorks was tested with ("2.1.316 installed · this CodeWorks was tested with 2.1.316 (2026-11-01)"), with a note when the installed one is newer ([New versions](help:claude-compat)).
- **Newer events** (quiet grey, never a warning): five more events that only newer Claude Code versions know: **ConfigChange** (a settings file changed under a running session), **InstructionsLoaded** (a rules file such as CLAUDE.md went into the context), **Elicitation** (an MCP connector asks a question), **FileChanged** (CLAUDE.md or .mcp.json changed in the session's folder) and **PermissionDenied** (auto mode refused a command, and why). "5 of 5 installed (Claude Code 2.1.316)". CodeWorks asks `claude --version` and installs only the events that version understands, so an older Claude Code never meets a hook name it doesn't know; the row says "2 need a newer Claude Code: …" for the rest, and "Reinstall adds …" when this Claude Code knows events that aren't in the file yet (CodeWorks also adds them by itself when it starts, but never puts back one you took out of the file by hand: only Reinstall does; and it takes out ones your Claude Code no longer knows). An install without them is still **Installed**. Like all the hooks they only report: they never approve, block or answer anything. The two worktree events are left out for good, because a hook on them replaces Claude Code's own worktree step and a silent one would make every worktree start fail.
- **Settings changes**: shown once Claude Code has reported a settings file changing under a running session: the latest, when, and which file ("Settings changed under this session: this project's local settings (.claude/settings.local.json)"). newest first. CodeWorks' own writes of that file (Reinstall, the guard) are left out.
- **Token env var**: **Set** or **Not set**: the key the hooks use to report to CodeWorks.
- **Key in the settings**: whether the key Claude Code's settings hold for CodeWorks **Matches CodeWorks' key**, **Doesn't match CodeWorks' key** or is **Missing**. The bridge mod (the small add-on CodeWorks puts into Claude Code) sends its calls with it, and each session reads it once, when it starts.
- **Key file the hooks send**: the same check for the shared file a hook sends with its report when its session has no key of its own (Claude started outside CodeWorks; a session CodeWorks starts sends its own key, see [When CodeWorks can't hear Claude](help:hearing)). Its path is shown; what is in it never is: **Matches CodeWorks' key**, **Doesn't match CodeWorks' key**, **Missing** or **Can't be read** (or **Not used** when no hook sends one).
- **Port** (only when it is wrong): "The hooks send to 7601; this CodeWorks listens on 7600".
- **Refused calls**: how many reports and bridge calls CodeWorks turned away for a missing or wrong key since it last started ("9 for a wrong key since CodeWorks started · 7 hooks, 2 bridge, last at 2:05 PM"), or **None**. While some came in the last 10 minutes, a line under it adds: "Refused calls are counted for CodeWorks as a whole, not by session. A session that started with a wrong key keeps it: after Reinstall, restart any session whose Heard line says its bridge has gone quiet." (A refused call has no right key, so the session it names is only its own word.)
- Under them: "CodeWorks looks at the hooks and keys every minute (it only reads, never changes them). Last look: …". Opening Settings looks again at once. (The one exception: whenever CodeWorks starts and finds its own hook entries of the kind before session keys, it brings those entries up to date by itself.)
- **Settings file** and **Backup**: where Claude Code's settings file is, and the copy taken before CodeWorks first changed it.
- **Install** (**Reinstall** once installed): adds CodeWorks' hook entries and their key to that file, and writes the key file again. **Remove**: takes only those out again; the rest of the file stays as it is. After either, the title bar's **CodeWorks can't hear Claude** alert goes (or comes) straight away. **Remove** works only from your own browser (the same proof the Done gate asks for: your login and its token, through Apache with its stamp for one of your devices, or the Access pass on a clean server; a Claude session's programs are refused, and nothing changes). A session that can use sudo, run code as www-data, or edit Claude Code's settings file itself can get past it.

**Session guard** (in the same card): "Refuses commands that would end every session: tmux kill-server, ending a CodeWorks session other than the one asking, and pkill or killall aimed at tmux or Claude. Claude is told to ask you with a question card instead. Sessions that are already running may only pick it up once restarted." Off until you install it. Everything it refuses, and how, is in [Session guard](help:session-guard).
- **Status**: **Off**, **On**, **On, older copy** ("CodeWorks has a newer guard: click Update guard."), or **Entry present, guard file missing** ("The guard's entry is in Claude Code's settings but its file is gone, so nothing is checked: click Install guard to put the file back, or Remove guard to take the entry out.").
- **Guard file**: where the guard is kept (~/.codeworks/session-guard.mjs).
- **Install guard** (**Update guard** for an older copy; greyed out while it is up to date) and **Remove guard** (greyed out while there is no guard entry): add or take out its one entry in ~/.claude/settings.json. Every other hook in the file stays exactly as it is. **Remove guard**, like the hooks' Remove, works only from your own browser.

**Logo and about**: "Pick the CodeWorks logo you like best. It is used in the title bar." **Spark**, **Prism** or **Orbit** (✓ marks yours), and "CodeWorks 3.1 · Claude Code command center on this server".

**Change password** ("You will be signed out afterwards and sign in with the new password.")
- **Current password**, **New password (12+ characters)**, **Confirm new password**, then **Change password**.
- Until both new boxes are right, the card says "New password must be at least 12 characters" or "Passwords do not match". A wrong current password says "Current password is wrong", and after too many wrong tries it says "Too many failed attempts. Try again in 15 minutes."

**Console helper** ("When a session asks to set something up on a developer console website, Claude does it in CodeWorks' browser after you approve the plan once.")


- **Sites**: a name and an address each. It starts empty. Type a name and an address (it must start with http:// or https://) and click **+ Add**; **✕** takes one off the list. A session can also give the helper any other web address.


**Features** (the card that holds the switches for CodeWorks' optional pieces; the full explanation is in [Features and switches](help:features))
- Tick boxes by group (**Safety**, **Engineering**, **Education**, **Sessions and cost**, **Server**, **Add-ons**), under the words "Turning a feature off stops it at once. Turning it on reaches sessions started after this change." With no switchable feature yet it says "No features have a switch yet."

## Tips and limits

- **Accessibility** card: calm tabs, tabs that follow your computer's reduce-motion setting, and turning off one-key shortcuts, kept on this device only ([Accessibility](help:accessibility)).
- On a new CodeWorks server (the clean edition) a **Sign in to Claude** card shows near the top: who Claude Code on the server is signed in as, with **Sign in to Claude** and **Switch account** ([Sign in to Claude](help:claude-signin)). While the School sign-in path is on (Education), it also has an **Account kind** choice for an Anthropic Console account ([School sign-in path](help:school-signin)).
- Settings are kept on this server, so every device you sign in from uses the same ones, theme and text size included. Other CodeWorks windows in the same browser (the extra screens) change at once; another device picks up a change the next time it loads CodeWorks. If the PC and the tablet need different text sizes, use **Automatic**.
- The logo is the exception: each browser remembers its own choice.
- **When CodeWorks can't hear Claude.** Every minute CodeWorks reads (never changes) Claude Code's settings and the hooks' key file and compares the keys with its own. When a hook is missing, a key doesn't match or calls are refused, the top bar shows a flashing red **CodeWorks can't hear Claude: … · Fix in Settings** ([The top bar](help:top-bar)); clicking it opens this card. **Reinstall** puts the hooks and both keys right. A session that was already running when the key changed keeps the old key for its bridge calls (its step checklist line and Ask AI are refused) until you restart it. Refused calls are counted for CodeWorks as a whole, so the alert names no session; each session's **Heard** line in the [Status & helpers window](help:status) says which one to restart. More in [When CodeWorks can't hear Claude](help:hearing).
- [Hooks](help:glossary#hooks) only report to CodeWorks (each prompt, tool call and notice): they never approve or block anything, and Claude Code keeps working while CodeWorks is down. The [session guard](help:session-guard) is the one exception, and only once you install it: it refuses a few commands that would end every session, and it works whether CodeWorks is running or not. CodeWorks learns what sessions are doing mostly from these reports, so without them the Activity feed shows almost nothing and the tabs mostly can't tell you that a session needs you. The **Claude Code hooks** card is about this server only.


- Changing the password signs out every device, not only this one: each one asks for the new password.
- Removing a project root only hides its projects from CodeWorks; nothing is deleted.
- On the PC there's no Sounds setting, and CodeWorks never plays a sound. The [phone layout](help:glossary#phone-layout) is the exception: its Settings has a **Sounds** switch ("A short chime when a session needs you."), on to start with.
- The text "pop-out windows" on the first card is left from the first version; today it means your other CodeWorks windows, such as the extra screens.

## Related
- [The top bar](help:top-bar)
- [Starting a new session](help:new-session)
- [Permission prompts](help:permissions)
- [The installed app](help:installed-app)

- [Other boxes](help:other-boxes)
- [Session guard](help:session-guard)
- [Features and switches](help:features)


- [Conversation window](help:conversation)
- [Terminal window](help:terminal)
