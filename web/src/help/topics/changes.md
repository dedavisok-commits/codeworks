---
id: changes
title: Changes window
kind: window
covers:
  - web/src/panels/Files/index.tsx
  - server/src/routes/files.ts
  - server/src/services/gitops.ts
  - web/src/win/views/changes.tsx
  - web/src/panels/Files/RestorePoints.tsx
  - server/src/routes/restore.ts
  - server/src/services/restorePoints.ts
  - web/src/panels/Files/restoreWords.ts
slots: changes.tab, changes.banner, changes.diff, changes.commitAction, restore.section, restore.point
keywords: changes, diff, compare, restore points, restore point, starter, put back, undo a restore, take a point now, rollback for data, before and after, side by side, what changed, what did claude change, git, uncommitted, modified, added, deleted, renamed, untracked, staged, unstaged, commits, history, branch, refresh, review
screenshots: v2-files-diff.png, v2-changes-step-list.png, v2-changes-step-diff.png, v2-changes-step-commits.png
stamp: 4540a980697b
---
# Changes window

Shows what is different in this session's project since its last [git](help:glossary#git) [commit](help:glossary#commit) (git is the program that keeps each project's saved history; a commit is one saved point in it): every changed, new, deleted or renamed file, and, when you click one, its old and new versions side by side. The Commits tab lists the project's recent commits and what each one changed. The Restore points tab keeps copies of the project's files for 48 hours (another time can be picked in [Data and retention](help:retention)) and puts them back (see **Restore points** below).

![The Changes window showing index.php before and after, side by side](shot:v2-files-diff.png)

## How to open it

- The standard layout has one as the front tab of the Code group, in the middle of the third column. Sessions ribbon › **Layout** › **Reset to standard layout** puts that layout back. (**Classic 4 × 2** has it in the first column, under the Conversation.)
- To add one: Sessions ribbon › **Add window** › **Changes**. It appears floating in the middle; drag it by its orange header onto another window's edge to dock it.
- To turn a window you already have into this one: click the window's name at its top left (the name with ⌄) and pick **Changes**.
- It is the same window as Files, opened on its **Changes** tab. Its **Files** tab browses the project like the Files window does, but a file path clicked in the Terminal always opens in the Files window, never here.

## Walkthrough

1. **Open it.** It shows the session's project, on the **Changes (<n>)** tab, where n is how many files differ from the last commit (the tab says just **Changes** when none do).
2. **Read the list.** The letter in front of each file says what happened to it:
   - **M** changed (yellow)
   - **A** added and already staged for the next commit (green)
   - **?** new, and git doesn't know it yet (green)
   - **D** deleted (red)
   - **R** renamed, shown as "old name → new name"; **C** copied (both blue)

   Point at the letter for git's own codes, for example "index -, worktree M" (changed on disk, nothing staged).

   ![1: the Changes tab, with how many files differ; 2: the letter in front of each file (D deleted, M changed, R renamed, A added, ? new); 4: the Refresh button; 6: the project dropdown, with the branch dropdown beside it](shot:v2-changes-step-list.png)

