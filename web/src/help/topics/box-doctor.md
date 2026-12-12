---
id: box-doctor
title: Box Doctor
kind: feature
feature: box-doctor
covers:
  - server/src/features/box-doctor/
  - web/src/features/box-doctor/
keywords: box doctor, server check, health check, doctor, what is wrong, hooks, disk full, tmux, claude version, chrome, tunnel, security updates, backups, support report, report, download, get help, diagnose
stamp: 3348175299c4
---
# Box Doctor

When sessions "stop working" it helps to know whether it is a full disk, a stopped service, a tunnel that is down or Claude's hooks. Box Doctor checks the server CodeWorks runs on, shows each check as a plain row with what to do, and lets you download the rows as a masked text file to hand to whoever helps you. It is a switch in [Settings](help:settings) › Features, in the **Server** group, on to start with.

## How to open it

It is a card in the System pane of the [Activity page](help:activity-page), under the other cards. Nothing is checked until you press **Check this server**.

## Walkthrough

1. Press **Check this server**. A summary says how many rows are broken or worth a look, and each check follows as a row: **Fine**, **Worth a look**, **Broken**, **Can't tell** or **Not used here**, with a sentence on what was found and **What to do**.
2. Read the broken rows first. Common ones: a full disk, a stopped service, hooks that CodeWorks can't hear (Reinstall in Settings), or a missing tmux.
3. Press **Check again** after you fix something. An answer is kept for ten seconds.
4. To ask for help, press **Download the report**: it is the rows you last checked. If it can't be made, the card says why. Send the file yourself, in your own mail program or chat. CodeWorks never sends it.

## What each part does

- **Claude's hooks:** whether CodeWorks can hear Claude: the hooks are in place and the keys match ([When CodeWorks can't hear Claude](help:hearing)).
- **Disk space:** each disk that is mounted (a backup folder whose disk isn't there is left out); worth a look from 85% full, broken from 95%, judged on the whole percent shown (94.6% shows as 95% and is broken).
- **tmux:** whether the program that keeps sessions alive is installed, and how many sessions CodeWorks lists (a number, never their names).
- **Claude Code:** the version CodeWorks last read (it reads it now and then; this check runs no command), and a note when it is newer than the one this CodeWorks was tested with. It is broken only when the claude program isn't on the server; if the version hasn't been read yet it reads "can't tell".
- **Chrome:** whether Chrome and the invisible screen it draws on are installed, for the Browser window.
- **Services:** the web server, the database, CodeWorks itself and Tailscale. One that is installed, set to start, and not running is broken; one installed but not enabled is only worth a look (you may have turned it off on purpose). A service that isn't installed is never a problem. A service set to run in a slice of its own is looked for there too, so it isn't reported as stopped while it runs; a user service isn't watched and is not reported.
- **Cloudflare tunnel:** on a server with a tunnel service, whether it runs. Otherwise it reads "Not used here".
- **Security updates:** from the note the system keeps; security updates waiting, or a restart waiting, are worth a look. Only the standard security updates Ubuntu lists are counted. The extended ones (ESM, which come with Ubuntu Pro) are left out, so a server waiting only on those reads as no security update waiting; run `pro security-status` there to see them. A server that keeps no such note reads "can't tell". Where apt or systemctl isn't there, the advice says "this server's package manager" or "service manager" instead.
- **Backups:** always "can't tell": backups can't be seen from inside the server. Ask whoever runs it.
- **The report:** only the rows (the check's name, word, sentence and what to do) and what is not checked. It holds no project names, session names, prompts, logs or files, and no paths other than the disks' mount points. It goes through the same masking as the Control page, and then a second check for anything shaped like a key or password; if one is left, the report is refused instead of made.

## Tips and limits

- **Fine means that one check passed**, not that the server is fine. The card lists what it does not check: whether the sites and databases work, anything outside the server, Claude sign-in and account matters, and what is inside any project.
- It reads files and what CodeWorks already knows; it runs no command and changes nothing.
- No support address is built in and no email is drafted: the file is yours to share.
- Turning the feature off hides the card and makes its addresses answer "not found".

## Related

- [Activity page](help:activity-page): where the card sits.
- [When CodeWorks can't hear Claude](help:hearing): the hooks row.
- [Settings](help:settings): the switch.
