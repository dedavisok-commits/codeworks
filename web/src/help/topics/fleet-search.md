---
id: fleet-search
title: What Claude did (Fleet search)
kind: feature
feature: fleet-search
covers:
  - server/src/features/fleet-search/
  - web/src/features/fleet-search/
keywords: fleet search, what claude did, search, find a command, which session ran, which session touched, files touched, commands, mysqldump, config, steps, every session, 30 days, home
stamp: 580dc72f6563
---
# What Claude did (Fleet search)

Remember that some session once ran a database dump, or edited `config.php` last Tuesday, but not which one? The **What Claude did** card on Home finds the steps Claude took in every session: the commands it ran, the files it read or changed, what it searched for and the web pages it fetched, each with its session, project and time. It is part of the Sessions and cost features (Settings › Features) and is **on to start with**.

Home's **Sessions** card already finds conversations by the words in their title or messages. This card finds what Claude *did*, which those words often don't say.

## How to open it

Go to **Home**. The **What Claude did** card is in the left column, under the project list.

## Walkthrough

1. Type part of a command, file name or address in the box, 3 to 64 characters (for example `mysqldump` or `config.php`). Any piece of a word matches, in any case.
2. Pick what to look through if you want: **Kind of step** (commands, files read or changed, searches, web pages fetched, other tools), **Project**, and **How far back** (as far back as kept, the last 30 days, 7 days or day).
3. Press **Search** (or Enter). The steps found are listed newest first: what the step did, the session's name, its project and how long ago.
4. Press **Open** beside a step. A session that is still running opens in its worksheet. A past session is continued the way Home's Sessions list continues one: CodeWorks first asks if it is still running somewhere else, and names any other session working in that folder.

## What each part does

- **Include hidden sessions**: steps of sessions and folders you hid are left out and counted ("2 more in hidden sessions"); tick this to see them, marked "hidden".
- **still reading older steps (N to go)**: the first time it is turned on, Fleet search reads the steps CodeWorks already has, a little at a time so CodeWorks stays quick. N is the number of finished or failed steps still to read (other events in the record are not counted). Until it has caught up, older steps may be missing from the results.
- **(failed)**: the step ended with an error.

## Tips and limits

- **What is searched:** only CodeWorks' own record of the steps sessions took (the same record the [Activity page](help:activity-page) shows), cut down to the tool and what it acted on: the command and its description, the file or folder, the search pattern, the address or search words. **Not searched:** Claude's replies and your messages (use Home's Sessions search), what a command printed or a file held, the text a step wrote into a file, and a helper's instructions.
- **How far back:** up to the 100,000 most recent steps, as far back as CodeWorks keeps its activity record (30 days unless changed in [Data and retention](help:retention)). If the record is kept for less time than the choice you pick (say 7 days and you pick the last 30), the search simply goes as far back as kept. A step the record no longer has is never shown, and its copy in the search index goes at the next clean-up (every hour); past 100,000 steps the oldest go then too.
- **More matches than shown: narrow the search**: at most 100 steps are listed. Pick a kind of step, a project or a shorter time, or type more of the command or file name.
- **Also not searchable:** a step whose stored record was too big and was cut down when it was kept, a step with a field over 64,000 characters (it can't be checked for key files, so it is left out), and any single line over 1,000 characters (hidden whole by the masking).
- **What is never in it:** a step that names a file that can hold keys or passwords (a `.env` file, a `.key` file, a `.ssh` folder and the like), a step whose text still looks secret after masking, steps of sessions in a folder that isn't inside one of your projects, and steps of automatic sessions nobody types in. Everything kept is masked first: text that looks like a key or password is hidden line by line, and a web address loses its query and login part.
- **The masking is a net against accidents, not a guarantee**: it works by patterns, and a new kind of key it doesn't know could slip through. Turn Fleet search off in Settings › Features if that matters to you. Off stops the indexing and the search at once, but the steps already indexed stay, until they pass the activity record's keeping time and the hourly clean-up takes them. Turning it back on carries on from where it stopped: the steps that came in meanwhile are read then.
- **It is yours only.** The results hold every project's commands, so only your own browser can search; a Claude session can't read them.
- **No AI is used**: it is SQLite's own full-text search, on this server, and costs no tokens. The index is in CodeWorks' own database, never in a project folder.
- The planned Delete project will remove a project's steps from the index too. The planned Take everything with me will leave the index out: it is made again from CodeWorks' record, not something of the project's own.

## Related

- [Home](help:home): projects, sessions and their search.
- [Activity page](help:activity-page): every event as it happens.
- [Replay window](help:replay): step through one session moment by moment.
