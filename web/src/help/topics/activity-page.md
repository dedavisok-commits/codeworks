---
id: activity-page
title: Activity page
kind: feature
covers:
  - web/src/win/pages/ActivityPage.tsx
  - web/src/panels/Activity/
  - web/src/panels/System/
  - server/src/routes/system.ts
  - server/src/services/system.ts
  - web/src/components/StatusPill.tsx
  - web/src/store/app.ts
  - web/src/panels/Dashboard/dashboard.css
keywords: activity, activity page, activity tab, feed, live feed, events, tool calls, every session, all sessions, what is claude doing, system, health, cpu, memory, ram, swap, disk, disks, services, docker, processes, this server health, codeworks health, pause, filter, search
screenshots: v2-activity-page-step-filter.png, v2-activity-page-step-open.png, v2-activity-page-step-pause.png, v2-activity-page-step-health.png
slots: system.card
stamp: 45ce067166e1
---
# Activity page

The Activity page shows two things side by side: on the left, everything every Claude session is doing, live, one line per step; on the right, the health of this server (processor, memory, disks, services, the busiest programs) and of CodeWorks itself.

## How to open it
- Click **Activity** in the menu bar at the top.
- Keyboard (while not typing anywhere): **G** then **A**, or **G** then **S**.

## Walkthrough
1. Click **Activity**. As sessions work, new lines appear at the bottom of the left pane, and while you are at the bottom the feed scrolls along with them. Scroll up to read older lines and it stays where you put it.
2. Click a line to open it: a command Claude ran shows the command and what it printed, a file edit shows the change (removed lines in red, added lines in green), other steps show what went in and what came back. Click it again to close it.

   ![2: a line opened: the command Claude ran and what it printed](shot:v2-activity-page-step-open.png)
