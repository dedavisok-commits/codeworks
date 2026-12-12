---
id: learning-dial
title: Learning dial
kind: feature
feature: learning-dial
covers:
  - server/src/features/learning-dial/
  - web/src/features/learning-dial/
keywords: learning dial, learning level, just do it, explain, pair, coach, off, todo(human), your turn, student, teacher, assignment, learn, hints, output style, explanatory, learning style, refuse edits, protected files, education
stamp: 63adb65e23be
---
# Learning dial

When Claude writes everything, a student often learns little. The Learning dial sets, for each project, how much Claude does. You see the level, the work journal records it, and it is a clear rule between you and Claude. It is part of the **Education** features (Settings › Features).

**It is a learning aid, not a lock.** You own this computer and your login on it, so you can change or remove the dial. A shell command can still write a file in ways no pattern sees. A teacher who needs real control needs a supervised setting, not this. Studies of AI help while learning to code found that people who only let the AI write scored lower on a quiz; this dial is built on that idea, but it has not been tested to prove it helps.

## The five levels

- **Just do it**: Claude does the work, as CodeWorks always has. Nothing is added to the session.
- **Explain**: Claude does the work and gives its reasons as it goes. Uses Claude Code's built-in **Explanatory** style.
- **Pair**: Claude leaves gaps marked `TODO(human)` for you to fill in. Uses Claude Code's built-in **Learning** style. Each gap becomes a **Your turn** task in the [Waiting On You window](help:waitingonyou) with the file and line.
- **Coach**: Claude asks questions and gives hints, and CodeWorks refuses its edits to the files you name (or to every file when you name none). Uses the **Coach** style that comes with CodeWorks (a plain text file in CodeWorks' own folder `mods/codeworks-learning`, checked at every start).
- **Off**: Claude may read, look things up and plan, but CodeWorks refuses every edit and every shell command that may change a file or that it cannot tell only reads. The one exception is the session's own step checklist in the project's `.codeworks` folder, which stays writable so the checklist can still be kept. Off never refuses to start a session; it opens the session in this read-and-plan state, says so in the session's first lines, and the journal records it.

## How to use it

1. Open [New session](help:new-session) for the project. The **Learning level for this project** row shows the level now.
2. Pick a level. For **Coach**, type the files Claude must not edit, one per line, from the project's top folder (a folder name covers everything inside it; `*` is a wildcard). Leave the box blank to protect every file in the project.
3. Press **Set the level for this project**. It is saved for the whole project, not only this session.
4. Start the session. The level reaches a session when it is started or restarted. **Coach** and **Off** refuse edits in a running session within about 30 seconds of the change.
5. The [Status & helpers window](help:status) has a **Learning dial** line that says the level now.

## Your turn (Pair)

When an edit leaves `TODO(human)` in a file, CodeWorks adds one task to Waiting On You: **Your turn: src/main.py line 12**. It lists the steps. Write the code, save the file, and press **Done**; Claude is told at its next step, and CodeWorks never types over you. At most five of these are open at once. The task is found from the text in the file, not from words on the screen, so it does not depend on how Claude Code words its messages.

## What it keeps and shows

- The level of each project is kept in CodeWorks' own database, with the files Coach protects.
- The [work journal](help:work-journal), when it records the project, gets a note each time a session starts with a level above Just do it, and when you change the level.
- Delete project and Take everything with me include and erase the level.

## Honest limits

- A style is advice. Claude can still paste an answer into the chat at Coach, and you can retype it. The refusals stop file edits only.
- The level follows the folder the session was started in, not where Claude has moved to with `cd`.
- Coach with no files named can only watch the edit tools; a shell command is checked only against named files.
- Explain and Pair use more output, so a session may use more of your plan.
- The built-in style names and the `TODO(human)` wording belong to Claude Code and can change.

## Written assumptions (this feature was built before the Course kit; the per-assignment level has been added since)

- **Per-assignment level.** A course's assignment can name a level (`"level": "explain"`, one of the five) and, for Coach, the files it protects (`"levelFiles": ["src/solution.py"]`) in its `assignment.json` ([Course kit](help:course-kit)). The level is kept in CodeWorks' own record when the project is made, and read from there: the project's copy of the file is not read, so editing it changes nothing. While it is on, the assignment's level wins over the project's, the dial shows "set by the assignment" with the assignment's name and cannot change it, and the project's own level comes back if the assignment's level goes (for example when Course kit is turned off). The code seam is `setAssignmentLevelSource` in `server/src/features/learning-dial/assignment.ts`; Course kit sets it when its service starts.
- **Off.** It is read as "opens read-and-plan, edits refused, with a notice", not as a refused start, because CodeWorks never refuses a session of its own project.
- **Coach style name.** Whether Claude Code wants the plugin style named with its plugin's prefix has not been tested. If the name does not resolve the default style stays, and the prompt note and the refusals still hold.
- **Changing a level while a session runs** does not restart the session; the style and note wait for the next start. What `/output-style` does mid-session while a command-line style is set has not been tested.
- **Subagents.** The refusals use the hook that fires for a helper's calls too; this was written from the hook's documentation, not tested with a live helper.
- **Done on a Your turn task** reaches the session through Waiting On You's own hand-over, taken as the "message through Up next" the idea names.
- **Coordinator sessions.** A coordinator is not refused at any level; its background coder is not reached by a style but is held by the refusals.

## Related

- [New session](help:new-session)
- [Status & helpers window](help:status)
- [Waiting On You window](help:waitingonyou)
- [Work journal and hand-in packet](help:work-journal)
- [Learning dial (glossary)](help:glossary#learning-dial)
