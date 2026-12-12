---
id: backups
title: Backups and Take everything with me
kind: feature
feature: backups
covers:
  - server/src/features/backups/
  - web/src/features/backups/
keywords: backups, backup, restore, restore drill, recovery password, restic, bucket, s3, copies, schedule, take everything with me, export, archive, download, end of term, keep my work
stamp: d07242ac6021
---
# Backups and Take everything with me

A project's database wiped the week it is due, or a server that goes away at the end of term: **Backups** copies the projects you pick and CodeWorks' own records, encrypted, to a place you own, on a schedule, and its **Restore drill** proves the newest copy really comes back. **Take everything with me** makes one archive of your work to keep. It is part of the Server features (Settings › Features).

## How to open it

Open **Settings › Features** and find **Backups** in the Server group. Its card is under the switch.

## Walkthrough

1. Under **Where the copies go**, type `s3:https://<host>/<bucket>` for a storage bucket you own (any S3-compatible service), or a folder on another drive such as `/mnt/backup/codeworks` (empty, or not there yet). Set **When** in plain words (`daily at 3am`, `every monday at 9`) and **Copies kept**, then press **Save**.
2. For a bucket, type its **access key** and **secret**. Press **Make the recovery password**. Write the password down somewhere safe; if the page reloads first, **Show the recovery password again** shows the same one. Type its last four characters and press **Confirm**. Nothing is backed up before you do, and after it the password is never shown again.
3. Backups now run on the schedule. Press **Back up now** for one straight away, and **Restore drill** to check that the newest copy comes back.
4. Under **Projects in a copy**, untick a project to leave it out. A copy needs at least one project, so the last ticked one can't be unticked (tick another first). Projects CodeWorks may not take are listed with why.
5. Press **Take everything with me** for one archive (a `.tar.gz` file named with this server's date) of the projects in a copy, their conversations and what CodeWorks kept about them, with a README. It downloads straight to your computer.

## What each part does

- **The recovery password** opens the copies. CodeWorks makes it at random (it is not your CodeWorks password) and keeps it in a private file on this server so the schedule can run; it never shows it again. **If you lose it, and the server goes away, nobody can open the copies**, CodeWorks included.
- **Last good backup** and **Restore drill last passed** give the dates, for the place set up now (setting up a new place starts them fresh). When a backup fails or a drill finds a problem, the card says why.
- **The top bar** shows a button only when a backup is late (more than six hours past its time) or the last drill failed.
- **The Restore drill** puts the newest copy into a throwaway folder on this server, counts its files against the copy's own list, checks CodeWorks' records in it, runs restic's own check on part of the stored data, and removes the throwaway folder (one left by a restart part-way through is cleared within a few minutes). It never touches a live project. It refuses, with a plain reason, when the disk is too full for it.
- **Take everything with me** holds `projects/` (each folder as it is, git history included), `conversations/` (Claude Code's own records of the conversations in those projects, sessions started in a subfolder of a project included, one conversation at a time and only those whose records say they ran inside the project (a conversation that can't be told apart is left out), the second Claude account's too; not those of sessions that worked in an own copy, which lives outside the project), `codeworks-records/` (work journal lines, saved moments and the like) and a `README.md` that lists them and gives the plain commands to read a backup with restic alone.

## Tips and limits

- **What a copy holds:** the projects you pick and a copy of CodeWorks' own records, including its activity record (what each session did), with the logins, the clipboard history and the stored keys and sign-in records taken out (only from the copy: your live records keep them). So a copy that is put back is missing those: the stored keys and sign-in records, and any saved value that reads like a key (for example the list tying sessions to their keys). Sessions started after the copy is put back get new keys; sessions that were running before must be restarted. If the records can't be cleaned that way, no copy is made and the card says why. The copy holds no search index: after a copy is put back, [Fleet search](help:fleet-search) builds its index again from the activity record. **Not yet:** connecting to a place that already holds copies (each setup starts a new, empty one), and database dumps (dump a database yourself into the project folder, or use the [Database window](help:database)), and the conversations (they are in Take everything with me).
- **Never in a copy or the archive:** Claude Code's sign-in, CodeWorks' password and keys, the browser's saved logins, folders outside your project list, a project reached through a link, or a locked folder. Links inside a project are kept as links (what they point to is not copied), and another drive mounted inside a project is left out.
- **A folder for the copies** is checked where it really is (links followed): never inside or above a project root, CodeWorks' own folders or the home folder, never a locked, system or network folder, and on another drive than your projects and CodeWorks' data, so one broken disk can't take both. If it can't be, use a bucket.
- **Old copies** are cleared to the number you keep, except after a copy with no projects in it, one with under half the files of the last good one, or one where some files could not be read (that copy is not counted as a good backup): then the older copies are kept and the card says why. After a copy with no projects or under half the files, they stay kept on every backup after it, not just the next one, until a copy is back to at least half those files or you press **The smaller copy is right** (for example after removing a project on purpose); the backup after that clears them again. A copy with unreadable files keeps the older copies only that once.
- **If an archive fails**, before it starts (a full disk, say) or partway (a file CodeWorks can't read), the download fails rather than ending as if whole, the CodeWorks page stays as it was, and the card shows why under **Last archive**. A download you cancel yourself stops the archive but isn't counted as a failure: **Last archive** keeps what it said before. A download that is refused (its link used up or too old, or not opened in your own browser) shows there too, with why.
- **The archive is not encrypted.** Project files (such as `.env`) and conversations can hold passwords and keys: keep it somewhere private.
- **A session runs as the same user as CodeWorks**, so a misled Claude session could reach the bucket's key. Turn on your bucket's versioning or object lock if it has them, so a deleted copy can be brought back.
- **Turning Backups off** stops a backup or Restore drill that is under way: restic is stopped, older copies are not cleared after it, and the card says it was stopped when you turn Backups on again.
- **restic** (an open-source backup program) must be on the server. When it isn't, the card says so; Take everything with me still works.
- A very large archive may take a long time to download; Backups to a bucket is the way for large projects.
- The copies stay where you put them: Delete project (in [Data and retention](help:retention)) doesn't remove them.

## Related

- [Data and retention](help:retention): how long CodeWorks keeps its records, and Delete project.
- [Changes window](help:changes): restore points, short-lived copies of a project's files.
- [Settings](help:settings): every other setting.
