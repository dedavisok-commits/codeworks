---
id: replay
title: Replay window
kind: window
feature: replay
covers:
  - server/src/features/replay/
  - web/src/features/replay/
keywords: replay, session replay, scrub, step through, play back, playback, history, what did it do, which prompt, before the tests broke, timeline, edit, diff, files before, restore points, work journal, masked, no usage, teacher, review
stamp: 9907ac1f3300
---
# Replay window

Step through a session moment by moment: each message you sent, each of Claude's replies, and each step it took. A step opens to what it did and what came back, an edit to the lines it removed and added, and a message to the project's files as they stood just before it, while CodeWorks still has that copy. Nothing is run and no model is asked anything, so replaying costs no usage. It is part of the Engineering features (Settings › Features).

Replay is for looking at what a session did. To go back to before a message, use the [Rewind tab](help:rewind) in the Changes window.

## How to open it

- In a session's [Conversation window](help:conversation), press **Replay** in its header. A Replay window opens on that session's worksheet.
- Or add a **Replay** window from Add window, like any other window.

## Walkthrough

1. The window opens on the newest moment of this session. At the top, **Replay** picks which session of this project to replay (this one, or one of its earlier sessions).
2. The blue notes say what the replay is built from and what is missing (for example how many hours file copies are kept, or that the session's log is gone).
3. Drag the bar, press **◀ Back** and **Next ▶**, or click a moment in the list on the left. "3 of 40" says where you are.
4. A message shows its text and what there is of the files just before it. When a copy is kept, **Show the files that differ from now** lists them; click one to see it as it was then.
5. A step shows its command or file, what came back, and for an edit the removed lines (marked -) and added lines (marked +).

## What each part does

- **Replay** (the list at the top): the session to replay; its project's sessions, newest first.
- **The notes**: what the replay is built from: Claude Code's own log of the session, CodeWorks' copies of the files, or, when the log is gone, the [work journal](help:work-journal)'s saved lines.
- **The bar, ◀ Back, Next ▶**: move through the moments.
- **The list**: every moment, with its time and kind (Your message, Claude, Step, Note).
- **The detail**: the chosen moment, as above.

## Tips and limits

- **Everything shown is masked**, with the filter the Conversation window uses for steps: text that looks like a key or password is hidden line by line, very long lines are hidden, and an edit or a file whose name says it can hold keys (a `.env` file, a key file, anything in the SSH folder) isn't shown at all. An edit is hidden whenever its step is (the Conversation window hides the same step). Anything too big to check isn't shown either, and a file whose name masking changed is listed but can't be opened. The filter is a safety net against accidents, not a wall: look before you show a replay to someone else.
- **What it is built from, and how long each lasts:** the session's messages and steps come from Claude Code's own log, which Claude Code deletes after its cleanup period (30 days unless set otherwise). The files come from restore points, kept as long as [Data and retention](help:retention) says (48 hours to start with), and only for projects with restore points on. Every moment says which of these it has; nothing missing is passed over in silence.
- **When the log is gone**, a session the work journal recorded is still replayed from the journal's saved lines (while the Work journal is on): messages, replies and one-line steps, with no step details and no files.
- **"No copy"** on an older message means that moment is older than restore points are kept (48 hours to start with), whether or not restore points were on then. When CodeWorks can't read a project's copies at all, the note at the top says why. A message whose copy was skipped (the restore points store was full, say) says why; one sent while no file had changed since the copy before it uses that copy.
- A very long multi-part edit shows its first 100 changes and says how many more there were.
- **Edits made with Claude's own editing tools show as edits**; changes made by shell commands don't, and show only through the copy of the files before the next message.
- Slash commands (/clear and the like) aren't moments.
- Only this session's own copies of the files are shown.

## Related

- [Rewind tab](help:rewind): put the files back to before a message.
- [Conversation window](help:conversation): the whole conversation as it happened.
- [Work journal and hand-in packet](help:work-journal): a lasting record of how the work was made.
