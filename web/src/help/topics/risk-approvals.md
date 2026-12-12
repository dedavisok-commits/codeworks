---
id: risk-approvals
title: Risk-tiered approvals
kind: feature
feature: risk-approvals
covers:
  - server/src/features/risk-approvals/
  - web/src/features/risk-approvals/
keywords: risk-tiered approvals, risky command, dangerous command, typed approval, type to approve, force-push, force push, git push -f, rm -rf, bulk delete, git reset --hard, deploy, publish, database change, drop table, no-verify, skip checks, hooks, overnight, auto mode, bypass, safety, held command
stamp: 42241ead02dc
---
# Risk-tiered approvals

Most of what Claude does is reading and editing files, and the session's Mode decides whether it asks first. A few kinds of shell command are worth a harder stop, because they are hard to undo: **deleting files in bulk or throwing away changes**, **force-pushing**, **changing a database**, **deploying or publishing**, and **skipping checks**. With this feature on, CodeWorks holds such a command before it runs, takes a [restore point](help:glossary#restore-point) of the project, and waits until you type a word to let it run. It works the same in every Mode, Bypass included, so a session left running overnight can't force-push or drop a table while nobody is watching. It is part of the Safety features (Settings › Features): on to begin with.

## How to open it

There is nothing to open. While a command waits, a card shows at the top of that session's **Conversation** window, and a **Risky command held** row shows in Home's Needs you list (a click opens the Conversation window). Turn it on or off, and pick the classes, in **Settings › Features › Safety › Risk-tiered approvals**.

## Walkthrough

