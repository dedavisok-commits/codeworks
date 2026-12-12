---
id: catch-up
title: Catching up after time away
kind: feature
covers:
  - web/src/win/parts/catchUp.ts
  - web/src/win/parts/CatchUpCard.tsx
  - server/src/lib/catchUp.ts
  - server/src/services/catchUp.ts
  - server/src/routes/catchUp.ts
keywords: catch up, catch-up card, while you were away, away, came back, coming back, got it, since you looked, what happened, what did it do, overnight, morning, summary, steps ticked, files changed, commits, helpers ran, answers, errors, passed later, last looked
screenshots: v2-catchup-step-card.png, v2-catchup-step-files.png, v2-catchup-step-home.png
stamp: 5a2a3d27cfb4
---
# Catching up after time away

When you come back to a session after 15 minutes or more, a short card at the top of its Conversation window says what CodeWorks saw it do while you were away: the steps it ticked, the files it changed, its commits, the helpers that ran, Ask AI answers, errors, and what it is doing now. Home says the same in one line per session. Claude is never asked anything for it: CodeWorks builds it from what it already keeps (the same records the Timeline, Activity and To-do & plan windows use), so it costs no tokens and interrupts nothing.

## How to open it

- It comes to you: open a session's tab after being away from it for 15 minutes or more, and the card is at the top of its [Conversation window](help:conversation), just under the three meters.
- On [Home](help:home), under **Running now**, a session you last looked at 15 minutes or more ago that has done something since shows a line such as "Since you looked at 2:10 PM: 3 steps ticked · 5 files changed · 1 commit".

## Walkthrough

1. Leave a session working: go to another session's tab, to Home, to another program, or to bed.
2. Come back to its tab. If it was 15 minutes or more, the card shows at the top of its Conversation window, headed for example "While you were away · 2:10 PM to 4:35 PM (2 h 25 min)".

   ![2: the heading, with when you last looked and when you came back; 3: each part of the card (steps ticked, files changed, and the rest), with the "Now:" line at the bottom; 4: Got it](shot:v2-catchup-step-card.png)

3. Read down the card. Click **Show names** to see which files changed; **Hide names** folds them again.

   ![3: Show names, opened (it now says Hide names): each changed file, with its number of edits and the time of the last one](shot:v2-catchup-step-files.png)

4. Click **Got it** when you are done ("Fold this card away (it doesn't change anything in the session)"). It goes from every CodeWorks window of this browser. It only folds the card: nothing in the session changes.

## What each part does

