---
id: top-bar
title: The top bar
kind: start
covers:
  - web/src/win/Shell.tsx
  - web/src/win/tabs.ts
  - web/src/win/parts/ContextGauge.tsx
  - web/src/win/parts/ErrorAlerts.tsx
  - web/src/win/parts/AndroidBadge.tsx
  - web/src/win/parts/tokens.ts
  - server/src/routes/mod.ts
  - server/src/services/usageReport.ts
  - web/src/win/parts/android.ts
  - server/src/services/tokenUsage.ts
  - server/src/services/contextGauge.ts
  - mods/codeworks-bridge/hooks/parts/core.tsx
slots: topbar.item
keywords: top bar, title bar, menu bar, menu, ribbon, usage, limits, 5-hour limit, weekly limit, resets, usage report, credits, usage credits, tokens, project tokens, context full, alert, needs you, error came back, can't hear claude, may be stuck, stalled session, temp space, /tmp full, disk quota exceeded, hooks missing, wrong key, refused calls, debugging on, clipboard, reload, new version, full screen, sign out, connection, android badge
screenshots: v2-screens-main.png, v2-errors-came-back-alert.png, v2-top-bar-step-menu.png, v2-top-bar-step-limits.png, v2-top-bar-step-alerts.png
stamp: 25a1f12d1e69
---
# The top bar

The bar across the top of CodeWorks holds the menu (Home, Sessions, Activity, Control, Settings, Help), the commands of the page you are on, and at the right the alerts that need you, your Claude usage limits and a few buttons. It is the first place to look when something is waiting.

## How to open it
- It is always at the top of the main CodeWorks window. Where the window is too narrow for one row (the tablet, say), it wraps onto more rows. On a touch screen it steps aside while the on-screen keyboard is up, to give the page its room back, and returns when the keyboard closes.
- An extra screen has a slimmer bar of its own (see [Extra screens](help:screens)).

## Walkthrough
1. Check the dot after **CodeWorks 3.1**: green means CodeWorks is connected to this server.
2. Use the menu to change pages: **Home**, **Sessions**, **Activity**, **Control**, **Settings**, **Help**. The commands beside the menu change with the page.

   ![1: the connection dot (green); 2: the menu tabs and, beside them, the commands of the page you are on](shot:v2-top-bar-step-menu.png)
3. Look right. A flashing amber **… needs you** button means a session is waiting for your answer, and it says for how long ("· waiting 2 h 10 min"): click it to go there, or point at it to see what each one is waiting for.
4. Keep an eye on the **5-hour limit** and **Weekly limit** meters (the fuel gauge). With two Claude accounts they become one block with a row per account, Main first. Click them for Claude Code's own usage report.
5. When a red pill shows up ("Error came back", "N sessions vanished at once", "CodeWorks can't hear Claude", "Temp space N% full", "… may be stuck", "context … full", "Using usage credits", "Debugging ON"), point at it for the details and click it to deal with it.

   ![3: the flashing amber needs you button; 5: red pills (here "CodeWorks can't hear Claude" and "may be stuck"), made up for the picture](shot:v2-top-bar-step-alerts.png)
6. Use the buttons at the far right: Clipboard history, Reload, Full screen and Sign out.

   ![4: the 5-hour limit and Weekly limit meters (their percentages, reset times and bars are hidden in this picture, because they are your live usage); 6: Clipboard history, Reload, Full screen and Sign out](shot:v2-top-bar-step-limits.png)

## What each part does
![One part of the top bar on the Sessions page: Add screen, and the chip that says Screen 2 · open](shot:v2-screens-main.png)

**Left side**
- The logo, **CodeWorks** and **3.1** (the version). The logo can be changed in Settings › Logo and about.
- The connection dot: green "Connected to this server", red "Reconnecting…" (CodeWorks keeps trying by itself).

**The menu** (the page you are on is blue):
- **Home**: start, resume and end sessions, and the projects. See [Home](help:home).
- **Sessions**: the workbook of open sessions; the number after it is how many tabs are open. See [Sessions and worksheet tabs](help:sessions).
- **Activity**: every session's activity beside this server's health. See [Activity page](help:activity-page).
- **Control**: Claude Code and this server settings side by side. Every change is shown to you first and only made when you press Apply. See [The Control page](help:control).
- **Settings**: see [Settings](help:settings).
- **Help**: this help: a topic for every window and feature, search, the Glossary and the Index. See [Help](help:help).

