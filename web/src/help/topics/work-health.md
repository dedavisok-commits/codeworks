---
id: work-health
title: Work health trends
kind: feature
feature: work-health
covers:
  - server/src/features/work-health/
  - web/src/features/work-health/
keywords: work health, trends, trend, weeks, time to done, waiting on you, tests passing at done, rework, restore, not yet, revert, files changed again, not enough data, middle half, median, no score, no target, to-do window, how is the work going, am i faster
stamp: 1a6a83ccc1d6
---
# Work health trends

A section at the bottom of the **To-do & plan** window that shows, week by week, how a project's work is going. Using Claude can feel fast without being fast (a study of experienced developers found they believed they were about 20% faster while measuring slower), so this measures what CodeWorks already sees instead of asking you. It shows trends and counts only: no targets, no goals, no scores, no ranking, and nothing is added up across projects or people. It costs no Claude usage: it reads CodeWorks' own records and the project's git history.

## How to open it

- In the **To-do & plan** window, the **Work health** line at the bottom. It starts closed and reads nothing until you open it; click it again to close it.
- The switch is in Settings › **Features**, under **Engineering** (Work health trends). It starts on in both editions.

## Walkthrough

1. Open the To-do & plan window of a session that works in a project, and click **Work health**.
2. Read the readings from the top: **Time to done**, **Time waiting on you**, **Tests passing at done**, and **Rework**. Each shows the last twelve weeks that have anything, newest at the bottom, each week with a small bar and the number of items behind it.
3. A line under each title says in plain words what it counted. They are readings and can be wrong.
4. Click a week's row to list what was counted (turn times, commit short names, restore times). Click it again to close the list. A busy week lists only its newest 200 items, and the list then says "Showing the newest 200 of" how many there were. If you disagree with a reading, this is where you see why.

## What each part does

**Time to done.** From your prompt to Claude finishing the turn, counting only the time Claude was working. Time spent waiting for your answer (a permission question, say), and nights nobody worked, are left out: it is the same working time the To-do & plan window uses for step estimates. The figure is the median of the week's turns with the middle half beside it, never an average, so one very long turn doesn't drag it.

**Time waiting on you.** From Claude finishing a turn to your next prompt. It includes reading and thinking, and also lunch, so it isn't "review wait" in the pull request sense (that needs the pull request strip). Gaps over a day are left out.

**Tests passing at done.** Of the turns that ran a test command, how many ended with the last one passing; turns that ran no test command are counted apart ("no tests run"), never as passes. A passing test is not a measure of quality, and the figure says "tests passed", nothing more. It reads Claude's own test commands; the Done gate (if you use it) is what checks them for you.

**Rework.** Three readings, shown apart and never added up: **files put back from a restore point** (counted at the moment you restore, and undoing a restore is a restore too, so it counts as another; older restores can't be found afterwards because restore points are deleted after 48 hours); **prompts starting "Not yet:"** (which the Before and after comparison writes when something wasn't right yet); and, from the project's git, **reverts** (a commit whose message starts "Revert": only that word is read, nothing from the message is kept) and **files changed again within a day** of the commit that last changed them. Each definition can be wrong, which is why every week can be opened.

A test command that Claude only started in the background is not counted either way: its result isn't known when the turn ends.

**"Not enough data" and trends.** A figure is shown only for a week with at least 5 items; otherwise the week says "not enough data" and how many there were. A trend sentence ("Latest week: longer than in the weeks before") appears only when 3 weeks each have enough and the latest of them is one of the last two weeks shown; it compares the latest week's median with the median of the earlier ones and says "about the same" within 20%. It never says better or worse, and there are no good or bad colours.

## Tips and limits

- When it is first turned on, and again after a restart, it reads CodeWorks' stored events of the last 30 days in the background, a few hundred at a time, so the section fills in as it goes and can take a while on a busy CodeWorks. That reading leaves out the results of tools other than shell commands, so working time taken from stored events can differ slightly from what is counted live. Anything older than 30 days is not known. It keeps small samples for 26 weeks: a kind of reading, a time, a number, and the id of the event it came from. No prompt, command, file or commit message is kept.
- Left out on purpose: CodeWorks' own test folder, helper sessions and Interview sessions. Rework from git isn't shown for a project whose history can't be read, and only the newest 3000 commits are read.
- The readings are per project, for the project the session was started in. A session working in an [own copy](help:own-copies) of a project counts for that project. Turning the feature off hides the section and stops counting; what was kept stays, and counting picks up again from the stored events when it is turned back on.
- Not built yet: a true pull request review wait (needs the pull request strip) and "card to Done" (the board has no time stamp for it).

## Related

- [To-do & plan window](help:todo)
- [Done gate](help:done-gate)
- [Before and after](help:before-after)
- [Features and switches](help:features)
