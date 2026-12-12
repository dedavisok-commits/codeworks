---
id: tools
title: Tools & connectors
kind: window
covers:
  - web/src/win/parts/ToolsView.tsx
  - server/src/services/sessionTools.ts
  - server/src/services/commands.ts
  - server/src/services/extraPlugins.ts
  - web/src/win/views/tools.tsx
slots: tools.section
keywords: tools, connectors, MCP, MCP servers, claude.ai connectors, Gmail, Calendar, Drive, skills, agents, helpers, subagents, workflows, plugins, built-in tools, what can Claude use, what did Claude use, TLS, certificate, pin, services
screenshots: v2-tools-step-groups.png, v2-tools-step-open.png, v2-tools-step-skills.png, v2-tools-step-refresh.png
stamp: a58b24cb1421
---
# Tools & connectors
Shows what Claude in this worksheet's session can use (connectors and their tools, skills, agents and plugins) and how much it has used each, plus the built-in tools it called. The window only looks and never changes anything.


## How to open it

- In the **Sessions** tab, with a session's [worksheet](help:glossary#worksheet) open, click **Add window** in the menu bar and choose **Tools & connectors**. The new window floats in the middle of the worksheet with a dark rust-brown header. Drag it by its header onto the edge of another window to dock it there (see [Windows and docking](help:windows)).
- Or turn a window you already have into it: click the name at the left end of that window's header (the name with ▾) and choose **Tools & connectors**.

It always shows the session of the worksheet it is in. To see another session's tools, open the window in that session's worksheet.

## Walkthrough

