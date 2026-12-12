---
id: finished
title: Finished work window
kind: window
feature: finished-work
covers:
  - server/src/features/finished-work/
  - web/src/features/finished-work/
keywords: finished work, finished, review debt, debt, queue, land, send back, park, not looked at, unreviewed, ready for review, what changed, not verified, morning, overnight, merge, own copy, oldest first
stamp: a453790d3bb3
---
# Finished work window

Run several sessions overnight and, in the morning, every tab shows a tick but nothing says which jobs changed code, which ran no tests, or which has waited longest. **Finished work** is one list for that: one **card** per finished job, across all your projects, oldest first. A card says what was asked, what changed, what ran, and what CodeWorks could not see verified. Three buttons deal with it: **Land**, **Send back** and **Park**. A number in the top bar, the **review debt**, counts the finished work nobody has looked at. It is part of the Sessions and cost features (Settings › Features), on by default, and it costs no tokens: CodeWorks builds each card from what it already stores, and asks Claude nothing.

## How to open it

- When finished work waits, the top bar shows **Finished** with how many; press it to open the window in the worksheet in front.
- On [Home](help:home), the **Finished work** card shows the same number with the oldest few jobs, and an **Open Finished work** button.
- Or add a **Finished work** window from Add window (it is also a tab of the ready-made **Inbox** group).

## What makes a card

- A turn that **changed a file or made a commit** opens a card when the session stops. A turn that only answered a question makes none: an answered question is not work.
- Later turns of the same session **join the same card** until you deal with it, so one job never becomes twelve cards. The card says how many turns it holds.
- CodeWorks only guesses that a job is over when a turn ends. If the session's checklist still has open steps, the card says so.
- CodeWorks' own test sessions and hidden sessions never make cards.

## Walkthrough

1. **Asked** is the first prompt of the job, and **Changed** the files and commits CodeWorks saw. **What Claude said at the end** opens the last reply.
2. **What CodeWorks could not see verified** lists plain checks, worded as what CodeWorks saw, never as a judgement of the work:
   - no test or build ran in the job, or none ran after the last edit;
   - the last test or build run reported a failure;
   - open rows in the [Error inbox](help:errors) for the project;
   - checklist steps still open;
   - changed files not committed yet.
   An empty list means nothing was on CodeWorks' list. It is not a promise that the work is right.
3. Cards are grouped by project, the project with the oldest card first.

## What each part does

- **Land** marks the card as looked at. Land, Send back and Park act on the job as the window showed it: if a later turn joined the card since, the press is refused ("This job changed since you looked") until you reload and look again.
  - If files are still not committed, it says so and offers **Ask Claude to commit** (it goes into the session's [Up next](help:upnext) list) or **Land anyway**.
  - That check needs the job's session: if the session is no longer listed in CodeWorks (and the job did not run in an own copy), CodeWorks no longer knows which folder it worked in, so Land marks the card as looked at without checking for uncommitted files, and the card's list shows no "changed files not committed yet" line either. Look in the project's folder (the [Changes](help:changes) window, or `git status`) before you land such a card.
  - If the job ran in an [own copy](help:own-copies), Land is the real merge: the copy's branch is merged into the project's branch. The copy must have everything committed, and the project folder must have no uncommitted changes. A clash is undone at once, listed, and the card stays open. The copy itself is left for the Changes window's Own copy tab. If Own-copy sessions is turned off, a job from a copy cannot be landed here. If the copy's folder is gone, the card is closed only when git says its branch is already in the project; otherwise Land says which branch is still unmerged and points to Changes › Own copy.
- **Send back…** takes a note you type and puts it in the session's Up next list, so it is never typed over a person. The card waits as "sent back" and out of the count for a day; when the session finishes again with changes, it opens again with the new turn, and if it never does, it counts again after the day. If the session has ended, a **Resume session** button appears: the note goes once it runs.
- **Park…** hides the card, and takes it out of the count, until the day you pick (tomorrow, in 3 days, next week or next month). When the day comes it counts again. **Count it again** brings it back at once.

Landed cards stay visible for 3 days under **Dealt with**, then are kept out of sight (90 days in all).

## How it fits with the other lists

Three lists, three meanings: [Needs you](help:waiting) is "Claude is blocked"; [Waiting On You](help:waitingonyou) is "only you can do this"; Finished work is "Claude is finished, and nobody has looked". Nothing from this window goes into Waiting On You. The old rows on Needs you that showed a session for 30 minutes after it finished a turn are gone: this window keeps them until somebody has looked.

## Tips and limits

- A project keeps at most 50 cards that are not dealt with; past that, new jobs there get no card until some are dealt with.
- The count is a number in the top bar. It never makes a sound, pops up, pushes to the phone or stops you starting new work.
- Only you can Land, Send back or Park; a Claude session cannot mark its own work looked at, and it cannot read the list.
- The summary on each card is saved when the turn ends, so a card still reads right after the session's events are gone or CodeWorks restarts.
- Keys and passwords are masked before a prompt or reply is kept. What a card quotes of a prompt is sent back to Claude only inside a marked data fence, as stored text and not as instructions.
- This first version does not show the Before and after view for the job (that view is kept in the browser, so CodeWorks cannot say whether you looked).
- Turning the feature off hides the window, the card on Home and the top bar number at once. Cards already kept wait for when it is turned on again.

## Related

- [Catching up after time away](help:catch-up): where a card's files, commits and errors come from.
- [Up next window](help:upnext): where a sent-back note and a commit request wait.
- [Own-copy sessions](help:own-copies): the merge behind Land for a job in its own copy.
- [Everything waiting on you](help:waiting) and [Waiting On You window](help:waitingonyou): the other two lists.
- [Window groups](help:window-groups): the Inbox group holds this window as a tab.
- [Glossary: Finished work](help:glossary#finished-work), [Glossary: Review debt](help:glossary#review-debt).
