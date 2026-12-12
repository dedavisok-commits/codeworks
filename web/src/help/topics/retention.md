---
id: retention
title: Data and retention, and Delete project
kind: feature
feature: retention
covers:
  - server/src/features/retention/
  - web/src/features/retention/
keywords: data and retention, retention, how long, keep, keeping time, delete project, erase, remove project, privacy, activity events, error inbox, clipboard history, restore points, transcripts, end of term, forget
stamp: dc939e0c04cf
---
# Data and retention, and Delete project

How long does CodeWorks keep what it records, and can it be deleted? **Data and retention** answers both: you pick how long CodeWorks keeps each of its own records, and **Delete project** removes what CodeWorks keeps about one project. CodeWorks doesn't remove project folders yet: it shows you what the folder holds, so you can remove it yourself. It is part of the Server features (Settings › Features) and is **on to start with**; its starting values are what CodeWorks always kept, so nothing changes until you change a number.

## How to open it

Open **Settings › Features** and find **Data and retention** in the Server group. Its card is under the switch.

## Walkthrough

1. Under **How long CodeWorks keeps its own records**, change a number and press **Save**:
   - **Activity events**: the record of what each session did (shown in Activity and Timeline, and read by [Fleet search](help:fleet-search)). 30 days to start with, from 1 day to 10 years.
   - **Fixed and ignored errors** in the [Error inbox](help:errors): 30 days to start with. Open errors always stay.
   - **Clipboard history**: the newest 50 items to start with (it keeps a count, not an age). Pinned items always stay.
   - **Restore points**: 48 hours to start with. A project's starter (Reset to starter) stays pinned whatever the number. Under 48 hours the card warns you: a change made in the evening may have no copy left the next morning.
   A number shorter than now shows a warning: older records go at the next clean-up (within six hours; the clipboard at your next copy) and can't be brought back.
2. To delete a project's records, pick it under **Delete project** and press **Show what would go**. The list shows each of CodeWorks' records of that project, with counts where they can be counted; the folder, its size and its git state (changes not committed, commits that are on no remote, or that its git state couldn't be read); and what this never removes.
3. Type the project's name and press **Delete the records**. Afterwards the card lists what was removed, and anything that couldn't be. A line in Activity says that the project was deleted, with the counts (never what the records held).
4. The **project folder** always stays. The card says "CodeWorks doesn't remove project folders yet: remove it yourself" and shows the folder's path in a box you can copy from. Look at the git line before you remove it yourself: "on no remote" means the folder may be the only copy, and nothing brings a removed folder back.

## What each part does

- **What goes**: CodeWorks' own records of the project: its activity events, its Error inbox entries, and each feature's records of it (such as the [work journal](help:work-journal)'s lines, saved commit moments, database copies, [copy sites](help:lanes) with their copy databases (taken away as Take away does: a full copy of each copy database is kept 48 hours, then deleted, and the preview says so), Fleet search's index and [Course kit](help:course-kit)'s hand-in files). One that fails to go is listed as not removed; the rest still go. Activity events and errors are kept by the folder's name: when another project has the same folder name they are kept, and the list says so.
- **The folder** line counts its files and their size without following links. "At least … (only part of it could be counted)" means it holds more than 200,000 files and folders, a part CodeWorks can't read, or another drive. The git line says how many changes aren't committed and how many commits are on no remote (on any of its branches and tags, a detached HEAD and the stash, not only the branch checked out; still counted when the branch checked out has no commit yet), or that its git state couldn't be read.
- **Back to the starting values** fills in what CodeWorks always kept; press Save to keep them.

## Tips and limits

- **Never removed by Delete project:** Claude Code's own records of the conversations (its transcripts: Claude Code's files, kept on its own schedule, which these periods don't change); the clipboard history (its items aren't tied to a project); restore points, except their database copies (the ordinary ones age out on their own; a starter stays pinned until the folder has been gone a while); backups, and copies elsewhere (a git remote, a download, another computer); and settings that name the folder (a hidden folder, a session name). The project's [own copies](help:own-copies) are git worktrees kept outside the project: CodeWorks forgets its record of them, and the list names each copy's folder so you can merge or remove it first, or remove it yourself afterwards with `git worktree remove`. If the project gets a new own copy later, the copies still there are listed again in the Own copy tab (one is taken back only when it holds nothing at all and its branch is already in the project's commit).
- **Nothing is removed while a session is running in the project** (or in one of its own copies): end it first. A session CodeWorks only hears from (one in a plain terminal) counts as running for 15 minutes after it was last heard from.
- **Only real projects:** a folder in your project list, reached by its own path (never through a link), and not a locked folder. Anything else is refused whole, and nothing is touched.
- **It is yours only:** only your own browser can see the list or delete; a Claude session can't.
- **Nothing rolls a delete back**: CodeWorks' records, once removed, are gone.
- **Turning the feature off** puts every period back to what CodeWorks always kept, at once, and hides this card. Your numbers are kept: turn it on again and they apply again.
- This gives you control over how long things are kept; it is not a legal certificate of any kind.

## Related

- [Settings](help:settings): every other setting.
- [Fleet search](help:fleet-search): searches the activity events as far back as they are kept.
- [Error inbox](help:errors): errors from logs, tests and builds.
