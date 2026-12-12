---
id: reset-starter
title: Reset to starter
kind: feature
feature: reset-starter
covers:
  - server/src/features/reset-starter/
  - web/src/features/reset-starter/
keywords: reset to starter, reset, starter, start over, start again, assignment, starter code, starting point, pinned point, mark current files as the starter, side folder, earlier attempt, teacher, course, education, allowReset, assignment.json
stamp: c22133abc43f
---
# Reset to starter

Puts a project's files back to where an assignment began, without deleting the folder and without asking the teacher. The [starter](help:glossary#starter) is a [restore point](help:glossary#restore-point) that is kept until you mark or remove it, unlike the others, which go after about 48 hours. Before anything is changed, your version of every file the reset overwrites or deletes is copied into a side folder, so the earlier attempt is kept. It is part of the Education features (Settings › Features › Education).

## How to open it

Open the **Changes** window, then its **Restore points** tab. The **Starter** row is at the top of the left side, above the list of points. It shows only while the Education features are on, and only for a project that can have restore points.

## Walkthrough

1. **Mark the starter** (once, when the assignment begins): press **Mark current files as the starter**. The files as they are now become the starter. This also switches restore points on for the project, so the row can say how many files differ from the starter.
2. Work as usual. The row says how many files differ from the starter now ("Same as now" when none do).
3. **To start over**, press **Reset to starter**. A box lists every file and what will happen to it: **put back to the starter**, **deleted** (new since the starter), **re-created from the starter**, or **left alone** with why. Your version of each file put back or deleted is kept in the side folder.
4. Press **Reset N files** to go ahead, or **Cancel**. Only the files in that box are touched; one that changed while the box was open is left alone and reported.
5. The bar under the row says how many files were reset, where your earlier versions went (for example `.codeworks/reset/2026-11-01_14-03-22`), and any file left alone or not reset, each with why.
6. **To undo the reset**, pick the newest point in the list, **Before a restore**, and press **Put back everything**: CodeWorks took it just before the reset.
7. **To mark a new starter**, press **Mark current files as the starter** again. It asks first, because the old starter goes.
8. **To remove the starter**, press **Remove the starter**. It asks first. Your files and the copies kept by earlier resets stay; the room the starter took in the restore points store is freed within about an hour.

## What each part does

- **The starter**: one per project, kept until it is marked again or removed (never removed after 48 hours, and never removed to make room in a full store; it still counts toward the store's size, so a full store says the starter is kept rather than freeing room). When the project folder is gone, moved or renamed, or is no longer a project, its starter is dropped 14 days after CodeWorks first notices; a folder back in place before then keeps it. It records the same files as every restore point, and is not in the ordinary list. **Put back** in the ordinary list never uses it: only Reset to starter does, so a reset always keeps a copy first.
- **The side folder**: `.codeworks/reset/<date and time>/` in the project, one per reset, holding your earlier version of each file the reset put back or deleted, at the same path (a link is kept as a link). It is private to your account. When the project has its own `.git` folder, CodeWorks also adds `/.codeworks/reset/` to its `.git/info/exclude`, a local file git never commits, so a later "commit everything" doesn't commit the copies; no tracked file changes. (A project without one gets nothing there: commit the side folder yourself only if you mean to.) The row shows how much the side folders take: delete old ones yourself when you no longer need them.
- **The assignment's setting**: for a project made by [Course kit](help:course-kit)'s Get assignment, the course's `assignment.json` can say `"allowReset": false`. CodeWorks keeps that in its own record when the project is made, so editing the project's copy of the file changes nothing. The row then says "Your teacher has turned resetting off for this assignment" and shows no Reset, Mark or Remove button. For any other project the line `"allowReset": false` in the project's own `.codeworks/assignment.json` still turns the buttons off, and that file can be edited by you or by a Claude session working in the project.
- **Only you.** Marking the starter, removing it and **Reset to starter** work only from your own browser, like the Rewind tab's Put back: they need proof that the call came from it, your signed-in login and its token, through Apache (the program holding the other end of the connection must be Apache's own, which a Claude session's programs are not, whatever headers they add), carrying Apache's stamp for one of your devices. On a clean server the Cloudflare Access pass stands for Apache. Anything else, a Claude session's programs included, is refused and nothing changes, and so is a call it cannot tell. A session that can use sudo, or run code as www-data (for example a PHP page in a site Apache serves from a folder it can write), can get past it; this closes the way a session could act as you with only its own programs.

## Assumptions

Built before the Course kit, on these written assumptions:

- A project with no course allows resetting: on your own project there is no teacher.
- The teacher's choice is the course's `allowReset` (default true), kept in CodeWorks' own record when "Get assignment" makes the project, and read from there, never from the project's copy. Without a course, the project's own `.codeworks/assignment.json` line still works, and anyone who can change the project's files can change it.
- Course kit marks the starter itself when "Get assignment" makes the project (the files as the assignment began, including its tests and CLAUDE.md). That starter is the teacher's starting point: you can reset to it, but the row hides Mark and Remove for it, and the routes refuse them. If Get assignment could not mark it (a full restore points store, or a starter bigger than the new-files limit), the row offers **Mark current files as the starter** once, so the project can still get one; once marked, it is fixed the same way. Without a course, you mark it by hand.

## Tips and limits

- **Not a clean slate.** Files restore points never record are never changed or deleted by a reset: files the project's `.gitignore` leaves out, `.codeworks` and `node_modules` folders, the cache folders at the top, files over 5 MB, and git repositories inside the project. If an ignored file is breaking the build, a reset won't remove it.
- **Your git history is not touched.** Your commits stay; after a reset, git shows the starter as a change against your last commit.
- **A file changed into a folder**: the folder's files are copied aside and deleted, and the folder is reported as changed meanwhile; press Reset to starter again to put the starter's file back.
- **A moved or renamed project folder leaves its starter behind** (restore points are kept by the folder's path), and that starter is dropped after 14 days. Mark the starter again in the new place.
- **Not proof, and not a lock.** The side folder is on your own server, where you can change anything, so it keeps the earlier attempt for you and for anything you choose to hand in; it is not evidence for a teacher. The assignment's setting is likewise a clear rule, not a lock: the file can be edited, and files can still be copied by hand.
- Works in both editions.

## Related

- [Changes window](help:changes) (the Restore points tab)
- [Features](help:features)
