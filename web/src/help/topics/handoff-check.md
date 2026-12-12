---
id: handoff-check
title: Handoff check
kind: feature
feature: handoff-check
covers:
  - server/src/features/handoff-check/
  - web/src/features/handoff-check/
keywords: handoff check, cold start, cold-start check, handoff held, not cleared yet, clear anyway, ask claude to fix it, next steps missing, goal missing, handoff file, continue here fresh, free check
stamp: e664ebbf0873
---
# Handoff check

Before [Continue here, fresh](help:handoff) clears a session, CodeWorks reads the handoff file Claude wrote and checks that a fresh conversation could carry on from it. The check is plain code reading plain text: it costs no usage, it never runs a command, and it never opens a file the handoff names. If something important is missing, the clear waits and the Conversation window says why.

## How to open it

There is nothing to open: it works by itself whenever a handoff file is written. The switch is in Settings › **Features**, under **Sessions and cost** (Handoff check); it starts on in both editions. A strip appears in the Conversation window, above the message box, only when the check found something.

## Walkthrough

1. **Press Handoff** (Continue here, fresh) as usual. Claude writes the file.
2. **CodeWorks reads it.** A file with a goal and next steps passes quietly and the session clears as before.
3. **If something blocks,** the strip says, for example, "Handoff written, but not cleared yet: no next steps found." The session is not cleared.
4. **Choose.** **Ask Claude to fix it** sends Claude a message listing what is wrong (one turn of usage, typed by CodeWorks only when you press it; CodeWorks knows that message is its own, so it does not count as you carrying on and the clear is not called off). When Claude rewrites the file, CodeWorks reads it again and the clear goes ahead if it now passes. **Clear anyway** lets the clear go with the file as it is.
5. **Warnings** (a named file or command that wasn't found) are listed under "Worth a look". They never hold anything, because Claude often names a file it is about to create.

## What each part does

- **Holds the clear** when: the file is empty or only a few lines, it looks like a pasted error, no goal is found, no next steps are found, or the file could not be read safely (a link, a file with a second name, or not a plain file).
- **Warns** when: no state is found (what is done and in progress), the next steps have no list items, a file in backticks isn't in the folder, a program isn't on this server's PATH (the first word of a backticked command, or of a line in a shell code block or one with no language; a `ts` or `python` example is not read for programs), or `npm run x` names a script package.json doesn't have. Paths outside the session's folder are counted, not checked.
- **Matches on meaning,** not exact headings: "Objective", "What is left" and a line like "Next steps:" count.
- **Start a new session** mode (the older path) gets the findings as a notice only: nothing is cleared there, so nothing is held.

## Tips and limits

- Passing means the file has the right parts, not that what it says is true. "Tests pass" is not checked.
- It only looks. It never runs a command, never follows a link, and never opens a named file.
- Ask Claude to fix it waits until Claude is idle and the input line is empty: if you have unsent words there, or a question is open, it tells you instead of sending, so your draft never goes along with it.
- Both buttons name the version of the file you were looking at: if it changed meanwhile you are told to look again. They stop meaning anything once the clear has failed, happened, been carried on, or is more than a day old.
- Turned off, nothing is checked or held and the strip is gone; a finding already on a handoff stays on its record but holds nothing.
- A handoff file that is a link, has a second name or isn't a plain file is held (it can't be read safely). If the file disappears, that is a finding too.
- Named files are looked at part by part from the folder, and a link (or a plain file) on the way stops the look: those are counted apart, as passing through a link or a file on the way and not checked, never as outside the folder. In a session folder that is your home or the top of the disk, absolute names are not checked.
- If a file changes after it was checked, it is checked again, and a Clear anyway given for the old file no longer counts.
- A held clear never turns into a silent clear: the strip always says what it is waiting for, and Clear anyway is always there.
- Not built: running a real "Continue here, fresh" on a test copy with a good and a bad file (the build tested the check and the hold with a stand-in terminal).

## Related

- [Handoff to a fresh session](help:handoff)
- [Park the fleet](help:park)
- [Conversation window](help:conversation)
- [Features and switches](help:features)
