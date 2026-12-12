---
id: own-copies
title: Own-copy sessions
kind: feature
feature: own-copies
covers:
  - server/src/features/own-copies/
  - web/src/features/own-copies/
keywords: own copy, own copies, worktree, git worktree, branch, parallel sessions, two sessions, same project, apart, merge, remove copy, keep branch, cw-kept, copies folder, separate checkout, isolate
stamp: 7cd1061e585a
---
# Own-copy sessions

Two sessions working in one project can overwrite each other's edits, or sweep each other's unfinished work into a commit ([Two sessions in one folder](help:same-folder)). An **own copy** keeps them apart: the new session works in a second checkout of the project, a [git worktree](help:glossary#worktree), on a branch of its own. When it is done, you merge its commits into the project from the Changes window, or remove the copy.

It is part of the Engineering features (Settings › Features), on to start with.

## How to open it

- **To start a session in an own copy:** Home › **New session**, pick the project, tick **Work in its own copy (a git worktree on its own branch)**, then **Start session**. The two-sessions warning in that dialog points to it too when another session already runs in the project.
- **To look at, merge or remove a copy:** open the session's [Changes window](help:changes) and pick the **Own copy** tab. A Changes window of any session in the project lists the project's copies there.

## Walkthrough

1. **Tick Work in its own copy** in New session. The line under it says whether this project can have one, or why not (see Tips and limits).
2. **Start the session.** CodeWorks makes the copy first: a folder `copy-1` (the next free number) in CodeWorks' own copies folder, outside the project, on the new branch `cw/copy-1`, started from the commit the project is on now, so commits you haven't pushed are in it. Then the session starts there (in the same folder of the copy, when you picked a folder inside the project) and is told that it works in its own copy, on that branch, and must commit its work there.
3. **See which sessions are in a copy:** the worksheet tab shows `· cw/copy-1` after the session's name, and Home's session row shows **own copy · cw/copy-1**.
4. **Follow its work:** the session's Changes window shows the copy's files (its project dropdown names it "own copy cw/copy-1"), and the **Own copy** tab compares the copy with where it started, commits and uncommitted work together. Click a file for both versions side by side: where the copy started on the left, the copy now on the right.
5. **Merge into the project:** press **Merge into the project** on the Own copy tab and confirm. CodeWorks merges the copy's branch into the branch the project folder has checked out, with a merge commit "Merge own copy copy-1 (cw/copy-1) into main". Only commits are merged. When other sessions run in the project itself, the confirm names them: the merge changes their files under them.
6. **If the merge clashes** (both sides changed the same lines), CodeWorks undoes it at once: the project is exactly as it was, and the tab names the files that clashed. (If git can't undo it, CodeWorks says so: the project folder is then in the middle of a merge, and `git merge --abort` there puts it back.) **Ask the copy's session to settle it (Up next)…** shows the message first, then lines it up in that session's [Up next](help:upnext): bring the project's branch into the copy, settle each clash, test, commit. Then press Merge again.
7. **Remove the copy** when you are done: **Remove the copy…** first shows exactly what will happen, and nothing goes until you press **Remove the copy** in that box.

## What each part does

- **Work in its own copy** (New session): off, with the reason, when the project can't have one, or when **Coordinator** is ticked (a coordinator's coder works in the project itself).
- **The copy's folder:** in CodeWorks' own copies folder, one folder per project, then one per copy, open only to your own user.
  It is `codeworks-copies` in your home folder.
  Outside the project on purpose: inside it, the project's own test runners, type checks and linters would pick the copy up, a web server could serve it, and Claude would read the project's CLAUDE.md twice. CodeWorks opens a copy's folder only when it is one it made and recorded, still a real folder at the same place, and still a checkout of the project's repository; anything else there is refused. Your own checkout is never touched by making a copy, and nothing in your repository's settings or `.gitignore` is changed.
- **Nothing your repository names is run.** A repository's settings are shared by every checkout, and can name programs git runs on files (filters, merge drivers, signing). Whenever CodeWorks makes, reads, merges or removes a copy, every such program is switched off, signatures are neither made nor checked, and hooks never run. So a project whose settings name a merge program of its own (a merge driver) always shows a clash on those files when you merge here; merge it in the terminal instead. A project that keeps files with Git LFS can't have own copies, since LFS's own program would have to run.
- **The copy's step checklist** is in the copy's own `.codeworks` folder, with a `.gitignore` there that keeps it out of the copy's commits, so a merge never brings it into the project.
- **Own copy tab:** pick a copy in the dropdown (the session's own is marked "this session's"). The line under it says its folder, branch, how many commits it has since it was made (and, when that differs, how many of them aren't in the project yet, or "all in the project"), files not committed yet, and which session runs in it. **⟳ Refresh** reads it all again.
- **Merge into the project** is off until the copy has a commit that isn't in the project's checked-out branch yet; its confirm counts only those commits. It is refused, in plain words, while the copy has files not committed (ask its session to commit), while the project folder has changes not committed to files git tracks (commit or put them aside first), or while the project folder isn't on a branch. "Nothing to merge" means everything on the copy's branch is already in the project.
- **Remove the copy…** says, before anything happens:
  - the copy's folder is removed, through git (`git worktree remove`);
  - files not committed in the copy are first saved as a commit on its branch;
  - its branch is kept, renamed `cw-kept/<name>`, when it has commits that aren't in the project, so nothing committed is lost; when everything on it is already in the project, the branch goes too;
  - files git ignores in the copy (installed packages, build output) go with the folder and are not kept, listed by name.

  - the copy's own `.codeworks` folder (the session's step checklist, and files sent to it) goes with it.

  It is refused while a session still runs in the copy: end that session first. If git can't say which files aren't committed (its status fails or takes too long), Remove stops with git's error and nothing is removed; the automatic tidy-up of a Claude session's empty copy leaves such a copy alone too. If anything in the box changed between showing it and pressing Remove (which files aren't committed, which are ignored, the branch), nothing is removed and you are asked to look again.
- Merge and Remove work only from your own browser: no Claude session can press them.

## Tips and limits

- **Files only.** A copy separates the project's files. Ports, databases and other services are still shared with the project and its other sessions. Each copy is a fresh checkout too: installed packages (`node_modules` and the like) are not in it until the session installs them.
- **When a project can't have one:** it must be a git repository with at least one commit, and the project folder must be the top of that repository (not a folder inside a bigger one). A folder that is a copy, or another worktree, can't have copies of its own. At most 20 copies per project; of them, at most 3 that Claude sessions asked for (a helper's start). A copy a Claude session asked for that holds nothing new (no commit, nothing uncommitted) and has no session running in it is taken back the next time a copy of the project is made (one whose session is still starting is left alone); one that holds work stays, listed in the Own copy tab as "made for a Claude session". A copy git made but CodeWorks never wrote down (CodeWorks restarted in the middle of making it) is found at that same moment: taken back only if it holds nothing at all and its branch is already in the project's commit (nothing is uncommitted, no file is hidden from git's view with assume-unchanged or skip-worktree, the project has no submodule whose folder could hold files, and there are no ignored files such as a `.env`, `node_modules` or a local database, which taking it back would delete), otherwise added to the Own copy tab so you can merge or remove it.
- Folder sessions (outside every project) don't get own copies.
- A session that ends (the End button, or Claude exiting) leaves its copy as it is. Resume it in the copy, or open its Changes window, to carry on; remove the copy when you are done with it. The copies of a project and their branches are in git, so they stay when this feature is turned off.
- To bring back a removed copy's work: its branch `cw-kept/<name>` is in the project's repository (`git worktree add <folder> cw-kept/<name>`, or ask Claude).
- Approvals a session saves ("don't ask again") in the project apply in its copies too, and a tracked `PLAN.md` edited in a copy differs from the Plan window's until the merge.

## Related

- [Two sessions in one folder](help:same-folder)
- [Changes window](help:changes)
- [New session](help:new-session)
- [Up next window](help:upnext)
