<!--
Requirements for this project, shown in the Requirements tab of CodeWorks' Plan window. Editing by hand is fine.
- One "## R<n>. <requirement>" heading each, numbered once and never renumbered (a new one takes the next number).
- Under it, a status line that only Claude writes, when asked to check the work:
  _Status: met · checked 2026-10-30 · <one line: why, naming the file that shows it>_   (met, not met or unclear)
- Then "- Feature: <card title>" lines linking it to cards on the board, then the details.
-->

# Requirements

## R1. A user can add a task and delete it
_Status: met · checked 2026-10-30 · The Add button and each task's delete button work (src/app.js)._
- Feature: Add and delete tasks

## R2. Tasks are still there after the page is reloaded
_Status: met · checked 2026-10-30 · The list is saved on every change and read back on load (src/storage.js)._
- Feature: Keep tasks after a reload

## R3. A finished task can be ticked off, and un-ticked
_Status: unclear · checked 2026-10-30 · Ticking works; un-ticking was not tested (src/app.js)._
- Feature: Tick tasks off

## R4. Users sign in with an email and a password of at least 8 characters
_Status: not met · checked 2026-10-30 · The sign-in form has no length check yet (server/routes/auth.js)._
- Feature: Sign in

Passwords are never stored as typed: only a hash of them.

## R5. A list can be shared with another user, who can tick its tasks off
- Feature: Shared lists
- Feature: Sign in

The other user can't delete the list.
