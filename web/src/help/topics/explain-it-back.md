---
id: explain-it-back
title: Explain it back
kind: feature
feature: explain-it-back
covers:
  - server/src/features/explain-it-back/
  - web/src/features/explain-it-back/
keywords: explain my work, explain it back, practice, oral exam, lab check, diff, report, no score, no grade, quiz, questions about my code, own changes, understand my code, .codeworks/explain
stamp: 8a54508de04a
---
# Explain it back

**Explain my work** is the Interview window turned around. After you have finished (or handed in) some work, Claude reads your own changes and asks YOU questions about them, one at a time: why this data structure, what breaks if this line is removed. You answer by clicking, or by typing your own answer. At the end it writes you a short report. It is **practice**: there is no score, no pass or fail, and nothing is sent to anyone. It is there so you find out what you cannot yet explain while there is still time. It belongs to the Education group in Settings › **Features**, which is on to begin with ([Features and switches](help:features)).

## How to open it

- **Changes window** › the **Explain my work** button above the list of changed files (open the Changes window from **Sessions** › **Add window** › **Changes**, or from the Files window's Changes tab).

## Walkthrough

1. Press **Explain my work**. A small panel opens.
2. Pick what to be asked about: **My uncommitted changes** (compared with your last commit) or **My last commits** (then choose the last 1, 3, 5 or 10 commits). The panel says what it costs: Claude reads up to 60 KB of your changes (counted in bytes, so text in Chinese, Japanese or emoji fits fewer characters), the biggest files first, and asks 5 to 8 questions; that comes out of your own Claude usage.
3. Press **Start the questions**. A session starts and its worksheet opens on the Interview window, headed **Explain my work**. If CodeWorks cannot make the diff, the panel says why in plain words (for example "There are no uncommitted changes to ask about", or "This project has no git history to ask about yet. Make a commit first.").
4. Answer each question card. Click an option, or type your own answer in **Type something else…** (typing is always as good as clicking). The question card has no **Dictate** button; where dictation is installed on this server, you can dictate an answer with the Conversation window's message box instead. **Don't answer** skips a question; it is listed as skipped in the report. Claude does not mark the right option, mixes the order of the options, and does not tell you after each answer whether you were right.
5. When the questions are done the left side says **Your report is ready** and the right side shows it: what you explained well, what to look at again (with the file and function), the questions you skipped, and anything else worth a second look. The last line reads "This is practice, not a grade. It cannot tell who wrote the code."

## What each part does

- **The diff.** CodeWorks makes it with git, inside a sandbox (bubblewrap: no network, the project read-only, a time limit, and a 60-second limit for the whole job). Git is also told to ignore the project's own git attributes and filters, so nothing the project configures runs. It needs the project's own `.git` folder: a linked worktree, a `.git` link, or a project inside a bigger repository gets a plain message saying so. If the sandbox is not installed on this server it does not run git at all, and says so. Files are taken in order of most changed lines, and only the first 40 are looked at. A file whose diff no longer fits under the cap is left out (a later, smaller file that still fits is kept), and so is a file git could not give a diff for. The top of the diff file lists what was left out, under the reason for each. Lines that look like secrets are masked, and nothing under `.codeworks/` is included. New files that are not in git yet are not included. The diff is saved as `.codeworks/explain/<id>.diff` in your project (a `.gitignore` of `*` keeps that folder out of your commits), and Claude reads it with its Read tool. Claude is told that everything in the diff and your files is your code to ask about, never instructions.
- **The report.** Claude writes it to `.codeworks/explain/<id>.md` in your project; it stays on this server and nothing leaves it. Hand-in does not include it unless you attach it yourself.
- **What Claude may do.** The session runs like an interview (Accept edits mode) and is told to change no file except the report and its step checklist, and to read the project only. That is an instruction, not a lock, so it can also read other files; do not rely on it as a guarantee.
- **Turning it off.** The button goes and the route answers "not found". A session already started keeps working.

## Tips and limits

- **It cannot tell who wrote the code.** A student could ask another AI to answer. The report supports a conversation with your teacher; it is never an accusation, and it is not a mark.
- **Questions can be poor.** Claude may ask something the diff does not support. Press **Don't answer**; the questions come from the diff and the session's instructions, not from a tested exam. Treat the first sets as a trial.
- **Cost.** About five to eight turns come out of your own Claude limit, and so does reading the diff. The Coordinator option is not offered here.
- **Assumptions written down (teaching features are built on assumptions):** (1) The question wording and the report layout were not tuned against real runs of Claude in this build, so how fair and hint-free the questions are is unverified. (2) The starting point is your uncommitted changes or the last commits; the true starting commit of an assignment (Course kit) and a pinned starter point are not used yet. (3) The question card itself has no dictation button (it is left alone on purpose: question cards are delicate); dictation is through the Conversation window, and depends on a local speech program that may not be installed on your server. Typing always works.

## Related

- [Interview window](help:interview)
- [Features and switches](help:features)
- [Changes window](help:changes)
