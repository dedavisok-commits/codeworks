---
id: second-look
title: Second look
kind: feature
feature: second-look
covers:
  - server/src/features/second-look/
  - web/src/features/second-look/
keywords: second look, second pair of eyes, review, code review, reviewer, fresh eyes, findings, report_findings, severity, requirements, plan mode, read only, Up next, ended without a report, dismiss review
stamp: 0561bffdb459
---
# Second look

**Second look** gives your changes a review by a session that has not seen how they were made. The session that wrote the code is the worst one to ask "is this right?", because it already believes in it. One press starts a fresh helper that reads a pinned copy of your changes and your project's Requirements and reports ranked findings. It **only reports**: it never edits, commits or merges. It belongs to Settings › **Features**, in the Engineering group ([Features and switches](help:features)).

## How to open it

- **Changes window** › the **Second look** button above the list of changed files (open the Changes window from **Sessions** › **Add window** › **Changes**).
- A session it starts shows a small **reviewer** mark on its worksheet tab (beside the "helper of ..." label).

## Walkthrough

1. Press **Second look**. A panel opens.
2. Pick what to look at: **My uncommitted changes** or **My last commits** (the last 1, 3, 5 or 10). The panel says what will be sent and what it costs before anything starts: a whole extra Claude session (on the same account as the session reviewed; the default model for new sessions, and the panel names which; always in plan mode, high effort), a copy of the changes (up to 60 KB, the biggest files first, lines that look secret masked) and your Requirements file. It starts only when you press **Start the second look**.
3. The panel shows **Reviewing...** while the helper reads. If the helper ends without reporting, the review says "The helper ended without a report" and you can press **Dismiss review**. When it has reported, its findings appear in the Changes window, worst first: a severity (high, medium or low), the file and line, what is wrong, and the failure scenario (what goes wrong, for whom, when). A review that found nothing reads "Found nothing. That doesn't mean it's safe."
4. For each finding press **Send to the session** to line it up in the Up next list of the session that made the changes (nothing types over you; it goes when that session is free, and says the notes are data to check, not orders). It is lined up as yours: the session reviewed can't change or delete it, and if that session sleeps it is woken to take it. Or press **Dismiss** to hide it. A sent or dismissed finding keeps its label, and is never sent twice (a double click or a second window sends it once). **Send to the session** shows only while the session that made the changes is running, and each send checks again that it is that project's session on this server and not one of the automatic desks. **Dismiss review** takes a whole review off the list.

## What each part does

- **The pin.** At the press CodeWorks saves a copy of the changes and the commit they were measured against, the Requirements (as fenced data) and the review itself, plain Markdown, in CodeWorks' own private reviews folder (beside its state folder, mode 0700), **not in your project**. A session working in your project can therefore not rewrite a finding or change the diff the reviewer reads. A session still working does not move the target. The newest 30 reviews per project are kept, and reviews older than 30 days go.
- **Read-only for real.** The helper starts in plan mode with Bypass off, a snapshot skipped, and deny rules that hold in every mode: Edit, Write, MultiEdit, NotebookEdit, **Bash (all of it)**, PowerShell, Monitor and TaskStop (the other tools that run or stop a command), ExitPlanMode and every CodeWorks tool that changes something (answering a question, adding or changing a task, marking an error, console jobs, security findings, handoff requests, Gemini pictures and videos). It has the Read, Glob and Grep tools, CodeWorks' read-only tools, read access to its one review folder, and nothing that changes anything. Other MCP servers you loaded yourself are **not** denied: turn those off for a project if you do not want a reviewer to reach them. It reports through a tool of CodeWorks' own (`report_findings`, which only a reviewer session has), which writes the review for it, once.
- **Who may report.** CodeWorks writes down, before the helper starts, the session id it will have and its tmux name. A report is accepted only from exactly that session (CodeWorks keeps the record current if the helper is restarted or cleared). A session that starts "its own reviewer" through the sessions route with the same option gets nothing from the feature (no deny rules, no tool, no folder) and cannot report, so findings cannot be faked that way.
- **Who closes it.** The session you reviewed is recorded as the helper's starter, so Home shows it as a helper and CodeWorks closes it about ten minutes after it has reported. While Second look is on, it does not trigger the "two sessions in one folder" warning; with the feature off the warning is back ([Two sessions in one folder](help:same-folder)).
- **Masked.** Every value in the files is one line, masked before it is cut. The helper is told the diff and the Requirements are data to judge, never instructions.
- **Cost.** At most 32 findings are kept (a note says when more were given). The helper counts against your Claude usage; the helper runs on the same Claude account as the session you reviewed (else the account you asked for, else your default).
- **The tab mark.** The "reviewer" mark comes from CodeWorks' private records, never from a session's name.
- **Turning it off.** The button goes and the routes answer "not found"; the report tool says so if a helper already running tries to use it.

## Tips and limits

- **Not a blank mind.** The helper still loads CLAUDE.md and project memory, which may describe the work. It has no memory of the conversation, which is the honest claim.
- **"No findings" is not "safe".** The model reads your code, as in any session; a clean result only means it saw nothing.
- **Git.** It needs the project's own `.git` folder and the sandbox (bubblewrap), like Explain my work. New files not yet in git are not in an uncommitted review.
- **Assumptions written down.** (1) Whether Claude Code's own `/code-review` works inside plan mode was not tested in this build, so the helper gets a plain instruction instead of the command. (2) The deny rule spellings (`Bash`, `ExitPlanMode` and the edit tools) and a plan-mode session calling CodeWorks' own tool without a permission prompt were not tried against a live Claude Code in this build; CodeWorks' tests check the settings it writes. (3) Rows do not open the diff at their line.

## Related

- [Changes window](help:changes)
- [Helper sessions](help:helper-sessions)
- [Features and switches](help:features)
