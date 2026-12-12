---
id: office-hours
title: I'm stuck (office-hours packet)
kind: feature
feature: office-hours
covers:
  - server/src/features/office-hours/
  - web/src/features/office-hours/
keywords: i'm stuck, stuck, office hours, office-hours packet, help request, ask for help, teacher, professor, forum, email, what I tried, error, failing test, prompts, copy, download, masked, education
stamp: 8208dc59b41d
---
# I'm stuck (office-hours packet)

Stuck for two hours on a failing test, with office hours tomorrow morning? Press **I'm stuck** and CodeWorks writes a short page of what happened in this session: your last prompts, the errors still open, the commands Claude tried, the files it changed and its commits, and where the project's git stands, with a box at the top for your own words. You read it, untick what you don't want in it, then copy it or download it and take it to office hours, an email or a forum post yourself. CodeWorks sends it nowhere. It is part of the **Education** features (Settings › Features).

It is a different thing from the **May be stuck** alert, which tells you a session looks hung. This is you saying you are stuck.

## How to open it

In a session's [Conversation window](help:conversation), press **I'm stuck** in its header.

## Walkthrough

1. Press **I'm stuck**. The dialog shows the page as it will be copied.
2. In **What are you stuck on?**, write what you are trying to do and what happens. It goes at the top of the page.
3. Under **What goes in the page**, untick any part you don't want; each shows how many items it has.
4. **Read the page.** Then press **Copy** (paste it where you ask for help) or **Download** (a Markdown file). While the page is being rebuilt after a change, Copy says **Updating…** and neither button works, so you never copy a page that still holds something you just unticked.

## What each part does

- **What I am stuck on**: your own words.
- **My last prompts**: the last five messages you sent this session (slash commands, and the messages CodeWorks typed for you on Handoff, left out), each cut to about 600 characters.
- **Errors still open**: test and build commands that failed and haven't passed since, and Claude stopping with an error. An error that passed later isn't listed.
- **What was tried (commands CodeWorks saw)**: the last 15 commands Claude and its helpers ran, one line each; a command that touched a file that can hold keys shows only as hidden.
- **Files changed** and **Commits**: what Claude's editing tools changed in the project (files outside it are left out, and a file whose name says it can hold keys shows only as hidden) and the commits its commands made.
- **Where the project is**: the git branch and how many files differ from the last commit. Left out for a project that has no git repository of its own (one inside a bigger repository).

## Tips and limits

- **Read it before you share it.** Anything that looks like a key or password is hidden line by line (a pasted `.env` file, a bearer token, a token in a web address's query), but masking works by patterns and can miss something, and your prompts may hold personal details. Untick or leave out what shouldn't go.
- **It shows only what CodeWorks saw**: your prompts and Claude's own steps in this session over the last week (times in your browser's time zone). Commands you typed in another terminal, or work in another program, aren't in it.
- **Nothing is stored or sent**: the page is made when you open the dialog and lives only there, on your clipboard or in your download. There is no send button and no channel to a teacher.
- The whole page is capped at 20,000 characters; when it is longer, its end is left out and the page says so.
- Not available for hidden sessions, automatic sessions nobody types in, or folders that aren't projects.

## Related

- [Conversation window](help:conversation): where the button is.
- [Catching up after time away](help:catch-up): the card that reads the same records.
- [Work journal and hand-in packet](help:work-journal): a lasting record of how the work was made.