1. Open the window in the worksheet of the session you want to know about. While it reads, it says "Reading this session's tools…".
2. Look at the connector groups at the top: **claude.ai connectors**, **Local connectors (MCP servers on this box)** and **From plugins**. A [connector](help:glossary#connector) (also called an [MCP server](help:glossary#mcp-server)) is an add-on that gives Claude extra tools, like reading your Gmail or driving a web browser. The dot in front of each one says whether it is working: green connected, amber connecting, red failed, grey set up but not loaded in this session.

   ![2: a group heading (claude.ai connectors, with how many it has) and, in front of a connector, its dot (green: connected); 3: the right side of the row, "not used" or "used 12× · 5m ago". The filter box is narrowed to "context7" to keep the picture short; this account has that one twice, as a claude.ai connector (the first row, marked) and again under From plugins (the second row)](shot:v2-tools-step-groups.png)

3. The right side of each connector says how much this session used it, like "used 12× · 5m ago", or "not used". Connectors Claude used are in bold and listed first in their group, the most used at the top.
4. Click a connector to open it. You see every tool it gives Claude (and, for one set up in Claude Code's settings files, where and how it is set up); the tools Claude used are filled blue with a count, like "search_threads ×3". Click it again to close it.

   ![4: an opened connector with the tool chips it gives Claude (filled blue, with a count, for the ones Claude used); 3: "used 1× · 1m ago" on its row; 5: the filter box, here narrowed to "bridge"](shot:v2-tools-step-open.png)

5. To find something by name (a connector, a tool, a skill, an agent or a plugin), type part of the name in the filter box at the top. Every list narrows to what matches; clear the box to see everything again.

6. Read **Skills** and **Agents**: filled chips were used in this session, with how many times; outlined ones are available but unused. Hover a skill to see where it comes from and when it was last used.

   ![6: the Skills list, narrowed by the filter to one skill (outlined: available, not used in this session; a skill Claude used is filled green, with a count)](shot:v2-tools-step-skills.png)

7. Check **Built-in tools used** to see what kind of work Claude did: running commands (Bash), reading files (Read), editing them (Edit) and so on.


9. The window refreshes itself every 30 seconds. To refresh now, click the round-arrow button next to the filter box.

   ![9: the round-arrow button, Refresh now, beside the filter box (5)](shot:v2-tools-step-refresh.png)

10. To change anything, go elsewhere: the **Control** tab in the top bar adds and removes local connectors and installs, turns on or off, updates and removes plugins, and **Manage at claude.ai** opens your claude.ai connector settings.

## What each part does

### Top

- **Filter connectors, tools, skills, plugins…**: the filter box. Type part of a name and every list below it keeps only what matches. A connector also matches by its tools' names, and the tool list of an opened connector narrows too.
- The round-arrow button ("Refresh now"): reads the session's transcript again at once. The **Skills**, **Agents** and **Plugins** lists still come from CodeWorks' last ask of Claude Code (see "Tips and limits").


- "This session has no transcript yet; what it has loaded shows up after its first reply.": shows while CodeWorks can't find the session's transcript yet. The [transcript](help:glossary#transcript) is the file where Claude Code records the session as it goes; this window reads it to see what the session has loaded and used.

### Connector groups

Each group shows its name and a badge with how many connectors it has (while you filter, how many match), and only shows when it has some.

- **claude.ai connectors**: the connectors on your claude.ai account (Gmail, Google Calendar, Google Drive and the like). **Manage at claude.ai**, at the right of the heading, opens claude.ai's connector settings in a new browser tab.
- **Local connectors (MCP servers on this box)**: connectors set up in Claude Code's settings on this server: a program Claude Code starts, or a web address it calls.
- **From plugins**: connectors that came with an installed plugin.

Each connector is one row:

- The arrow (▸ closed, ▾ open): click anywhere on the row to open or close it.
- The dot: green **connected**; amber **connecting…**; red **failed to connect**; grey **configured, not loaded in this session** (it is in the settings, but this session never got its tools; a session gets its connectors when it starts). Hover the dot to read its words. When a connector isn't connected, the words also show after its name.
- The name: in bold when Claude used it in this session.
- "12 tools": how many tools it gives this session.
- "used 12× · 5m ago" (bold) or "not used": how many times Claude called its tools in this session, its helper agents' calls included, and how long ago the last call was ("just now", "5m ago", "3h ago", "2d ago").

When a connector is open:

- A settings line, for connectors set up in Claude Code's settings files (not claude.ai's or a plugin's): where it is set up, its kind, then what it runs or calls.
  - Where: "user (~/.claude.json)" (for every project), "local (this project, ~/.claude.json)" (this project only) or "project (.mcp.json)" (a settings file in the project folder).
  - Kind: "stdio" (a program Claude Code starts and talks to directly) or "http" / "sse" (a web address).
  - Then the program's name or the address, and "env: …" with the names of the settings it is given.
  - Which account's settings: for a session on claude2 the user and local settings are read from claude2's own list, not Main's (the "~/.claude.json" in the line is only the label), so a connector added to one account only shows its settings in sessions on that account ([Claude accounts](help:accounts)). Connectors are kept in step between the accounts from the Control page ([Control page](help:control)).
  - Secrets never show: not the program's arguments, not a password in an address, not the values of those settings, only their names.
- Tool chips: every tool the connector gives Claude. Filled blue with a count ("×3"): used that many times in this session. Outlined: not used.

### Skills

A [skill](help:glossary#skill) is a packaged set of instructions Claude loads for one kind of task, like making a PDF or reviewing code.

- **Skills**, with a badge for how many are available, and "3 used in this session" at the right.
- The chips: green with a count ("×2") were used in this session; outlined ones are available but not used. The most used come first, then the rest from A to Z.
- Hover a chip to see where it comes from ("claude.ai" for skills synced from your claude.ai account, "plugin *name*" for a plugin's, "built-in / yours" for Claude Code's own and the ones you wrote), then "used 2×, 5m ago" or "not used in this session".

### Agents

Agents are the helper Claudes a session can start for part of a job; another name for them is [subagent](help:glossary#subagent). The [Status & helpers window](help:status) lists the ones running right now.

- **Agents**, with a badge for how many kinds are available. At the right: "4 agent runs" (how many helpers this session started), led by "2 workflows run · " when the session ran workflows (scripted teams of helpers).
- The chips: filled with a count were started that many times in this session; outlined ones are available but weren't used.

### Plugins

Shows only when Claude Code reports installed plugins, with a badge for how many. A [plugin](help:glossary#plugin) is a package that adds skills, agents, commands or connectors to Claude Code. Each line: the plugin's name in bold, its version, and where it came from.

### Built-in tools used

Claude Code's own tools that this session used, with counts, the most used first (up to 30): for example Bash (running commands), Read, Edit, Write, Grep (searching inside files), Agent (starting a helper) and Skill (loading a skill).

### On this server

Shown only while **Settings › Features › OpenClaw** is on (it starts off) and an OpenClaw gateway or service exists on this server. Marked "read-only" at the right of its heading.

- **OpenClaw gateway**: a green dot and "live · up …" (how long it has been running) when it answers its health check; a red dot and the reason when it doesn't: "not running", "unreachable", "no answer", or what it answered instead.
- The TLS line: the start and end of the gateway's certificate fingerprint (hover it to see all of it).
- One line per openclaw service: a dot (green running, red failed, grey anything else), its name, and its state.

## Tips and limits

- It only looks. Nothing here turns a connector, skill or plugin on or off. To add or remove a local connector, or install, turn on or off, update or remove a plugin, use the **Control** tab in the top bar. Its Claude Code column has **Plugins** (**Add plugin**, an on/off switch per plugin, and **Update…** and **Uninstall…** in each plugin's **…** menu), **Connectors** (**Add connector**, and a bin button to remove one), **Skills**, **Agents** and **Settings & hooks** cards. Every change there first shows exactly what it will run, and nothing happens until you press the button that confirms it (**Add**, **Remove**, **Install**, **Turn on**, **Turn off**, **Update**, **Uninstall** or **Apply**). claude.ai connectors are managed on claude.ai, through **Manage at claude.ai**.

- Counts are for this session only, its helpers included: not all time, and not other sessions. Two sessions can show different connectors, since a project can have its own.
- While a new session has no transcript yet (the window says so at the top), the window can't tell what the session loaded or used: the claude.ai and plugin connectors don't show yet, the connectors set up in the settings files all show as **configured, not loaded in this session** (grey), and nothing counts as used. The **Skills**, **Agents** and **Plugins** lists show as usual.
- The **Skills**, **Agents** and **Plugins** lists come from asking Claude Code itself, which CodeWorks does at most once every 10 minutes per folder, so something you just installed can take up to 10 minutes to show there. That check uses no tokens: it never sends a request to Claude, and it runs no hooks or connectors. The slash list (the Commands menu) also adds the [CodeWorks skills pack](help:skills-pack)'s `/cw:...` commands from CodeWorks' own folder, for a project's list only and while that feature is on.
- A connector added while a session is running shows as **configured, not loaded in this session** in that session: start a new session to use it.
- **Built-in tools used** lists the 30 most used only.

## Related

- [Status & helpers window](help:status)
- [Activity window](help:activity)
- [Conversation window](help:conversation)
- [Top bar](help:top-bar)
- [Settings](help:settings)
- [Windows and docking](help:windows)
