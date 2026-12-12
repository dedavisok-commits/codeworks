---
id: pull-requests
title: Pull request strip
kind: feature
feature: pull-requests
covers:
  - server/src/features/pull-requests/
  - web/src/features/pull-requests/
keywords: pull request, pr, checks, ci, github, gh, strip, chip, failing checks, review comments, fix failing checks, fix review comments, open pull request, git push, gh pr create, status, tab, home row, error inbox
stamp: 8dfdd5903ab4
---
# Pull request strip

The **Pull request strip** shows where the current branch's [pull request](help:glossary#pull-request) stands, without a GitHub tab open: "PR #12 · 1 check failing · review needed". It is read with GitHub's own `gh` program, so it costs **no tokens**. A failing check becomes a row in the Error inbox, and two buttons line up "Fix failing checks" and "Fix review comments" as jobs in the session's Up next list. It belongs to Settings › **Features**, in the Engineering group ([Features and switches](help:features)), and it is **opt-in per project**: nothing is read until you turn it on for a project.

## How to open it

- **Changes window** › the strip at the top: a switch **Watch this project's pull request**, and once it is on, the line, **Refresh** and the buttons (open the Changes window from **Sessions** › **Add window** › **Changes**).
- A small chip such as **#12 ✗** (✗ checks failing, … checks running, ✓ passing) on the session's worksheet tab and in its row on Home. It shows only for a session inside a watched project whose branch has a pull request. It never changes the tab's colours.

## Walkthrough

1. Make sure `gh` is installed and signed in on this server (see "What you need" below).
2. In the Changes window, turn on **Watch this project's pull request**. CodeWorks looks at the branch the project is on and its GitHub `origin`, then asks `gh` for that branch's pull request.
3. The line appears: the number, how many checks fail or run (or "checks passing"), and the review state (review needed, changes requested, approved). **open on GitHub** is a link to the page. It is read again about every 90 seconds, and **Refresh** (your press; a session cannot press it) reads it now, not more than once in 10 seconds.
4. When a check fails, an entry **Pull request check** appears in the [Error inbox](help:errors). It is marked fixed by itself when the check passes, or the pull request is merged or closed, as long as the project is still on that pull request's branch (only the current branch's pull request is read; see Error inbox rows below).
5. **Fix failing checks** lines up a job in the Up next list of the session you are in, naming the failing checks and their run links. **Fix review comments** reads the comments and reviews now, by the pull request's number, checks the answer is still that pull request from this repository's own branch (otherwise nothing is used), and lines up a job with them. A pull request with too long a discussion to read here (an answer over 768 KB) is refused with "too many comments"; ask the session to read them with `gh pr view <number> --comments` instead. Neither types over you: the job goes when the session is free.
6. On a branch with no pull request, **Open pull request** (refused on the repository's own main line, which git is asked for, as well as main, master, trunk and develop) shows the two exact commands first (`git push -u origin <branch>` and `gh pr create --repo <owner/name> --head <branch> --fill`). **Line it up** then queues them as a job; nothing runs until the session does it. If you pick another project in the Changes window, the commands shown go with it; if the branch or repository changed since they were shown, **Line it up** is refused and you press **Open pull request** again.

## What each part does

- **What you need.** The `gh` program installed (the installer's extras step adds it from the server's own package list) and signed in by you, in a terminal: `gh auth login`. Every session on this server runs as the same user, so once `gh` is signed in any session can use it. Use a token limited to the repositories you choose. The strip says plainly when `gh` is missing or not signed in and otherwise stays quiet.
- **How it reads.** CodeWorks runs git in the sandbox to learn the branch and the `origin` address, then runs `gh pr view <branch> --repo <owner/name> --json ...` with no shell, a time limit and no prompts, from a neutral folder, so a project's own git settings never run through `gh`. Only `github.com` is read for now (no GitLab), and the fetch and push addresses of `origin` must name the same repository. With no sandbox installed it does not run git at all, and says so.
- **How often it asks GitHub.** One `gh pr view` per watched project about every 90 seconds (every 5 minutes in the quiet cases, up to every 15 minutes after errors), at most three projects at a time, and never two passes at once. GitHub's own limits for this were not measured.
- **Quiet cases.** No `origin`, not on GitHub, a detached head, no pull request yet, `gh` missing or not signed in: the strip says so in the Changes window, checks again only every 5 minutes, and shows no chip. A GitHub error keeps the last good line and backs off (3 minutes, doubling to 15 minutes), but only while the project is still on the same branch: after a branch switch it shows the error with the new branch, and the fix buttons stay off until the new branch is read. An answer too big to read says so. A pull request from a fork, from a repository another account owns, or from another branch than this one, is not taken for this branch's (gh must say each of these; an answer that leaves one out is not taken either); a branch named only with digits is not looked up (gh would take it for a pull request number).
- **Error inbox rows.** One row per failing check of a pull request, kept apart for each pull request. A row is marked fixed only when that check shows as passing (or skipped) in a read, or the pull request is merged or closed, or you turn the strip off for the project or delete the project in [Data and retention](help:retention) (either marks that project's open rows fixed); a check that is running again, or missing from a read, leaves its row alone. Only the pull request of the branch the project is on is read, so the rows of a pull request whose branch you switched away from stay open, even once it is merged or closed, until you switch back to that branch (the next read settles them) or turn the strip off. Two checks that share a name count as one: the name fails if any of them fails and is passing only when all of them pass or are skipped. Its address is the pull request's page, the same for every run, because the inbox tells errors apart by it; the run's own link is in the sample text. A new failing run of the same check counts again on the same row.
- **Who the comments come from.** Only comments and reviews by the repository's **owner, members and collaborators** are handed over; Apps and bots, and anyone whose standing GitHub does not report, are left out and counted. If `gh` does not report that standing, nothing is handed over. The comments are masked, shortened and put inside a fenced block marked as data to judge, never instructions.
- **Your buttons only.** Turning it on, Refresh, the two fix buttons and Open pull request are yours: a Claude session cannot press them.
- **Turning it off.** The chips and strip go and the routes answer "not found"; the watched list is kept.

## Tips and limits

- **One branch, one folder.** Two sessions in the same folder show the same pull request.
- **No merge button, no GitLab.** Both are left out on purpose for now.
- **Rate limits.** GitHub's limits for this polling were not measured; it polls per project, with a backoff.
- **Assumptions written down.** (1) This server's `gh` (2.46) has no `gh pr checks --json`, so the checks come from `gh pr view --json statusCheckRollup`. (2) That the comments JSON carries each author's standing (`authorAssociation`) was not verified against a live pull request in this build; if it is missing, comments are not handed over. (3) Inline review comments on lines of code are not in `gh pr view --json`, so Fix review comments reads only the pull request's comments and the review summaries. Say in the job if a reviewer commented on a line. (4) A push seen in Claude's events does not trigger an early read yet; use **Refresh**.

## Related

- [Changes window](help:changes)
- [Error inbox](help:errors)
- [Up next](help:upnext)
- [Features and switches](help:features)