**The commands for the page you are on**
- On Home: **New session**; **Continue last** ("Open the last session you typed in"; with two Claude accounts a small arrow beside it opens **Continue on Main** and **Continue on claude2**, an account that isn't signed in greyed out); **Refresh** (reloads the projects and the sessions list); then up to four sessions running in CodeWorks as buttons with a status dot (amber needs you, green working, grey otherwise), each opening its tab, or "No sessions running". (A session running in another terminal, outside CodeWorks, gets no button here, and nor does a [test session](help:glossary#test-session).)
- On Sessions: **Add window**, **Layout** and **Rename tab**; **Add screen**; **Save as template**, **Apply template** and **Startup default**; **Allow**, **Deny** and **Stop Claude**. See [Sessions and worksheet tabs](help:sessions), [Windows in a worksheet](help:windows), [Layouts and templates](help:layouts) and [Extra screens](help:screens).
- On Activity: just the line "Live activity of every session, and this server health, side by side."
- On Control: **Refresh all** ("Reload every card on this page").
- On Settings: **All settings**, **Install as app**, **Full screen**, **Bigger**, **Smaller**, **Automatic**, **Light** and **Dark**. See [Settings](help:settings).
- On Help: **Start here** ("What CodeWorks is and how to get going"), **Glossary** ("Every CodeWorks word, explained") and **Index** ("Everything in Help, A to Z"). See [Help](help:help).

**Right side**, left to right. The alerts only show while there is something to say.
- **… needs you** or **N sessions need you** (flashing amber): a session asked a question or wants permission. After it, how long the one that has waited longest has waited: "· waiting 2 h 10 min" for one, "· oldest waiting 2 h 10 min" for several (counted from when each started waiting, and moving on every 15 seconds). Point at it for one line per waiting session, its name and its [status line](help:glossary#status-line), such as "Login fix: Waiting for your answer 2 h 10 min: Which layout?". Click: opens the first one's worksheet (or Home, for a session that doesn't run inside CodeWorks). [Test sessions](help:glossary#test-session), the ones CodeWorks' own automatic tests start in its test project, never flash this button.


- **Error came back: …** or **N errors came back** (flashing red): an error you marked fixed in the Error inbox has happened again. Point at it for the list; click to open the [Error inbox](help:errors) window in the worksheet in front.
- **N sessions vanished at once** (flashing red): at one check, tmux stopped listing two or more sessions, so CodeWorks marked them all ended. CodeWorks asks tmux which sessions exist every 10 seconds, and it only takes a session for ended when it is missing at two checks in a row (a check that fails altogether changes nothing, and the two checks then have to come after it). So many at once usually means tmux itself stopped, along with the Claudes in it, or that CodeWorks lost sight of them while they kept running. Point at it for the list and the time; click it for what happened and which sessions. If they are still running, CodeWorks links each one back by itself as soon as tmux lists it again (as idle, until Claude's next step there shows what it is doing; a tab that shows "This session has ended" gets its windows back), and it drops off the list. Before you resume one from Home, check it isn't still running (`tmux -L codeworks ls` in a terminal on that machine), or two Claudes could end up on the same conversation. **Got it** clears the alert on every device; the sessions can still be linked back after that. With [Whole-box recovery](help:recovery) on, the Recovery card on Home lists those sessions and keeps them there after Got it, until you resume or clear them.
- **Disk / is 95% full**, **mariadb has stopped**, **A program was stopped for using too much memory** (red for a full disk and a stopped service; amber for a disk on course to fill within 3 days and for programs the kernel stopped for memory): the [server health](help:server-health) alerts, from the readings CodeWorks takes every minute. Click one for the detail; **Dismiss** is Not now and holds until that trouble clears. They only tell.
- **My site is not answering**, **Nightly backup did not check in** (red): a web address you asked CodeWorks to watch stopped answering, or a scheduled job did not call in on time ([Watch my site](help:watch-my-site)). Click one for the detail; **Dismiss** is Not now and holds until that trouble clears.
- **CodeWorks can't hear Claude: … since … · Fix in Settings** (flashing red): what CodeWorks shows comes from its [hooks](help:glossary#hooks) in Claude Code's settings and from the bridge mod, and one of them isn't getting through. Every minute CodeWorks reads (never changes) Claude Code's settings and the key file the hooks send, and compares both keys with its own. The alert names the first problem, such as "3 hooks missing", "the key file the hooks send doesn't hold CodeWorks' key", "the key in Claude Code's settings isn't CodeWorks' key", "the hooks send to port 7601, not 7600" or "12 calls refused for a wrong key" (refused calls keep it up for 10 minutes after the last one), "(+1 more)" when there are others, and since when. Point at it for every problem (refused calls are counted for CodeWorks as a whole, never by session, so it names no session); click it to open Settings at the **Claude Code hooks** card, where **Reinstall** puts it right. A session that started with a wrong key keeps it until you restart it. It checks this server only. See [When CodeWorks can't hear Claude](help:hearing).
- **Temp N%** (quiet) or **Temp space N% full** (flashing red, from 80%): how full /tmp is, where every program and session keeps its temporary files, against your user's limit; when it is full, every session's commands fail with "Disk quota exceeded". Click either for the Temp space list: every session across all projects, biggest first, each with a **Clean up** button, and **Clean up the top 5**. See [Temp space gauge, list and Temp cleanup](help:temp-space).

- **Debugging ON · …** (steady red, with the phone's name, and "+1" and so on for more phones; only while **Settings › Features › Android tools** is on): a real Android phone is connected for debugging, which means this server can install apps on it and control it. Switch that off when you are done: click the badge to open the [Phone](help:phone) window on that phone and use **Turn off debugging & disconnect**. **Debugging still ON · …** means CodeWorks couldn't switch debugging off on that phone; it stays until the Phone window's **It's off now** or a later turn-off works.

- **…: may be stuck** or **N sessions may be stuck** (flashing red): a working session shows a sign of a stall: nothing from Claude for 15 minutes with no command running, the same command (or other tool call) failing 3 times in a row, an "API error, retrying" line sitting on its screen for a minute, or a step at 3 times its estimate. Point at it for each session and what was seen; click it for **Open**, **Stop Claude** (sends Esc, only when you click it) and **Not stuck** for each one. CodeWorks never acts on a session by itself. [Test sessions](help:glossary#test-session) never light it. See [When a session may be stuck](help:stuck).
- **…: context N% full** or **N sessions nearly full** (flashing red): a session's [context window](help:glossary#context-window) has passed 90% of the point where Claude Code auto-compacts it. Point at it for each one's context line. Click it for a menu with, under each such session's name and how full it is: **Handoff** (asks Claude to write a handoff file, the same request as the Conversation window's **Handoff**, **Continue here, fresh**: once the file is written, the same session is cleared and carries on from it; greyed out while Claude is asking you something; while the file is awaited it reads "Handoff asked at …: waiting for the file" instead), **Handoff to a new session** (the older request, for when you want a separate new session), **Start the new session** above it once the file is written for that older way (New session on Home, filled in from that session), **Compact now…** (a small box, "Compact *name* now?", asks what the summary should keep; greyed out while Claude is working) and **Open** (its worksheet, where the Context meter has the details). See [Handoff to a fresh session](help:handoff). A session that a new one already carries on from no longer lights it or notifies. [Test sessions](help:glossary#test-session) never light it.
- **New version available · Reload** (green): CodeWorks was updated on this server. Click to reload every CodeWorks window, the extra screens too, onto the new version.
- **⚠ Using usage credits · … new tokens · plan back in …** (flashing red): a plan limit is used up and Claude keeps working on your purchased [usage credits](help:glossary#usage-credits). It counts the new [tokens](help:glossary#tokens) used since then, on all sessions of this machine, and says when you are back on the plan. Point at it for the breakdown. Click to open your usage page on claude.ai, the only place that shows your credit balance.
- With two Claude accounts each account gets its own pill, **⚠ Main on usage credits · back in …** (and the same for claude2; both show the names you gave the accounts), and it doesn't count tokens, because the usage can't be split by account. Point at it for when the limit was reached and when that account is back on its plan.
- **Finished 3** (only while finished work waits and the [Finished-work queue](help:finished) is on): how many finished jobs nobody has looked at yet. Hover for the age of the oldest; press it to open the Finished work window. It only counts: no sound, no pop-up.
- **⏳ 5-hour limit in ~25 to 60 minutes** (amber; only while the [Fuel forecast](help:fuel-forecast) is on): at the pace of the last hour the 5-hour limit would run out before it resets. Click it for who is using the fuel and the choice to hold a session's queue or stop it. It shows nothing otherwise, and never stops anything by itself.
- **… tokens** (the project's name and a number such as 41M): tokens used on the project of the worksheet in front, all its sessions and helpers together. Point at it for the total, the last 24 hours, Claude's output, new input, cache re-reads and this session.
- **5-hour limit** and **Weekly limit**: how much of your Claude plan's two limits is used, when each one resets, and a countdown ("resets 3:20 PM · in 1h 52m"). Green below 70%, amber from 70%, red from 90%. After the reset time has passed it says "reset" in grey until the next reply brings new numbers. With no reading yet it says "Usage: waiting for a session". Some plans have no 5-hour limit any more; when the latest reading has only the weekly window, the 5-hour meter is simply not shown (no empty bar, no "5h –"), and it appears again by itself if a later reading has a 5-hour window. Click the meters for **Claude usage**: Claude Code's own /usage report, with each limit and when it resets, the requests and sessions in the last 24 hours on this machine, "What drives your usage", **Refresh**, and a link to your usage settings on claude.ai.
- **The fuel gauge with two Claude accounts** (see [Claude accounts](help:accounts)): the meters become one block with a row per account, the first account (Main to begin with) first and the second (claude2 to begin with) under it. Each row has the account's name, a **5h** bar and a **Week** bar with their percentages, in the same colours; point at a bar for when it resets. An account whose plan has no 5-hour limit shows only its **Week** bar. An account with nothing to show says **not signed in** or **waiting for a reading**. Click the block for **Claude usage** with one column per account; **Refresh** reads both, and **Last 24 h on this machine** and **What drives your usage** appear once below them, because they cover the whole machine.
- Clipboard (the clipboard icon): "Clipboard history: what you copied in CodeWorks". See [Clipboard history](help:clipboard).
- Reload (the round arrows): "Reload CodeWorks (same as Ctrl+R)". Layout changes still waiting are saved first; the extra screens stay open and wait for it.
- Full screen: "Full screen" or "Exit full screen".
- Sign out: "Sign out". This browser is signed out and shows the sign-in page. See Signing in.

![The "Error came back" alert in the top bar, naming the error (a long message is cut short); it flashes red and orange](shot:v2-errors-came-back-alert.png)

## Tips and limits

- While you are [presenting](help:projector) the whole bar is replaced by a slim one (the logo, the session's name, a pause mark and **Exit presenting**). The **Present** button, from the Education features, is in the bar's row of buttons.
- The usage meters are filled by the CodeWorks bridge mod (a small add-on CodeWorks puts into Claude Code) after each reply in a session started from CodeWorks; sessions started elsewhere don't update them. Each Claude account's numbers come from its own sessions, and when an account has had no reading for 10 minutes CodeWorks also asks Claude for that account's usage report by itself (free), so numbers arrive within about 15 minutes even when no session is running on it. The last reading is kept, so a CodeWorks restart doesn't blank them.
- The /usage report is read in the background without costing anything, and kept for 10 minutes; **Refresh** reads it again.
- Token counts come from Claude Code's own records of each conversation and refresh every minute. Cache re-reads (Claude re-reading its own context each turn) count far less against your limits than new tokens.
- The project's tokens don't show for a session whose folder is outside your project roots (your home folder, say).


- With **Browser notifications** on in [Settings](help:settings), and allowed by the browser, these alerts also come as desktop notifications: a session that needs you or stopped with an error, a context window nearly full, an error that came back, sessions that vanished at once, and each new sign that a session may be stuck.
- The window title counts what needs you, as in "(2) CodeWorks": sessions waiting for your answer plus sessions stopped with an error.
- [Test sessions](help:glossary#test-session) never count anywhere here: not in the needs-you button, the context alert, the may-be-stuck alert, the window title or a notification. Home's Sessions list shows them under **Show test sessions** ([Home](help:home)).
- Sessions you **hid** on Home count nowhere here either (needs-you button, context alert, may-be-stuck alert, "sessions vanished" alert, the window title's number, notifications, and the phone layout's needs-you count), until you turn on **Show them** on Home, on that device. Their worksheet tabs close when you hide them. Alerts and tabs name a session started in a folder inside its project as "project › folder", such as myapp › server ([Sessions and worksheet tabs](help:sessions)).
- In the installed app this bar is also the window's title bar: drag an empty part of it to move the window. See [The installed app](help:installed-app).
- On the PC, CodeWorks never plays a sound; the alerts flash instead. (Only the [phone layout](help:glossary#phone-layout) can chime: see [Settings](help:settings).)

## Related
- [Sessions and worksheet tabs](help:sessions)
- [Settings](help:settings)
- [Activity page](help:activity-page)
- [Clipboard history](help:clipboard)
- [Error inbox](help:errors)


- [When a session may be stuck](help:stuck)
- [Handoff to a fresh session](help:handoff)
