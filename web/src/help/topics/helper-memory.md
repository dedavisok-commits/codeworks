---
id: helper-memory
title: Helper memory
kind: feature
feature: helper-memory
covers:
  - server/src/features/helper-memory/
  - web/src/features/helper-memory/
keywords: helper memory, agent memory, subagent memory, agent-memory, private notes, helper notes, clear, holding area, memory folder, shared through git, every project, MEMORY.md longer, tracked files
stamp: 35915e6de89f
---
# Helper memory

A **Helper memory** block in the **Rules & memory** window, under the **Budget** block at the top of the right side. A helper (a subagent) can be set up to keep private notes between sessions, in a folder named after the helper. Those folders sit where no other window looks, so wrong or stale instructions can pile up there unseen. This block lists them, shows their notes, and lets you move a folder aside. It shows; it does not decide which notes are right. It costs no Claude usage.

## How to open it

- In the **Rules & memory** window, click **Helper memory**. It starts closed and reads nothing until you open it. **Read again** reads again.
- The switch is in Settings › **Features**, under **Engineering** (Helper memory). It starts on in both editions.

## Walkthrough

1. Open **Helper memory**. Each helper that has a notes folder is a card: its name, its reach, how many files, how big, and when it last changed. If there is none the block says so in one quiet line: helpers keep notes only when their definition asks for it.
2. Read the reach in brackets: **this project, shared through git** (`.claude/agent-memory`), **this project, kept out of git** (`.claude/agent-memory-local`), or **every project** (`~/.claude/agent-memory`). If you use a second Claude account, its own folder's `agent-memory` is listed too, marked with that account.
3. Press **Show notes** to read the folder's `.md` notes (one card per note). Press **Hide notes** to close them.
4. If a card says "MEMORY.md is longer than the part Claude loads", the helper only sees the first 200 lines or 25 KB of that index at the start of a session.
5. To move a folder aside, press **Clear**. A box lists what will move (the first 50 files and links, then how many more), counting links inside the folder, which move with it, says if the notes work in every project, and says if git tracks the files ("they will show up as deleted files in Changes"). Press **Move it to the holding area** to go ahead, or **Cancel**.

## What each part does

**The folders listed** are the three places Claude Code keeps helper memory (from its documentation today; the layout is Claude Code's and may change). Only a folder directly inside each of them is listed, found by listing it; a name with odd characters is skipped. A folder that is a link is listed as a link and never opened; links inside a folder are counted and never followed.

**"No helper with this name was found"** means no helper definition in this project's or your helpers folder has that name, so the folder may be left over. Helpers that come from add-ons are not looked at, so it can be wrong for them.

**Clear moves, it does not delete.** The folder goes into CodeWorks' own data folder (`helper-memory-held`) and is removed for good after 30 days. To undo it before then, copy the folder back by hand: the block shows where it came from and where it went, and says "name it *x* in *folder*" (the held copy's name has a time and codes in front of it; give it back the helper's own name). If CodeWorks could not remove the original completely, the block says the copy is safe and where the leftovers are. Clear works only on the listing you were shown: if anything in the folder changed since, nothing moves and you are told to look again. Only you can press it, from your browser; a session cannot. This is the first thing in the Rules & memory window that removes anything from where Claude reads it, so it asks first.

**The notes you see** are masked, and a note that looks like it holds a key or password is hidden behind one plain line. They are shown only to you, here, and are never sent to a session by this block. A note from an every-project helper may mention other projects; you are the one looking.

## Tips and limits

- Written down as assumptions: the three folder places and the 200 line / 25 KB limits come from Claude Code's documentation, not a running test. A missing place is not an error: the block just finds nothing there.
- Only `.md` notes at the top of a folder are shown, and only the first 100 of them (MEMORY.md first, then by name); past that a line says how many more were left out. Counting stops at 2,000 entries in a folder or four levels down and says so: a count past that is partial, and the check that stops Clear when something changed covers only what was counted. Over all folders at once, only so much is counted in one go; a folder left uncounted says so and has no Clear until the others are cleared or the block is read again.
- A MEMORY.md over about 100 KB is not read; it is simply shown as longer than Claude loads.
- Turning the feature off hides the block and stops its routes at once. Folders already moved aside stay in the holding area until their 30 days are up.
- "Delete project" removes that project's moved-aside folders too.

## Related

- [Rules & memory window](help:rules)
- [Rule budget](help:rule-budget)
- [Features and switches](help:features)
