<!--
The Plan board for this project, shown in CodeWorks' Plan window. Editing this file by hand is fine.
- Milestones: one "## " heading each under "# Milestones", in order; an optional line under it: _Due 2026-11-15_.
- Cards: one "## " heading each under "# Planned", "# Building" or "# Done", in order (the first is the most wanted).
  Right under the heading, one note line: _Added 2026-10-30 by Sam · about 2 hours · Milestone: First version_
  Then any links, one per line: "- Diagram: docs/diagrams/login.mmd", "- File: server/src/auth.ts", "- Session: cw-app-2".
  Then the details.
- Claude: when you start building a card, move its whole section under "# Building"; when it is built and tested, under
  "# Done". Change nothing else in it. Ideas live in .codeworks/ideas.md (the board's Idea column), not here.
- Earlier versions are kept in .codeworks/plan/history.
-->

# Milestones

## First version
_Due 2026-11-15_

A to-do list that works in one browser: add, tick off and delete tasks, and keep them after a reload.

## Sharing
_Due 2026-12-06_

Accounts, so a list follows you to another computer, and a list two people can share.

# Planned

## Due dates and reminders
_Added 2026-10-30 by Sam · about 3 hours · Milestone: Sharing_
- Diagram: docs/diagrams/reminders.mmd

A task can have a due date. Tasks due today show at the top, in red when they are late.

## Shared lists
_Added 2026-10-30 by Sam · about 4 hours · Milestone: Sharing_
- File: server/routes/lists.js

The owner of a list types a friend's email address; the friend sees the list and can tick tasks off.

# Building

## Sign in
_Added 2026-10-29 by Sam · about 3 hours · Milestone: Sharing_
- Diagram: docs/diagrams/login.mmd
- File: server/routes/auth.js
- Session: cw-todo-1

An email and a password (at least 8 characters). Passwords are stored hashed, never as typed.

# Done

## Add and delete tasks
_Added 2026-10-28 by Sam · about 2 hours · Milestone: First version_
- File: src/app.js
- File: src/index.html

A text box and an Add button; each task has a delete button.

## Keep tasks after a reload
_Added 2026-10-28 by Sam · about 1 hour · Milestone: First version_
- File: src/storage.js

Tasks are saved in the browser (localStorage) every time the list changes.

## Tick tasks off
_Added 2026-10-28 by Sam · about 1 hour · Milestone: First version_
- File: src/app.js

A checkbox on each task; a ticked task is struck through and moves to the bottom.
