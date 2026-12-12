---
id: usage-ledger
title: Usage ledger
kind: feature
feature: usage-ledger
covers:
  - server/src/features/usage-ledger/
  - web/src/features/usage-ledger/
keywords: usage ledger, telemetry, OpenTelemetry, OTLP, Claude Code numbers, tokens by project, by session, by model, skills started, edits accepted, edits rejected, cache, share, delete the ledger, keep daily totals, third-party, custom_skill, no prices
stamp: f22a6ad48bdb
---
# Usage ledger

The [Where the usage went](help:usage-where) list works from files Claude Code leaves behind. This feature goes to the source: every session CodeWorks starts while it is on is asked to send Claude Code's own usage numbers ([telemetry](help:glossary#telemetry)) to CodeWorks, on the same server and nowhere else, and CodeWorks keeps daily totals. It answers questions the files can't: how much of the new tokens each project, session and model used in a week or a term, how much the cache supplied, which skills were started, and how many of Claude's edits were accepted or rejected.

It costs no usage of its own: Claude Code sends these numbers anyway when asked. It keeps tokens and shares, never prices. What you typed and what Claude answered are never asked for and never kept.

## How to open it

- The switch is in Settings › **Features**, under **Sessions and cost** (Usage ledger). It starts **off**, in both editions. Below the switch, while it is on, is **Keep daily totals for (days, 7 to 730)**, 90 to start with; older days are removed by the hourly clean-up. The card's footer says **Recording started** with the first day while nothing has been removed; once old days are removed it says **Oldest day kept** and from which day older ones were removed, and a period that reaches back past that day is marked as leaving them out. Delete the ledger starts it over.
- Turn it on, then **start new sessions** (or restart one). A session that is already open cannot be switched on later; it sends nothing until it restarts. Turning the switch off stops the listener at once; sessions that were started with it keep sending to a door that is closed, which does them no harm.
- The **Usage ledger** card is on **Home**, collapsed. Open it to read; it reads nothing while closed.

## Walkthrough

1. Turn the switch on and start a session in a project. Work as usual.
2. After a minute or two of work, open the card on Home. The first line says how many new tokens (input, cache writes and output) were recorded in the period and from how many sessions, and what share of what was read the cache supplied.
3. Pick **Last 7 days**, **Last 30 days** or **Last 90 days**.
4. Read **By project**, **By session** and **By model**: each row is a share of the period's new tokens and the token count. Below them are **Skills started** and the edits line, such as "3 accepted, 1 rejected (75% accepted)".
5. **Delete the ledger** asks "Delete every saved total? This can't be undone." and removes everything recorded. It must come from your own browser: a Claude session's call is refused.

## What each part does

**What is sent, and where.** For a session CodeWorks starts, CodeWorks adds Claude Code's telemetry switches itself: the exporter is OpenTelemetry over plain JSON, aimed at this CodeWorks' own address on the same server (127.0.0.1) and no other. The four switches that would add prompts, tool content, tool details or the raw conversation are set to off, whatever your own settings say. A session's own key travels in a small header helper that reads the key file, so the key is never in an environment. These settings sit in the session's settings file, so **programs Claude runs inherit them**: a second Claude Code started from the session, or your project's own OpenTelemetry app, will send to the same address on this server without a key. Those calls are turned away quietly and counted on the card ("exports turned away"), not as a wrong key in the title bar. The list of hosts that skip a proxy gets 127.0.0.1 and localhost added, so a proxy can't carry the export off this server. The helper is written again at every launch, but sessions run as the same user as CodeWorks and could rewrite it. Nothing in it touches hooks or permissions.

**What is kept.** Per day, per session: counts of tokens by kind and model, edits accepted or rejected by tool name, and the name of each skill started (and its plugin when Claude Code says). Names are cut to 80 characters and must be plain words; anything that looks like a secret is stored as "other", and one session adds at most 200 different names (a name with its plugin) a day and holds at most 5,000 rows in all; past that its new names count as "other". A point's time is trusted only from two days back to five minutes ahead of this server's clock (otherwise it counts as now), and rows dated after tomorrow are removed by the hourly tidy-up. Anything else in an export is never read.

**Shares.** A share is a share of the new tokens recorded in the period. It is not a share of your plan's 5-hour or weekly limit: CodeWorks can't see how the plan weighs each kind of token or split its meter by project. The fuel meters in the top bar show the plan.

**Third-party.** Claude Code names a plugin from outside its own list "third-party" and a skill it can't name "custom_skill" unless a switch is turned on that would also send the commands Claude runs. This feature leaves that switch off, so those names stay general.

**Accounts.** Each total carries the session's Claude account (Main or claude2) as CodeWorks knows it, which the token files can't give.

## Tips and limits

- **Needs a person:** a check with a real Claude Code session on a test copy, which has not been done (it would report to the live CodeWorks). Until then the points below are from the documentation.
- **Assumptions this first version makes:** the names of the numbers and fields follow Claude Code's documentation and have not yet been compared with a real session's export; a field it doesn't understand is skipped, never guessed, so a different name shows as "no data" rather than a wrong figure. Whether the header helper sees the key file's path is also not yet checked in a real session: if it doesn't, the export is refused (counted in the "Can CodeWorks hear Claude?" figures) and the card stays empty.
- A session that /clear changes its id mid-run loses the numbers sent under the new id until the next batch names a session the key owns.
- Numbers that arrive twice (a retry) count twice. A point dated more than 2 days ago or more than five minutes ahead is filed as now. Days are UTC days.
- The totals live in CodeWorks' own database on this server. Deleting a project removes its rows, and "Take everything with me" includes them. Rows are kept under the project's folder name, so when another project has a folder of the same name, Delete project keeps the rows saved under that name (they can't be told apart), as it does for activity events.
- The card shows nothing for sessions started before the switch was turned on, and "no data" for a period with none.
- Per-student counts are personal data. Nothing leaves the server, and a teacher's view is not part of this feature.

## Related

- [Where the usage went](help:usage-where)
- [Fuel forecast](help:fuel-forecast)
- [Features and switches](help:features)
- [Home](help:home)
