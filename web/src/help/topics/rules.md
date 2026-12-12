---
id: rules
title: Rules & memory window
kind: window
covers:
  - web/src/win/parts/RulesMemory.tsx
  - web/src/win/parts/rulesOpen.ts
  - server/src/lib/featureProject.ts
  - web/src/win/parts/NewProjectDialog.tsx
  - server/src/routes/newProject.ts
  - server/src/services/newProject.ts
  - web/src/win/views/rules.tsx
slots: rules.block
keywords: rules, memory, claude.md, project rules, instructions for claude, standing rules, memory entry, memory.md, main claude.md, add from main claude.md, remember this
screenshots: v2-rules-step-claudemd.png, v2-rules-step-memory.png, v2-rules-step-add.png
stamp: 726c51bed816
---
# Rules & memory window

Where you read and change what Claude is told about a project before it starts work there: the project's CLAUDE.md on the left, and Claude's memory of the project on the right. CLAUDE.md is the project's file of standing rules and notes, which Claude reads at the start of every session in the project. The [memory](help:glossary#memory) is a set of short notes Claude Code keeps about the project from one session to the next.

## How to open it

- **Sessions** › **Add window** › **Rules & memory**, in a session of the project. It shows that project's CLAUDE.md and memory. The new window floats in front; drag it by its header to dock it (see [Windows](help:windows)).
- A session whose folder isn't a project shows "This folder isn't a project" instead.

## Walkthrough

1. Read the project's CLAUDE.md in the big box on the left. The file's place shows next to the title, for example ~/projects/myapp/CLAUDE.md, with "(not there yet: Save makes it)" when the project has none.

   ![1: the file's place next to the title; 2: the box, which you type in, and the line under it, "Not saved yet."; 3: Add from main CLAUDE.md; 5: Save. The text in this picture is an example](shot:v2-rules-step-claudemd.png)

2. Change it by typing in the box. The line under the box says "Not saved yet."
3. To add one of your standard sections, open **Add from main CLAUDE.md** and click a section. It lists the sections (the parts that start with a "## " heading) of your main CLAUDE.md, ~/.claude/CLAUDE.md, that this file doesn't have yet; the clicked one is added at the end.
4. No section of your main CLAUDE.md is added on its own (none has to be in every folder): add only the ones you want this project's file to carry.
5. Press **Save**. "CLAUDE.md saved. Sessions in this project read it when they start (or after /clear)." A session that is already running keeps what it read until then.
6. Read the memory on the right. Each entry shows its title, a badge with its kind and a one-line description; click it to read the whole note.

   ![6: one memory entry, opened: its title, a badge with its kind, a one-line description and the whole note. The entry in this picture is an example](shot:v2-rules-step-memory.png)

7. To add to the memory, press **Add a memory entry**. Type a title ("Title, e.g. Customers are billed monthly"), choose its kind (it starts on **About the project**), and write what Claude should remember (or press **Dictate**, say it, and press **Stop**). Press **Add a memory entry** again for more; the bin button removes a row.

   ![7: a new memory entry: the title, the kind list, the text box and Dictate; 8: Save to memory](shot:v2-rules-step-add.png)

8. Press **Save to memory**: "Added 1 memory entry."

## What each part does

The left side, CLAUDE.md:

- **CLAUDE.md** and the file's place.
- **Add from main CLAUDE.md**: the sections of ~/.claude/CLAUDE.md this file lacks, by their headings. Greyed out when there is nothing left to add.
- **Save**: saves the file. Greyed out when nothing changed, while a clash is open, or when the file is left alone (see below).
- The text box: the file as plain text. Unsaved text is kept in this browser for the project, so switching tabs, moving the window or reloading doesn't lose it.
- The line under the box: "Saved.", "Not saved yet.", "Not saved: pick Use theirs or Keep mine.", "Left alone." or "Not saved: this file is left alone."
- The clash bar: "CLAUDE.md changed on disk since you opened it. Yours is on the left, the one on disk on the right." The file as it is now shows beside your text. **Use theirs** puts the file's version in the box (your text is dropped); **Keep mine and save over it** saves yours. When the file was deleted meanwhile, the bar says so ("it is gone now").
- The "left alone" bar: when CLAUDE.md is a link, isn't a plain file, can't be read, or is bigger than 256 KB, the window says why, doesn't show it, makes the box read-only and never saves over the file, for example "CLAUDE.md is a link; CodeWorks does not open or save through links, so it is left alone."

The right side, Memory (with, at its top, the **Budget** block from [Rule budget](help:rule-budget) the **Guards** block from [Guards](help:rule-guard), the **Said more than once** block from [Said more than once](help:remember-this), the **AGENTS.md** block from [AGENTS.md in Rules & memory](help:rules-compat) and the **Helper memory** block from [Helper memory](help:helper-memory) while those features are on):

- **Memory** and the memory folder's place: your .claude/projects folder, then the project's path with every character that isn't a letter or a digit turned into "-", then /memory. For ~/projects/myapp it shows ~/.claude/projects/-home-sam-projects-myapp/memory.
- The entries, or "No memory entries yet.". Each shows its title, its kind and its description; click it to open the text.
- **Add to memory**, with **Add a memory entry**: each new row has a title box, a kind list (**About the project**, **About you**, **How to work**, **Where to find things**), a bin button that removes the row, a text box ("What Claude should remember") and **Dictate**. A row that is missing something says so in red, for example "Memory entry 1 needs a title."
- **Save to memory**: writes the new entries. It shows once there is a row, and is greyed out while a row is incomplete.

## Tips and limits


- **How memory is stored:** each entry is a file of its own in the memory folder, named after its title (with -2, -3 and so on when the name is taken), with a line added for it to MEMORY.md there, the index Claude Code reads at the start of a session.
- **Sizes:** a title can be up to 120 characters and an entry's text up to 64 KB. A memory file bigger than 64 KB isn't listed here.
- **Only adding here:** this window doesn't change or delete memory entries that are already there. To fix or remove one, ask Claude in a session to do it.
- **AGENTS.md:** a project's AGENTS.md is not edited here; see [AGENTS.md in Rules & memory](help:rules-compat) for which file Claude reads and the line that makes it read both.
- **Which CLAUDE.md:** only the project's own top-level CLAUDE.md shows here, not CLAUDE.md files in its subfolders. Your main CLAUDE.md (~/.claude/CLAUDE.md) isn't edited here; it is only where **Add from main CLAUDE.md** copies sections from.
- **Saving never overwrites a change made meanwhile:** when Claude, another window or another program changed the file since you opened it, you get the clash bar first and choose.
- **When changes take effect:** sessions read CLAUDE.md and the memory index when they start. New sessions see your change from the start; a session that is already running sees it after /clear.
- **A new project** gets its first CLAUDE.md and memory entries from the same choices in **Home** › **New project** (see [New project](help:new-project)); this window is for changing them later.
- **Too long:** text over 256 KB can't be saved here.

## Related

- [Rule budget](help:rule-budget)
- [Guards (Rule to guard)](help:rule-guard)
- [Said more than once](help:remember-this)
- [AGENTS.md in Rules & memory](help:rules-compat)
- [Helper memory](help:helper-memory)
- [New project](help:new-project)
- [Style guide window](help:style)
- [Conversation window](help:conversation)
- [Dictation](help:dictation)
- [Windows](help:windows)
