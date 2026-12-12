---
id: control
title: The Control page
kind: feature
covers:
  - web/src/win/pages/ControlPage.tsx
  - web/src/win/control/
  - web/src/win/Shell.tsx
  - server/src/routes/controlClaude.ts
  - server/src/routes/controlOpenclaw.ts
  - server/src/routes/controlBox.ts
  - server/src/services/control/
keywords: control, control page, control tab, claude code, plugins, add plugin, install plugin, uninstall plugin, update plugin, turn a plugin off, marketplace, connectors, mcp server, add connector, skills, agents, edit a skill, model, effort, claude code defaults, settings.json, hooks, pairings, patch, json5, dry run, server, disks, memory, load, services, restart apache, reload apache, firewall, certificates, cron, scheduled jobs, preview, apply, refresh all, openclaw, gateway, openclaw config, openclaw logs
screenshots: v2-control-step-column.png, v2-control-step-plugins.png, v2-control-step-preview.png, v2-control-step-marketplace.png, v2-control-step-connector.png, v2-control-step-defaults.png, v2-control-step-skill.png, v2-control-step-refresh-all.png
slots: connectors.start
stamp: 668e177bcd87
---
# The Control page

The Control page shows what Claude Code has (plugins, connectors, skills, agents and its default settings), read live from this server, and, while **Settings › Features › OpenClaw** is on (it starts off), an OpenClaw column beside it. You can change a few of them from here, and every change works the same safe way: CodeWorks first shows you exactly what it would run and what that does, and nothing happens until you press the apply button.


## How to open it

- Click **Control** in the menu bar at the top. Its only command beside the menu is **Refresh all** ("Reload every card on this page").
- It is a page of the main CodeWorks window; extra screens don't have it.

## Walkthrough

1. **Look before you change.** Click **Control**. The Claude Code column's coloured header sums it up, for example "claude-opus-5-5 · xhigh · 7 plugins · 1 connector · 35 skills · 15 agents". The column is a stack of cards and scrolls on its own.


   ![1: what the column holds, in its coloured header; 10: the column's round arrows refresh everything in it, and each card's own round arrows refresh that card](shot:v2-control-step-column.png)

