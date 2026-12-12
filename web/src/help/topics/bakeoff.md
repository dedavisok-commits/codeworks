---
id: bakeoff
title: Bake-off window
kind: window
feature: bake-off
covers:
  - server/src/features/bake-off/
  - web/src/features/bake-off/
keywords: bake-off, bake off, try it several ways, two ways, three ways, compare models, opus vs sonnet, same task, lanes, judge command, npm test, land, best of n, side by side
stamp: dab9bfe3802d
---
# Bake-off window

A **bake-off** tries one task two or three ways at once and lets you compare the results before you keep one. Each way is a **lane**: an [own copy](help:own-copies) of the project with its own session, its own model and effort, and, if you want, one extra line such as "use the simplest approach". Every lane starts from the same commit with the same task. You read what each did side by side, run a test command in each copy, and **land** the one you pick.

It is part of the Engineering features (Settings › Features), on to start with. It needs [Own-copy sessions](help:own-copies) to be on.

## How to open it

Open a session's worksheet in the project, then **Add window › Bake-off**. A bake-off is always for the session's project (a session in an own copy counts as its project's).

## Walkthrough

1. Type **the task** once. It goes to every lane as its first message.
2. Pick each lane's **model** (from the list New session offers), its **effort**, and an **extra line** if you want one. Two lanes to start with; **Add a third lane** for three.
3. Type a **judge command** if the project has one (for example `npm test`). It is remembered for the project.
4. Press **Show what it will cost**. The box names the account every lane will start on (the one New session would pick now). It shows how full that account's 5-hour and weekly windows are and when they reset, as a time on the server's clock (with the day when it isn't today; left out when the reset time couldn't be read), and says so when the reading is old or missing, or when Fuel stop is holding new work on it. It also says that N lanes draw the windows about N times as fast as one session, and how many tokens past sessions in this project used on average, or "no estimate yet".
5. Press **Start N lanes** within about 10 minutes. The cost shown is good for one Start, for exactly those lanes and that account: after that, or a second press, look at the cost again. A Start that is refused (the project changed while the copies were made, for example) also uses it up, so the cost box goes and you press **Show what it will cost** again. CodeWorks makes one own copy per lane, all from the commit the project is on, and starts a session in each. Lanes are never coordinator sessions. Each lane shows in Home and the worksheet tabs like any session, so a question in a lane shows on Needs you.
6. When the lanes have stopped, read each card. Then press **Run "…" in every copy** to run the judge command, and **Land this one** on the lane you pick.


## What each part does

- **A lane's card** (for an older bake-off that has landed, only its record: its numbers aren't worked out):
  - its model, effort and extra line;
  - its branch and its session's state in words: working, waiting on you, idle, finished, stopped or session ended;
  - commits, files not committed, files changed with lines added and removed since the start, how long it took, and the tokens it used;
  - the judge's result, with its last lines under **Last lines**.
  To read a lane's changes, open the Changes window's **Own copy** tab and pick its branch.
- **The judge:** CodeWorks runs the command in each lane's copy itself, one copy at a time, never the lane's session, so a lane can't say its tests passed without them running. It runs sealed off from the network, with only the copy and the system's programs in reach, a private home folder, no keys in its environment and up to 10 minutes per copy. The copy is read-only during the run, so the judge can't change what you land: a test that writes into the project folder (a cache, a coverage report) fails there; point such output at `/tmp`. It needs bubblewrap installed; without it, the result says the command couldn't run. Passed means the command ended with exit code 0. "tests passed" or "build failed" is added when its output says so. The output is masked before it is shown. A result run before the lane's latest commit (or with work not committed since) says it is for an older state: run it again. While the judge runs, pressing it again starts nothing and saves no new command. A run that is stopped part way (Bake-off turned off, or CodeWorks restarting) saves no result for the copy it was in: run it again.
- **Land this one:** merges that lane's commits into the branch the project folder has checked out (own copies' Merge). It is refused while any lane is still working or waiting on a question (a lane where **/clear** was typed counts by the conversation its pane runs now), while the judge runs, and once a lane has landed. A clash is undone at once, and the Own copy tab can ask the lane to settle it.
- **Keep:** marks a lane's copy as one you are keeping. The copy stays; nothing else happens.
- **Discard…:** removes the lane's copy the way the Own copy tab's Remove does. Work not committed is saved as a commit first, and the branch is kept unless everything on it is in the project. Files git ignores (a `.env`, a local database, build output) are not kept: the question before it names them, and they go with the folder.

## Tips and limits

- Nothing ranks the lanes or calls one best, and no AI call of its own is made. A passing judge means only that what is tested passed, so read the changes too. A lane can change its own copy's tests and test script, so a pass can come from a test the lane rewrote: look at what it changed in them.
- Starting and landing need Own-copy sessions on; while it is off, the window says so and those buttons are off.
- Lanes share the server's database and ports unless each copy has its own site ([Own site per copy](help:lanes)). Lanes that change the database can disturb each other, which is why the judge runs one copy at a time.
- The cost box can't know what a new task will cost; it gives the readings CodeWorks has.
- Start needs the cost you were shown: if the usage reading or the number of lanes changes, look at the cost again.
- Each lane uses an own copy, so the project must be able to have one (a git repository with a commit), and room for two or three more copies.

## Related

[Own-copy sessions](help:own-copies) · [Own site per copy](help:lanes) · [Changes window](help:changes)