3. To follow one session, pick it in **All sessions**. To see one helper only, pick it in **All agents**. To see one kind of step (Bash, Edit, Read and so on), pick it in **All tools**. Or type in **Search text…**. **Clear filters** shows everything again.

   ![3: the filters (here All sessions has been set to one session, so every line below is that session's), and the count of lines; 4: Pause](shot:v2-activity-page-step-filter.png)
4. To read without the feed moving, click **⏸ Pause**. New lines are counted but not shown; click **▶ Resume** or the **… new — jump to latest** button to catch up.

   ![4: while paused the button says Resume with how many new lines came in, and the jump to latest button appears at the bottom](shot:v2-activity-page-step-pause.png)
5. Glance at the right pane for this server's health. A bar turns amber at 70% and red at 90%.

   ![5: the Resources and Disks cards in the right pane; each bar turns amber at 70% and red at 90% (the numbers are this box's live figures at the moment the picture was taken, not example data)](shot:v2-activity-page-step-health.png)
6. Drag the divider between the two panes to give one more room, and use each pane's **−** and **+** for its text size.

## What each part does

**Activity · every session, live** (left pane):
- **All sessions**, **All agents**, **All tools**: filters. In **All agents**, "main (Claude)" is a session's own Claude, and the others are its [subagents](help:glossary#subagent), the helpers it starts. **All tools** lists the tools and the other kinds of events.
- **Search text…**: finds lines whose text, agent, project or tool matches.
- **Clear filters**: shown while any filter is set.
- **… events**, or **showing last 400 of …**: how many lines match. The feed shows the newest 400 of them.
- **⏸ Pause** and **▶ Resume (… new)**: freeze the feed while you read. While it is paused and new lines have come in, a **… new — jump to latest** button sits at the bottom.
- Each line: an icon for the kind of step, the time, a chip with the session's name, a chip with the helper's kind when a helper did it, a summary, at the right how long it took (in milliseconds, "ms"), "done", "failed" or "refused" (the [session guard](help:session-guard) stopped the command; such a line is red), and ▸ (▾ while it is open). A failed step's summary is red.
- The icons: ❯ a prompt you sent · ✓ Claude finished its turn · 🔔 a notice or a permission request · ✖ an error · $ a command (Bash) · 📄 a file read · ✎ an edit · ✚ a file written · ⌕ a search (Grep or Glob) · ◈ Claude handing work to a helper (its Agent tool) · 🌐 the web · ⚙ a connector's tool · ☑ tasks · ▶ and ■ a helper started and stopped · ⇲ compacting · ◉ a session started or ended · ⎇ a commit · ✍ a note · ⛔ a command the [session guard](help:session-guard) refused, on a red line of its own when its step never showed up to join · ⛔ also a command auto mode refused (red) · ❓ a connector's question · 📜 rules files loaded · ⚙ also a settings file changing · ✎ also a watched file changing (CLAUDE.md or .mcp.json) · • any other tool. Anything else gets a small grey dot.
- Lines like "Context 49k tokens · out 960" or "Context 66k of 1000k (7%) · turn out 1875" report how full that session's context is and how much Claude wrote in that turn.
- **No activity yet** shows while nothing has come in; **No events match these filters** ("Clear the filters to see everything.") when the filters hide every line.
- An open line shows, depending on the step: **Command** (with its description), **Output (stdout)** (what it printed), **Errors (stderr)** (its error messages), **Change: …** (the file and its edit), **Content written to …**, **Input**, **Output**, **Error**, **Refused by the session guard (it did not run)** with the reason, or **Details** for an event that isn't a tool step. "Still running, or no result was reported." means no result has come in yet.

**System · this server health** (right pane):
- The machine's name, how long it has been up, its number of processor cores, "refreshes every 5s", and **Refresh**.
- **Resources**: CPU (with the load averages after it), RAM and Swap (Swap only while the machine has some).
- **Disks**: each disk, with how much is used of its size.


- **Services**: apache2, mariadb and codeworks, each with its state (green active, red failed, amber starting, grey anything else, such as stopped).
- **Docker**: the containers running, or that none are, or that Docker isn't installed.
- **CodeWorks health**: Hook events received, Last hook, WebSocket clients, Terminal clients, Events stored, Database size, Server uptime and Last error.
- **Top processes by CPU**: the ten busiest programs, with PID, User, Command, CPU%, MEM% and Elapsed.
- **Box Doctor** (while [Box Doctor](help:box-doctor) is on, which it is to start with): a button that checks this server's hooks, disk, tmux, Claude Code, Chrome, services, tunnel and security updates and shows each as a plain row, with a masked report to download.
- **By session** (while [A session's programs](help:session-programs) is on, which it is to start with): pick a session to see the programs under its terminal as a tree, with CPU, memory and running time, a badge on one that has spun or gone silent for a long time, and Stop.
- **Watch my site** (while [Watch my site](help:watch-my-site) is on, which it is to start with): the web addresses and scheduled jobs you asked CodeWorks to watch, with whether each answers or is late. Nothing is watched until you add it.
- **Memory headroom** (while [Memory headroom check](help:memory-headroom) is on, which it is to start with): the memory free right now out of the total, and whether the Browser window has room.
- **History** (while [Server health history](help:server-health) is on, which it is to start with): small charts of CPU, memory and swap, and each disk for the last day, week or month, with breaks where nothing was read, and a line on programs the kernel stopped for using too much memory.

**Each pane's header**: **−**, the percent and **+** set that pane's text size.

## Tips and limits
- The feed is built from what Claude Code's hooks report (see Settings › Claude Code hooks), so sessions started outside CodeWorks show up too, as long as the hooks are installed.
- After a reload the feed starts from the 500 most recent events, and this window keeps at most the last 3,000; older steps aren't loaded back into it.
- A session's own [Activity window](help:activity) is the same feed, starting filtered to that session.
- The health pane refreshes only while you can see it.
- The split between the panes and each pane's text size are remembered by this browser.
- Nothing on this page changes anything; it only shows.

## Related
- [Activity window](help:activity)
- [The top bar](help:top-bar)
- [Settings](help:settings)
- [Status & helpers window](help:status)
- [Timeline & notes window](help:timeline)