1. **Turn it on** in Settings › Features. It reaches sessions started (or restarted) after that.
2. **Claude asks to run a risky command**, for example `git push -f origin main`. The command waits; Claude's terminal shows the hook running.
3. **The card** in the Conversation window says which class fired ("Force-pushing"), shows the **whole** command exactly as it will run in a box that scrolls (nothing is cut or masked, not even a key or password: the card is your own browser, and the command is never shown anywhere else unmasked; long runs of blank lines, spaces or tabs are shown as a marker such as ⟨120 blank lines⟩ or ⟨900 spaces⟩, so padding can't push the rest out of sight; the line count above the box is the command's own, every folded blank line counted), and says what happened to the restore point: taken just now, not taken because restore points are off for the project, or why it could not be taken.
4. **Type the word** the card shows (here `force-push`) in the box and press **Approve** (or Enter). When the command falls in several classes, type every word, in the order shown, with a space between (`force-push deploy`). The box starts empty every time, and Approve stays greyed out until the words match (capitals and extra spaces don't matter). The command then runs as it would have.
5. **Or press Refuse.** Claude is told you refused it and is asked not to try another way.
6. **Nobody answers** within the wait (20 minutes until you change it): the command is refused by itself, and Claude is told nobody approved it in time.

## What each part does

- **The classes** (each but the last can be switched off in its card in Settings › Features):
  - **Deleting files in bulk or throwing away changes**: `rm -r`, `rm` with an unquoted `*`, `find -delete` (and whatever `find -exec` runs), `git clean -f`, `git reset --hard`, `git checkout -- .`, `git checkout <commit> -- <paths>`, `git restore .`, `git branch -D` or `-f`, `git update-ref -d`, `git filter-branch`, `git stash drop` or `clear`, `rsync --delete`, `shred`, making a file system. Word: `delete`.
  - **Force-pushing**: `git push` with `-f`, `--force` (or git's shortened `--forc`), `--force-with-lease`, `--mirror`, `--delete`, or a `+branch` or `:branch` refspec. Word: `force-push`.
  - **Changing a database**: the same reading [Database restore points](help:db-restore) uses (migrations, and SQL that changes data given to `mariadb` or `mysql`), plus `psql -c` and `sqlite3` with such SQL, `dropdb` and `redis-cli flushall`. Word: `database`.
  - **Deploying or publishing**: a script or package script named deploy, release or publish (`./deploy.sh`, `npm run deploy`, `make deploy`), `npm publish`, `git push heroku`, and tools such as `firebase deploy`, `vercel --prod`, `kubectl apply`, `helm upgrade`, `terraform apply`, `docker push`. Word: `deploy`.
  - **Skipping checks**: `--no-verify` on any git command, `git commit -n`, `HUSKY=0`, and setting `core.hooksPath`. Word: `skip-checks`.
  - **Couldn't read it in full**: a command over 64 KB, one nested deeper than 8 levels (`bash -c` inside `eval` inside `$(...)`, `sudo` inside `sudo`...), shell text the reader gives up on, a shell reading its commands from a pipe or a file (`curl ... | bash`, `sh < steps.txt`), `parallel` reading its commands from its input, git settings given on the command line that can run anything (`git -c alias...`, `GIT_CONFIG_PARAMETERS`), and inline code for another language that calls the shell or deletes (`python -c` with `subprocess` or `shutil.rmtree`, `node -e` with `child_process`, `perl -e` with `system`). It is always held, whatever the switches say (it has no switch), because what it couldn't read might be anything. Word: `unreadable`.
  When a command falls in several classes, the card names them all and you type every word.
- **Looks through wrappers**: `sudo`, `env` (and the command line in `env -S '...'`), `timeout`, `xargs`, `setsid`, `flock`, `runuser`, `su -c`, `script -c`, `parallel ... :::`, `busybox`, `toybox`, `npx`, `bunx`, `pnpx`, `pnpm dlx`, `yarn dlx`, `npm exec`, `bash -c '...'`, a shell fed a here-document (`bash -s <<EOF`), `eval`, `ssh host '...'`, `docker exec`, `find -exec`, `$(...)` and chains with `&&`, `;` and `|`.
- **The restore point** is taken the moment the command is held, with the reason **Before a risky action** in the Changes window's Restore points tab. When nothing changed since the newest point, no new one is made and the card names that point instead (it already holds the files as they are). It covers the project's files only: a database change or a deploy is not undone by it (Database restore points keeps database copies).
- **What you approve is what you saw**: the approval is tied to the exact command the card showed (its fingerprint). A different command, even one character off, gets nothing from it, and needs its own card. **Approve** also stays greyed out until you have scrolled the command box to its end (a short command that fits needs no scrolling).
- **Commands it won't hold**: one it can't show you in full is refused at once, with the reason, instead of asking: over 32 KB, over 200 lines, or holding invisible or control characters (such as a right-to-left override, which makes text read one way and run another, a carriage return, zero-width characters, variation selectors or tag characters). Long runs of blank characters, Unicode spaces and fillers included, are shown as a marker such as ⟨40 blank characters⟩. Claude is told to run it in smaller pieces. The timeline, Needs you and the restore point's line get the command with keys and passwords masked.
- **Who can approve**: only you, from your own browser. The answer goes through a route that refuses calls from a Claude session's programs, so Claude typing the word into its own terminal, or running a command, approves nothing.
- **Shared with the New-package check**: the [New-package check](help:package-check) holds a command that adds a doubtful package on this same card, with its own lines saying what it found and its own word (`new-package`). Each feature answers only its own held commands, and turning one off leaves the other as it is.
- **Fails shut**: when CodeWorks doesn't answer, or the check can't finish, a command in a class that is on is refused with a plain reason, never let through. When the feature is off, or CodeWorks has not yet said which features are on, commands run as before.
- **The wait** (1 to 120 minutes, 20 at first) is set in the feature's card in Settings.
- **One session, a few at a time**: at most 3 of a session's commands wait at once (more are refused). A command whose session stops asking about it for a minute (interrupted, ended, or out of touch) is given up: its card goes, and it can't run from it.
- **The timeline**: each hold and its answer is a line on the session's timeline (Activity and Timeline & notes).

## What this does not catch

It is a net against slips, not a wall. It reads the text of each command Claude runs with its Bash tool, so it misses: a script with an ordinary name that does the same thing (`./tidy.sh` that runs `rm -rf`, or `source tidy.sh`), a program whose name is in a variable (`$RM -rf build`), inline code for another language that doesn't name a shell call or a delete, SQL that `sqlite3` or `psql` reads from a file or its input, a spelling not on its lists, commands run by other tools (an editor, a test runner, a git hook), and anything on [another box](help:other-boxes) (no bridge there, so nothing is held). `rm -d` (empty folders only) is left alone on purpose. A command too long, too deep or too unclear to read in full is held as **Couldn't read it in full**, never let through. It trusts whatever answers on CodeWorks' own port with the session's key: a program already on this server with the session's own rights could answer for it.

## Tips and limits

- **Applies to new sessions**: turning it on reaches sessions started after that; turning it off lets a command that is waiting go within about half a minute (its next look at CodeWorks hears the feature is off).
- **A held command keeps Claude waiting**: the session can't do anything else until you answer or the wait runs out.
- **A CodeWorks restart** forgets the held commands. A session whose command was waiting has it refused if CodeWorks is down when it looks (Claude may try it again), or gets a new card if CodeWorks is already back.
- **Before CodeWorks has answered** which features are on (the first moments of a session, or while CodeWorks is down at its start), every feature counts as off, this one included, so commands then run as before. That is the same for every bridge feature.
- Not tested with a real Claude Code in each Mode: the hold's behaviour comes from the bridge's tests and the hooks documentation.

## Related

- [Changes window](help:changes) (Restore points)
- [Database restore points](help:db-restore)
- [Needs you](help:waiting)
- [Features](help:features)