2. **Turn a plugin on or off.** In **Plugins**, click the switch beside it. A box opens with what this does and the exact command, and nothing has changed yet. Press **Turn on** (or **Turn off**) to run it, or **Cancel**. The box then says **Done** with what the command printed; press **Close**. The whole Claude Code column reloads, since a plugin brings its own skills, agents and connectors.

   ![2: a plugin's switch; 3: Add plugin (example plugins)](shot:v2-control-step-plugins.png)

   ![2: the preview box a switch opens: What this does, the exact command, and the button that runs it (Cancel closes it; nothing has changed yet; an example plugin)](shot:v2-control-step-preview.png)

3. **Add a plugin.** Click **Add plugin**, search the marketplaces you have added, and click **Install…** beside one. The same preview box shows the command; **Install** runs it. When the plugin's marketplace says the install runs a command of its own on this server, the box then shows "This needs your OK first" with that command, and **Run it** runs it (only do that when you trust where it comes from).

   ![3: the search box of Add plugin, and Install… beside a plugin (it shows the preview box first)](shot:v2-control-step-marketplace.png)

4. **Add a connector** (an [MCP server](help:glossary#mcp-server)). Click **Add connector**, give it a **Name**, pick **Where it applies** and its **Kind**, fill in the command or the address, and click **Preview…**. Secret values you type are shown as •••• in the preview. **Add** adds it; new Claude Code sessions use it. With two Claude accounts, a connector for "user" (all projects) or "local" (one project, only for you) is added to both **Main** and **claude2**, since each account keeps its own list; the preview says "Applies to both Claude accounts (Main and claude2), so they stay the same." and the result shows one line per account ("Main: …", "claude2: …").

   ![4: Add a connector, filled in for an example: Name, Where it applies, Kind, the command, and Preview…](shot:v2-control-step-connector.png)

5. **Change Claude Code's defaults.** In **Settings & hooks**, pick a **Model** (or type a model id) and an **Effort**, then **Preview change…**. The box shows the change to ~/.claude/settings.json as a before-and-after; **Apply** writes it and keeps a dated copy of the old file beside it.

   ![5: Model, Effort, and Preview change… in the Settings & hooks card](shot:v2-control-step-defaults.png)

6. **Edit one of your own skills or agents.** In **Skills** or **Agents**, a card with a pencil is yours: click it, change the text and press **Save**. The version before is kept as a .bak file next to it.

   ![6: a skill with a pencil is yours to edit: click it to open it in the editor (example data)](shot:v2-control-step-skill.png)




10. **Get fresh numbers.** Click a card's round arrows to refresh that card, the column's to refresh the whole column, or **Refresh all** for everything.


    ![1: Control in the menu bar; 10: Refresh all, beside it (the rest of the bar is hidden here)](shot:v2-control-step-refresh-all.png)


## What each part does

### Every change: the preview box

Every change on this page opens the same box before anything happens:

- "Asking this server what this would do… nothing changes yet." while it prepares the preview.
- **What this does**: in plain words, what will change and what it interrupts. It is amber, and the apply button red, for removing, uninstalling and restarting.
- **Exact command** (with **Copy**), the **Change** as removed and added lines, or the **Dry run output**, depending on the change.
- "Nothing has changed yet. … runs exactly what is shown above, once. This preview expires 10 minutes after it was made."
- **Cancel** and the apply button (**Turn on**, **Install**, **Add**, **Remove**, **Apply**, **Take snapshot**, **Restart** and so on).
- Afterwards: **Done** ("The change was applied.") or **Not applied** with the reason, any warning lines it printed, and its **Output**. **Preview again** gets a fresh preview after an error; **Close** closes the box.

A preview can be applied once, within 10 minutes, and only exactly as shown: the apply button never runs anything else.

### Claude Code (left column)

- **Plugins** ("*n* of *m* on", **Add plugin**): each installed [plugin](help:glossary#plugin) with its on/off switch, version, marketplace and description, and coloured chips for what it brings (skills, commands, agents, hooks, MCP: *name*, LSP: *name*). Its ⋯ menu has **Update…**, **Uninstall…** (with a box to tick, "Also delete its saved data (otherwise reinstalling restores it)") and **Copy folder path**. A filter box appears when there are more than 8. The marketplaces you have added are listed at the bottom. A note under the list says plugins installed there are for every session, and that mods for one project, checked first, are in a session's worksheet › Add window › Mods ([Mods window](help:mods)), with a link to its Help.
- **Add a plugin** box: a search box for the marketplaces you have added, each plugin with **Install…** or an **Installed** badge, and **Close**.
- **Connectors** (**Add connector**; with [Connector recipes](help:connector-recipes) on, the form starts with a **Start from a recipe** list): each local connector with its name, where it applies (a **user**, **local** or **project** badge), its kind (**stdio**, **http** or **sse**), its command or address, and the names of its secret settings with a lock (never their values). The bin removes one, through the preview box; for a user or local connector on a box with two Claude accounts it removes it from both (claude2 saying "already so" when it never had it). With two accounts, a line above the list says whether the two accounts' user connectors match: "Tool servers: the same on both Claude accounts", or "Only on Main: …" / "Only on claude2: …" with a **Copy *name* to claude2** or **Copy *name* to Main** button for each one that is missing on the other (it shows the command and asks first; the connector's keys are copied as they are and stored in plain text in the other account's own settings file, and hidden everywhere on the page). Project connectors (in a project's .mcp.json) are shared by both accounts already and are not part of this. "claude.ai connectors (Gmail, Calendar, Drive…) are managed on claude.ai, not here", with a link that opens them on claude.ai.
- **Add a connector (MCP server)** box: **Name**; **Where it applies** ("user: every project on this server", "local: one project, only for you", "project: one project, shared in its .mcp.json", the last two with a **Project** list); **Kind** ("stdio: runs a program on this server", "http: a remote server at a URL", "sse: a remote server (older streaming kind)"); then **Command (as you would type it in a terminal)** with **Environment variables**, or **URL** with **Headers**. Values are typed into hidden boxes. **Cancel** and **Preview…**.
- **Skills** and **Agents**: every [skill](help:glossary#skill) and [agent](help:glossary#agent) Claude Code can use, with a filter box, in groups: yours (in ~/.claude), the projects', from plugins, from claude.ai (skills only) and built into Claude Code (closed at first; click a group's name to open or close it). A card with a pencil opens in the editor; any other card shows its details: where it comes from and its file, marked "read-only here". The six skills of the [CodeWorks skills pack](help:skills-pack) are listed among the plugin ones as `cw:...` while that feature is on, and are read-only.
- **The editor**: the file's path, its text, **Save** and **Cancel** (or **Close**). If the file changed on disk after you opened it, nothing is saved yet: "Changed on disk", with **Load the disk version (drop mine)** and **Save mine over it**. Closing with unsaved text asks first.
- **Settings & hooks**: **Model** and **Effort** with **Preview change…** and **Reset**; under them, read only, what is in ~/.claude/settings.json: the permission mode, the status line, the rules allowed without asking and always refused, the [hooks](help:glossary#hooks) by event, and the environment variables (names only, values hidden).

### OpenClaw (a column of its own, while its switch is on)

[OpenClaw](help:glossary#openclaw) is an open-source agent gateway you can install on this server (the installer's openclaw option). Its column shows only while **Settings › Features › OpenClaw** (under Add-ons) is on; turned off, the column and its routes are gone and nothing runs OpenClaw's command line. CodeWorks runs that command line as the user it was installed for (from `~/.npm-global`) and asks the gateway on this server's port 18789 whether it is live.

- **Status** (live, down or not installed): whether the gateway answers, how long it has been up, its version, the start and end of its TLS certificate's fingerprint, and OpenClaw's services with their state.
- **Pending pairings**: devices and nodes waiting to pair with OpenClaw. It only shows them: approve or reject them in OpenClaw itself.
- **Config**: OpenClaw's settings as a tree to open and close, with a search box, buttons to open or close everything, and how many secret values are hidden. Keys, tokens and passwords are replaced by •••• on this server before they reach the page.
- **Change config**: write only the keys to change, as JSON5 (the settings format OpenClaw reads; it allows comments), then **Preview (dry run)**: OpenClaw checks the change itself, and the card shows "Dry run passed" with the difference it makes, or "Dry run failed". **Apply…** unlocks only after a dry run that passes and asks you once more; **Clear** empties the box. Changing the text after a preview says "The patch changed after this preview. Preview again to apply it."
- **Logs**: the gateway's latest lines (100, 200, 500 or 1000), errors in red and warnings in amber, with a filter box. **Live** reads them again every 10 seconds; the list follows the newest line unless you scroll up. Secrets are masked before they reach the page.


**Each card**: its round arrows refresh it, and their tooltip says when it was last read ("Updated … ago. Refresh now") or why the last refresh failed ("Couldn't refresh: …", with a red error sign in place of the arrows). **Each column**: its round arrows in the coloured header ("Refresh everything in" the column's name) refresh all its cards. A card that can't be read says why, with **Retry**.


## Tips and limits

- **What can't be done from here, on purpose:** restarting CodeWorks itself and changing claude.ai connectors.



- **Claude Code changes reach new sessions.** A plugin, connector or default you change here is used by Claude Code sessions started afterwards; running sessions keep what they started with (a plugin you turned on reaches one after /reload-plugins in it, or a restart). Sessions started from CodeWorks use the model and effort picked in New session, not these defaults.



- **Secrets never reach the page:** connector settings and environment variables show names, with values as ••••. The same hiding covers the Error inbox (and the message it sends to a session) and Pick's element details, and it recognises more kinds of secret: passwords typed as plain arguments (`sshpass -p`, `curl -u user:pw`, `redis-cli -a`, `zip -P`, `MYSQL_PWD=`), names like `pw`, `key`, `sig`, `webhook` and `dsn`, the whole value of an Authorization or Cookie header, secrets inside web addresses (Slack, Discord and Telegram links, ping links), long dotted tokens and private key text. It would rather hide too much than too little.



- Each Claude account keeps its own list of user and local connectors; the Connectors card keeps the two in step when you add or remove one here, but a connector added from a terminal on one account stays there until you use **Copy**. Connectors on claude.ai belong to each account on claude.ai.
- The [Tools & connectors window](help:tools) shows what one session has and used (connector settings of the account that session runs on); it only looks. This page is where they are changed.
- What you copy here goes into the [Clipboard history](help:clipboard) too.

## Related

- [Tools & connectors](help:tools)
- [The top bar](help:top-bar)
- [Activity page](help:activity-page)
- [Settings](help:settings)
- [Clipboard history](help:clipboard)
