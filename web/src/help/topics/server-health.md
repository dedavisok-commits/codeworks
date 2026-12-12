---
id: server-health
title: Server health history and alerts
kind: feature
feature: server-health
covers:
  - server/src/features/server-health/
  - web/src/features/server-health/
keywords: server health, health history, history, cpu history, memory history, disk filling, disk full, disk alert, service stopped, service down, out of memory, oom, oom kill, kernel killed, killed process, swap, trend, system pane, uptime, alerts, not now
stamp: 964ed4cb35d3
---
# Server health history and alerts

The System pane on the [Activity page](help:activity-page) shows this second. This feature adds a memory: once a minute CodeWorks writes down how busy and how full this server is, keeps 30 days of it, and tells you in the top bar when something is going wrong. It is a switch in [Settings](help:settings) › Features, in the **Server** group, on to start with. It only tells: it restarts nothing, deletes nothing and sends nothing off this server.

## How to open it

- **The History card** is in the System pane on the Activity page, right after the **Top processes by CPU** table: the first of the cards that features add there ([Activity page](help:activity-page)).
- **The alerts** come to you: a button in the top bar, next to the other alerts ([The top bar](help:top-bar)), only while there is something to say.

## Walkthrough

1. Leave CodeWorks running. After a few minutes the **History** card shows charts; before that it says "No readings yet".
2. Pick **Day**, **Week** or **Month**. Each chart is a line of percent: **CPU**, **Memory and swap**, and **Disks** (a line per disk). A break in a line means nothing was read then (CodeWorks or the server was off); it is never drawn as a flat line.
3. Under the charts one line says how many programs the kernel stopped for using too much memory in that range, or that this server doesn't say.
4. When an alert holds, a button appears in the top bar with its words. Click it for the list and the detail. **Dismiss** is **Not now**: the alert stays hidden until that trouble clears. It is saved on the server, so it is hidden on every device.

## What each part does

- **Reading:** about every minute: CPU busy, memory and swap used, how full each disk is, whether each watched service is running (the same list as the System pane's Services card), and the kernel's count of programs stopped for using too much memory. They are file reads; no command is run.
- **Disk alerts:** a disk at 90% or more (red, clears below 85%), or a disk at least half full that is on course to be full within 3 days by its own trend over the last day (amber, clears when the course is past 4 days). The trend is the middle slope of the hourly readings, so one big file written at once doesn't set it off; it needs at least 6 hours of readings and is a guess about the future, not a promise. The amber warning and the red alert are separate alerts: setting the warning aside with Not now doesn't hide the red alert that may follow.
- **Service alerts:** a service that was read as running at some point and then reads as stopped three times in a row (about three minutes). A service that was never running on this server, such as a database that isn't installed, never alerts. Where the server doesn't report services at all, none do. A service that runs in a custom slice or as a user service reads as stopped all along, so it is never seen running and never alerts.
- **Memory alerts (amber):** the kernel keeps a count of programs it stopped for using too much memory. A rise in that count is an alert that stays for a day. The count rises when the whole server runs out of memory, and also when a program goes over a limit set on it, such as the 1 GB cap on the checks CodeWorks runs, so an alert is "a program was stopped for using too much memory", not proof that the server ran out. It can't say which program or which reason; the kernel log names it (look for "Out of memory" or "Killed process"). The count starts again at every boot, so readings from two boots are never compared. If this server's kernel gives no count, the card says "can't be read" and nothing is claimed.
- **Browser notifications:** with notifications on in Settings and allowed by the browser, each new alert is also a desktop notification (not for alerts already there when the page loads).
- **Kept:** 30 days (the Month chart is averaged inside the database and kept for 30 seconds, so opening it does not slow CodeWorks), one small row a minute (numbers only), pruned every hour. A restart of CodeWorks leaves a short gap and the history stays.

## Tips and limits

- **Not an outside check.** CodeWorks reads this server from inside it. If the server or CodeWorks is down, nothing is read and nothing is told. The History card shows that as a gap.
- Alerts that come and go are the sign to change a level, not to ignore them: each alert has a clear level below its trigger level so it doesn't flap.
- **Not now** for a service you stopped on purpose; it comes back if the service runs again and stops again.
- Nothing is sent to your phone or anywhere off this server.
- Turning the feature off stops the readings and hides the card and alerts at once; the saved history is kept for when you turn it on.

## Related

- [Activity page](help:activity-page): the System pane the card sits in.
- [The top bar](help:top-bar): where alerts show.
- [Settings](help:settings): the switch.
