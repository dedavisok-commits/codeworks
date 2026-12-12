---
id: portfolio
title: Portfolio board
kind: feature
feature: portfolio
covers:
  - server/src/features/portfolio/
  - web/src/features/portfolio/
keywords: portfolio board, portfolio, all projects, gone quiet, quiet, open items, open steps, phase, last commit, tokens this week, weekly use, sort, which projects, hanging, left out
stamp: 9e164e464df2
---
# Portfolio board

With many projects it is easy to lose track of which one went quiet and where the week's usage went. The Portfolio board is a card on **Home** with one row per project, so the whole set is in one table. It reads each project's own files and git, so those files stay the truth and nothing is typed into the board.

## How to open it

- The switch is in Settings › **Features**, under **Sessions and cost** (Portfolio board). It starts on in both editions. Below the switch is **Flag a project as gone quiet after (days, 1 to 365)**, 14 to start.
- The **Portfolio board** card is on **Home**, collapsed. Open it to read; it reads nothing while closed and again once a minute while open.

## Walkthrough

1. Open the card. Each row is a project, with its running sessions if any.
2. Click a column name to sort by it; click again to reverse. Rows with nothing in that column go last.
3. Tick **Gone quiet only** to see just the projects that need a look.
4. Press **Continue last** on a row to reopen the last session you typed in for that project. A project with none says so.

## What each part does

**Phase.** The phase line of the project's `STATUS.md`, or "no phase". CodeWorks never invents one.

**Open items.** Two small counts because they count different things: unticked steps in the project's `PLAN.md` (or `docs/PLAN.md`), and the cards in the [Plan window's](help:plan) Planned and Building columns. "no plan" means neither file exists; "board unreadable" means the board file couldn't be read (too big, a link, or a broken file), and the row still shows.

**Last commit.** The time of the last git commit. It is a commit's time, not a release date: no plan file records when something shipped.

**Last activity.** The newest of the folder's change, the last commit, a change to the plan or board file, and the last event of any session in the project (hidden sessions count too: hiding changes what is listed, not what happened). The date shown is when, so a project that looks quiet because its sessions never tick the plan can be told from one that is.

**Tokens this week.** New tokens (input, cache writes and output) from the last 7 days, summed from the record CodeWorks already keeps of Claude Code's logs, this server's sessions only. It is not a share of your plan's limit (the limit is for the whole account and can't be split by project) and not money. No prices are shown anywhere.

**Gone quiet.** No commit, no plan-file change and no session activity for more than the number of days set. A project with no activity known at all is not flagged: unknown is not quiet. It is a prompt to look, not a verdict.

## Tips and limits

- Rows come from the same project scan Home's Projects card uses (every 30 seconds) plus a cheap read of each project's board file, remembered by its time. Opening the card runs no git command and reads no session transcript.
- CodeWorks' own test folder is not a row. The card says how many projects are left out, never which. A project can have a row on Home's Projects card and none here.
- Not built in this version: a List and Board switch for Home's Projects card, and a row action that opens the project's Plan window. **Continue last** is the one row action.
- CodeWorks makes no AI call to build the board.

## Related

- [Home](help:home)
- [Plan window](help:plan)
- [Where the usage went](help:usage-where)
- [Features and switches](help:features)
