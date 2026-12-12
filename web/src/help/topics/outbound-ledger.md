---
id: outbound-ledger
title: Outbound ledger
kind: feature
feature: outbound-ledger
covers:
  - server/src/features/outbound-ledger/
  - web/src/features/outbound-ledger/
keywords: outbound ledger, ledger, outside sites, hosts, sites reached, connections, browser window, proxy, refused, blocked, reached, exfiltration, what did it talk to, network log, record
stamp: 65ec17f1bdbf
---
# Outbound ledger

A list of every outside site CodeWorks' own browser (the Browser window) connected to, or was refused, with when and how many times. It is a record of what crossed the line, so you can look back at what a page opened by a session talked to and spot an odd one.

**What it is, and is not.** A record of what was reached, not a judgement: "reached" never means "safe" (a trusted site can still carry data out). It lists only what passes the Browser window's proxy; a session's own shell commands aren't in it yet. That part, and Allow and Block, need Walls (a wall around a session's shell commands), which isn't ready yet.

## How to open it

- The switch is in Settings › **Features**, under **Safety** (Outbound ledger). It starts on. Turning it off stops the recording at once; what was recorded stays until it ages out.
- The list is a section at the bottom of the **Tools & connectors** window: **Sites the Browser window reached**. Press its title to open it.

## Walkthrough

1. Switch **Outbound ledger** on in Settings › Features.
2. Use the Browser window as usual (or let a session use it).
3. Open **Tools & connectors**, then **Sites the Browser window reached**. Each row is one site and port, newest first. Point at a row to see when it was first seen and how many times it was reached, refused or couldn't be reached.
4. Press the refresh button beside **read-only** to read the list again.

## What each part does

**Site.** The site's name (with its port, when it isn't the usual web port). Only the name and port are kept, never the page address: an address's path or query can hold a key.

**Last.** What happened the last time: **reached**, **refused by CodeWorks** (the browser may not open CodeWorks' own ports), or **couldn't be reached**.

**Times** and **Last seen.** How many connections in all, and when the last one was.

**One list for all projects.** One browser serves every project, so the list is the same in every session's Tools & connectors window and can't say which session's tab made a connection. The console helper drives the same browser, so the sites it opens (on the developer consoles) show here as Browser window rows too.

**Kept.** In CodeWorks' own database, at most 1,000 sites, each for 30 days after it was last seen. Nothing here changes or clears it by hand: the window still only looks.

## Tips and limits

- **Not listed yet:** what a session's own commands reach (curl, npm, git and the like), and the sites in the "Fetching" lines of the event feed. Allow and Block, kept in CodeWorks' private folder with a copy in the project, come later with Walls.
- Traffic that doesn't go through the Browser window's proxy can't be seen here.

## Related

- [Tools & connectors window](help:tools)
- [Browser window](help:browser)