3. **Click a file** to compare. The right side shows the two versions next to each other: before on the left, after on the right, with removed lines marked red on the left and added lines green on the right. The note above them says which two versions you are looking at. Usually it is "working tree vs index": the file on disk now, against what git last recorded for it (the last commit, unless something was [staged](help:glossary#staged) since). When the window is narrow, the two versions are shown in one column instead: the removed lines in red just above the added lines in green. Make the window wider to get them side by side again.

   ![3: the file you clicked, and the two versions on the right, side by side: before on the left (removed lines red), after on the right (added lines green); the note at the top right says which two versions these are](shot:v2-changes-step-diff.png)

4. **After Claude has changed more**, press **⟳ Refresh**. The list does not update by itself.
5. **Look back through history.** Click **Commits**: the newest 50 commits, each with its message and "short id · author · how long ago". Click a commit to list the files it changed; click one of those files to see what that commit did to it ("commit vs its parent"). Click the commit again to fold it.

   ![5: the Commits tab, the commit you clicked (its files are listed under it) and, below that, a file of it: click it to see what that commit did to it](shot:v2-changes-step-commits.png)

6. **Another project:** pick it in the first dropdown.

## What each part does

**Top bar**

- **Project** dropdown: whose changes are shown. It follows the session's project until you pick another one by hand. "Choose a project…" when none is picked.
  A session in its [own copy](help:own-copies) of the project shows the copy instead, listed as "<project>: own copy cw/<name>".
- **Branch** dropdown: the project's current [branch](help:glossary#branch) (a separate line of work in git), and the others; "remote: …" marks copies on a server. It is only for looking: "Branches (read-only here; switch branches in the terminal)". "no branches" means the folder isn't a git repository, or has no commits yet.
- **↑<n> ↓<n>**: how many commits this branch is ahead of and behind the server branch it tracks ("Compared with upstream"), as of the last time git talked to that server (a fetch, pull or push; CodeWorks doesn't fetch). Only shown when one of them isn't 0.
- **⟳ Refresh**: "Reload the tree, git state and the open file": the file list, the changes, and the diff you have open.

**Tabs**: **Files** (browse the project, see the Files window), **Changes (<n>)**, **Commits**, **Restore points** (see **Restore points** below).

**Above a diff**

- The file's path. A commit's short id comes first ("abc1234 · "), and a renamed file shows "old → new".
- **Unstaged** / **Staged**: only for a file that has both. Unstaged shows the edits on disk that aren't staged yet; Staged shows what is staged for the next commit.
- Which two versions: "working tree vs index" (the file on disk against git's recorded version), "staged vs HEAD" (what is staged, against the last commit), or "commit vs its parent" (one commit's change).
- Features can add a strip between this line and the diff, such as [Line comments on the diff](help:diff-comments): click a line number to comment on that line and send the comments to Claude.

**Messages**

- "Not a git repository" (Git changes appear here once the project is a repo.)
- "No uncommitted changes" (Files Claude or you edit will show up here.)
- "No commits" (Recent commits appear here.)
- "Loading…", "Loading diff…", "Binary file: no text diff.", "File too large to diff here."
- "Files and changes": what the right side says before you pick a file.
- An error bar at the top, closed with **×**.
- "This folder isn't a project": a [folder session](help:glossary#folder-session), working in a folder that isn't a CodeWorks project; pick a project in the dropdown to look at one of those instead.

## Restore points


Claude Code's own rewind only covers its own edits in one session. A [restore point](help:glossary#restore-point) is a copy of the project's files that CodeWorks keeps for you, whoever changed them: Claude, a helper, a command, another session or you.

**Switch them on** (once per project): open the **Restore points** tab and tick **Restore points for this project**. It says **On** once it is on. Untick it to stop taking new ones; the points already taken stay until they are about 48 hours old. While it is off, nothing is recorded: the list doesn't say how many files differ, and comparing a point with your files uses a throwaway copy that is removed straight after.

![The switch, Take a point now and the points taken, newest first](shot:v2-restore-points.png)

- Locked folders can't have them: the tab says why instead of showing the switch.



**When a point is taken**

- **Prompt**: each time you send a prompt to a session working in the project (typed anywhere: CodeWorks or a terminal), just before Claude starts on it. The point shows the prompt.
- **Step ticked**: each time a step of the session's step checklist is ticked. The point shows the step.
- **Taken by hand**: press **Take a point now**.
- **Before a restore**: taken by itself every time you put files back, so the restore can be undone.
- **Before a database change**: with Database restore points on, taken by itself before a migration or SQL that changes a declared database ([Database restore points](help:db-restore)).
- **Before a risky action**: with Risk-tiered approvals on, taken by itself when a session's command is held for your typed approval (a bulk delete, a force-push, a database change, a deploy or skipped checks); its line names the class and the command ([Risk-tiered approvals](help:risk-approvals)).
- If nothing changed since the newest point, no new one is taken.

**What is recorded**: the project's files, following the project's own `.gitignore`. Never recorded:

- files the project's `.gitignore` leaves out;
- `.codeworks` folders (CodeWorks' own files) and `node_modules` and `__pycache__` folders, anywhere in the project;
- the cache folders `.cache`, `.next`, `.nuxt`, `.gradle`, `.turbo`, `.parcel-cache`, `.pytest_cache`, `.venv` and `coverage` at the top of the project (one deeper down, like `docs/coverage`, is recorded);
- `dist`, `build` and `vendor` at the top of the project, when the project has no `.gitignore` (with one, the project's own rules decide);
- every file over 5 MB;
- a git repository inside the project (a folder with its own `.git`, including one that became a repository after earlier points recorded it): CodeWorks never looks inside it, and never puts anything back into it.

**Skipped points**: a point that would store over 200 MB of new or changed files is skipped, and so is one when the store is full (2 GB for one project, 10 GB for all of them together). The oldest half of that project's points are then removed to make room (with Database restore points on, database copies taken with a prompt go first, and points holding a copy taken by hand, before a restore, or one of the newest 3 before a database change are kept), at most once every 2 hours, and never to make room for putting files back: a restore on a full store is refused instead, and no point is removed. A point that fails is skipped too. The list shows each one greyed out, with why.

**Kept about 48 hours**: older points are removed by themselves, and the room they took is freed within about an hour after that.

**The starter** is the one exception: with the Education features on, the **Starter** row at the top of the tab keeps the files an assignment began with until you mark it again or remove it, and **Reset to starter** puts the project back to them, keeping a copy of your work first ([Reset to starter](help:reset-starter)). The starter isn't in the list of points, and Put back never uses it.

**Your git is never touched.** The points live in a folder of CodeWorks' own, not in the project: your branches, staging and commits stay exactly as they were.

**Put files back**

1. **Pick a point** in the list (newest at the top). Each shows when it was taken, why (Prompt, Step ticked, Taken by hand, Before a restore), the prompt or step, and how many files are different now ("Same as now" when none are). "Taken N s after the prompt" means CodeWorks was busy and the point started late: Claude may already have changed something before it was taken.
2. **Read the file list** on the right. **M changed since**: the file is different now; **D deleted since**: it was deleted after the point; **A new since**: it didn't exist at the point.
3. **Click a file** to compare it: the left side is the file at the point, the right side is the file now.
4. **Put back this file** puts back just that one. **Put back everything** puts back every file in the list.
5. A box lists every file and what will happen to it: **written back to how it was**, **re-created**, **deleted (it is new since then)**, or **left alone** with why. Press **Put back** to go ahead, or **Cancel**. Only the files in that box are touched: one that appears while the box is open is never deleted, and one that changed meanwhile is left alone and reported.
6. The bar at the top says how many files were put back, which were left alone, and any that couldn't be put back, each with why.

**Left alone, on purpose** (so a restore never destroys a copy no point holds):

- A file marked "deleted since" that is on disk now, but isn't recorded any more (your `.gitignore` leaves it out now, it grew past 5 MB, or it is inside another git repository), is never written over.
- A file marked "new since" that was already there at the point but wasn't recorded then (ignored then, over 5 MB then, or under the `dist`/`build`/`vendor` rule then) is never deleted, even if it was edited since. Each point keeps a list of what was on disk but not recorded, and that list decides. (Points taken before that list existed go by the file's times instead: a file not changed since the point is left alone.)
- Nothing inside a folder that is a git repository of its own now is written or deleted.

**Undo a restore**: press **Undo this restore** in that bar. It puts back the files that restore changed, as they were just before it, and nothing else (it asks first, the same way). The copy it uses is also in the list as **Before a restore**, for about 48 hours.

Putting files back never changes or deletes a file CodeWorks doesn't record (the list above). Empty folders left behind stay.

**Only you.** Putting files back (Undo this restore included) and the **Restore points for this project** switch work only from your own browser, like the Rewind tab's Put back: they need proof that the call came from it, your signed-in login and its token, through Apache (the program holding the other end of the connection must be Apache's own, which a Claude session's programs are not, whatever headers they add), carrying Apache's stamp for one of your devices. On a clean server the Cloudflare Access pass stands for Apache. Anything else, a Claude session's programs included, is refused and nothing changes, and so is a call it cannot tell. Taking a point and looking at the points are not limited. A session that can use sudo, or run code as www-data (for example a PHP page in a site Apache serves from a folder it can write), can get past it; this closes the way a session could act as you with only its own programs.

- On a big project the first point can take a few seconds. Claude never waits more than about a second for it: if it isn't done by then, Claude starts and the point finishes a moment later.
- Points can only be put back while the project folder itself is still there.
- A file that belongs to another user, or a path that now goes through a link, is never written; the bar lists it with why.

## Tips and limits

- While you are [presenting](help:projector) the **Project** list is locked to the session's own project and shows no other, and features' tabs and banners are left out unless they say they are safe for a projector.


- **It doesn't say who changed a file.** Everything uncommitted is listed, Claude's changes and yours together. To see Claude's edits one at a time, as it made them, use the Activity window and click an edit row: each one shows its own before and after.
- Neither the list nor an open diff updates by itself: press **⟳ Refresh**. (Clicking **Changes** again after looking at another tab reloads the list too, but not the diff you have open.)
- The Changes and Commits tabs only show. There is no stage, commit or discard there, and no branch switching (the Restore points tab is the one place that puts files back). Ask Claude ("commit this", "undo the change to index.php"), or use the Terminal window.
- A file that was renamed or moved shows as two rows, **D** for the old name and **?** for the new one, until the rename is staged (git mv stages it); only then does git show it as one **R** row.
- New files are listed one by one, so a new folder with many files makes a long list. That includes CodeWorks' own files under `.codeworks/` unless the project's `.gitignore` leaves them out.
- Binary files (such as images) and files over 2 MB show no comparison.
- If the project folder sits inside a bigger git repository, only the files inside the project folder are listed.
- The two sides of a diff can't be edited. To change the file, open it on the **Files** tab and use **Edit**.

## Related

- [Files window](help:files)
- [Activity window](help:activity)
- [Timeline & notes window](help:timeline)
- [Conversation window](help:conversation)
- [Windows in a worksheet](help:windows)
