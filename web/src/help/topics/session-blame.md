---
id: session-blame
title: Which session made this? (Session blame)
kind: feature
feature: session-blame
covers:
  - server/src/features/session-blame/
  - web/src/features/session-blame/
keywords: session blame, blame, which session, who wrote this, who made this commit, why, git blame, commit, line, prompt, amend, rebase, squash, rewritten, saved moments, forget, 180 days, changes window
stamp: df0e047e6a82
---
# Which session made this? (Session blame)

Find a strange line in a file weeks later and ask why it is there: the **Which session?** tab says which session made the commit it came from, what that session was asked, and the steps it took just before. Plain `git blame` names only a commit and an author; this adds the session and the reason. It is part of the Engineering features (Settings › Features), and **off to start with**: it keeps short copies of prompts on its own, so you turn it on knowingly. It can only answer for commits made after it was turned on.

## How to open it

Open a session's [Changes window](help:changes) and pick the **Which session?** tab.

## Walkthrough

1. Turn **Session blame** on in Settings › Features. From then on, each time a session's own step makes a git commit, CodeWorks saves a short, masked copy of that moment.
2. In the Changes window, pick **Which session?**. The project's recent commits are listed.
3. Press **Which session?** beside a commit. Or type a file (as its path in the project, such as `src/billing.js`) and a line number, and press **Which session wrote this line?**: CodeWorks runs `git blame` for that line to find its commit first.
4. The answer says how sure it is, the session and when, what it was asked (the prompt that opened that turn), its last steps before the commit, and whether that moment is still in Claude Code's own log of the session ("your message 3 of 7": open a [Replay window](help:replay) on that session to see it) or only in CodeWorks' saved copy. When the log is still there but that moment can't be placed in it (its time wasn't saved, or it is older than what the log still holds), it says so and points you to Replay.

## What each part does

- **Made by this session**: the session's own git step made this commit, and git confirms it (the hash is the commit's, its message is the one printed, and it was made during that turn). A commit line that was only printed (by `git log`, say) never counts. This is the only exact answer.
- **Rewritten from a commit this session made**: the commit was amended from one the session made (git's own record of where the current branch has been, HEAD's reflog, says so; only HEAD's is read).
- **Probably this session**: exactly one commit the session made has the same message and the same author time, and is no longer in the branch's history; a rebase or squash may have rewritten it. Treat it as a lead, not a fact.
- **No session known**: the commit was made outside a session's own steps (at a plain terminal, by a hook, elsewhere), before Session blame was on, or more than 180 days ago. It never names a nearby session instead.
- **Forget this project's saved moments…**: deletes every saved moment of this project, after you confirm. Only you can do it, from your own browser (the same check the Done gate uses).

## Tips and limits

- **What is kept, and for how long:** for each commit, its hash, branch and message, the prompt that opened that turn (up to about 1,500 characters) and the last five step labels, all masked when they are kept: text that looks like a key or password is hidden line by line, and a step that touched a file that can hold keys is kept only as "a step that touched a file that can hold keys or passwords (hidden)". Never a command's output or a file's contents. Kept 180 days, in CodeWorks' own database on this server, never in the project folder, and never sent anywhere.
- **The masking is a net against accidents, not a guarantee**: it works by patterns.
- **It says who and why, not that the change is right.** A session that wrote a line didn't necessarily understand it.
- **Nothing is kept** for sessions you hid, automatic sessions nobody types in, or folders that aren't projects.
- **No session can write an answer**: only CodeWorks itself saves a moment, from a session's own commit step.
- A line is looked up in the last commit (HEAD), never through the file as it is now: a line changed since then, or a file not committed yet, says "not committed yet". A big file is compared like any other (read only as far as that line), up to its first 64 MB: a line further in than that says it is too far into the file to compare, rather than calling it changed. A path that goes through a link isn't followed.
- **Nothing the project names is run**: git is run with the project's own filters, text converters, hooks and file monitor switched off, and without reading its attributes files.
- These copies live in the same store as the [work journal](help:work-journal)'s lines, kept apart: the journal never shows them, and its fingerprints don't cover them.

## Related

- [Changes window](help:changes): the project's changes, commits and restore points.
- [Replay window](help:replay): step through a session moment by moment.
- [Work journal and hand-in packet](help:work-journal): a fuller record of how the work was made.