- **The heading**: "While you were away · *from* to *back* (*how long*)": when you last looked at the tab, and when you came back.
- **Steps ticked**: each step of its [step checklist](help:todo) (or Claude's own to-do list) ticked meanwhile, as "Step 2: Build the route · 3:05 PM". Only the list it is on now; the time is when CodeWorks saw the tick, as in the To-do & plan window.
- **Files changed**: how many files Claude or its helpers changed with their edit tools (Write, Edit, MultiEdit, NotebookEdit). **Show names** lists them, relative to the session's folder, with the number of edits and the time of the last one ("src/route.ts · 2 edits, last 3:00 PM"). Its own step checklist is left out (ticking it shows under Steps ticked). A change made by a shell command (sed, git checkout and so on) isn't seen. Up to 200 names are listed, then "and *N* more".
- **Commits**: each commit the session's own git commands made (Claude's or a helper's), from the line git prints: the short hash, the message, the branch in brackets and the time. Commits CodeWorks itself makes aren't listed.
- **Helpers ran**: each [subagent](help:glossary#subagent) that ran in that time, with its type and task, as the To-do & plan window knows them: "general-purpose: Write the route tests · 3:10 PM to 3:18 PM", or "… · started 3:10 PM, still running".
- **Ask AI answers**: each answer Claude recorded for one of your [Ask AI](help:askclaude) questions, as "q2: Is the route done? · 3:40 PM". Read the answers themselves in the Ask AI window.
- **Errors**, in red:
  - "Test failed: …" and "Build or check failed: …": a test or build command of Claude's own that failed, by the same rule the [Error inbox](help:errors) uses (a command you stopped with Esc, a helper's run and other commands that just exit non-zero, like a search that finds nothing, don't count). The same error again counts up: "(2 times, last 3:30 PM)". When the same command ran again later and passed, the line turns back to the normal colour with a green "· passed later". When only a different command of the same kind passed afterwards (another or narrower test file, say), the line stays red and ends in grey "· a later test run passed" (or "· a later build or check passed"): that run doesn't show this error is fixed, so it still counts as not passed.
  - "Claude: …": Claude stopped with an error (an API error, for example) or exited unexpectedly.
- **Now**: what the session is doing right now, the same words as its [status line](help:status) ("Finished 4:30 PM", "Running: npm test · 6 min", "Waiting for your answer 12 min: …"). It keeps moving on while the card is open.
- A part with nothing in it isn't shown. When nothing at all happened, there is no card.
- "Couldn't get what happened while you were away: …" if CodeWorks couldn't put it together; **Got it** folds that too.

### Home's line

Under each session in **Running now** that CodeWorks runs: "Since you looked at *time*: …" with the counts of the same parts ("3 steps ticked · 5 files changed · 1 commit · 2 helpers ran · 1 Ask AI answer · 2 errors (1 not passed since)", or "…, all passed later"). It shows only for a session you last looked at 15 minutes or more ago, and only when something happened. It is asked again every minute while Home is open and CodeWorks is showing (not while it is minimised or behind another browser tab; it asks at once when CodeWorks shows again), and goes once you look at that session's tab. Each ask only reads what the session did since the last one, so a line covering days costs no more each minute than one covering minutes. The first ask after a long time away reads a little at a time, so the rest of CodeWorks never stalls while it does: when many sessions need reading at once, some lines come on the next ask, a minute later (a line already showing stays meanwhile).

![A: the line on Home under a session in Running now: "Since you looked at 11:29 AM: 2 steps ticked · 1 file changed" (the clock time is when you last looked, so it is different every time)](shot:v2-catchup-step-home.png)

## Tips and limits

- **What counts as looking at a tab**: its tab is in front on the Sessions page, CodeWorks is showing (not minimised or behind another browser tab), and you have moved the mouse or pressed a key in CodeWorks within the last 15 minutes. So a session left in front overnight still gets its card in the morning, from your last mouse move or key: it shows at your first mouse move or key after the quiet spell. Reading without touching anything for 15 minutes counts as away too, so the card may then repeat a little you saw. A mouse move or key in another CodeWorks window of this browser (an extra screen) counts too. Clicking into the page in a [Preview window](help:preview) counts, but the mouse moves and keys inside that page after the click don't reach CodeWorks: 15 minutes of working only inside it counts as away.
- **Coming back** is the moment you start looking at the tab again: clicking its tab, coming back to the Sessions page, bringing CodeWorks to the front, or your first mouse move or key after 15 quiet minutes.
- A session that ended while you were away (a clean /exit, say) still gets its card when you come back to its tab, as long as the tab is open; once its tab is closed, CodeWorks forgets it.
- A card you never fold with **Got it** stays, and the next time you come back after 15 minutes it stretches to cover both absences.
- Each device remembers its own "last looked" moments (in this browser), like the tabs' [finished-while-away marks](help:sessions). The CodeWorks windows of one browser share them, so **Got it** in one folds the card in the others. A session this device hasn't met before (one started while CodeWorks was closed) is taken as looked at from the moment it first shows; nothing before that is caught up on.
- Times on the card are your device's own; CodeWorks asks the server by how long ago each moment was, so a device whose clock is a little off still gets the right span.
- CodeWorks keeps its records for 30 days, so a card reaches back at most that far. A device that last looked at a session longer ago than that (a tablet left off for weeks) gets the last 30 days.

## Related

- [Finished work window](help:finished): its cards reuse this card's files, commits and errors, saved when a turn ends.
- [Conversation window](help:conversation)
- [The Home page](help:home)
- [Sessions and worksheet tabs](help:sessions)
- [Status & helpers window](help:status)
- [To-do & plan window](help:todo)
- [Ask AI window](help:askclaude)
- [Error inbox](help:errors)
