---
id: rules-compat
title: AGENTS.md in Rules & memory
kind: feature
feature: rules-compat
covers:
  - server/src/features/rules-compat/
  - web/src/features/rules-compat/
keywords: agents.md, agents md, shared instructions, rules file, which file does claude read, claude.md hides agents.md, @agents.md, import line, same file, link, save trap, instructions for other tools
stamp: f64c30d25d0f
---
# AGENTS.md in Rules & memory

An **AGENTS.md** block in the **Rules & memory** window, on the right side under the **Budget**. AGENTS.md is a plain Markdown file of instructions that many coding tools read, so a project can carry one set of instructions for several tools. Claude Code can read it too, but not always, and nothing else in the window said so. This block shows the project's AGENTS.md (read only), says in one line which rules file Claude will read here by default, warns before you save a CLAUDE.md that would hide it, and offers the one line that makes Claude read both. It costs no Claude usage.

## How to open it

- In the **Rules & memory** window, find **AGENTS.md** on the right. It appears only when the project has an AGENTS.md; with none it stays out of the way. Click it to open or close it.
- The switch is in Settings › **Features**, under **Engineering** (AGENTS.md in Rules & memory). It starts on in both editions.

## Walkthrough

1. Look at the line under the title when the block is closed: "a new CLAUDE.md here would hide it" means this project has an AGENTS.md and no CLAUDE.md, so Claude reads AGENTS.md now, and saving a CLAUDE.md on the left would stop that.
2. Open the block. The first line says which file Claude reads by default and why, for example "By default Claude reads CLAUDE.md (found at ...) and not AGENTS.md."
3. Read the AGENTS.md text below it. It is read only and masked like other text here; only the AGENTS.md at the top of the project is shown, not ones in subfolders.
4. To make Claude read both, press **Add the @AGENTS.md line to CLAUDE.md**. The line `@AGENTS.md` appears at the end of the editor on the left, **not saved**: press **Save** there to keep it, or leave it. If the line is already there, the window says so.

## What each part does

**Which file Claude reads (by default).** From Claude Code's documentation (not tested in a running session): Claude Code reads AGENTS.md itself (version 2.1.277 or later) only when there is no `CLAUDE.md`, `.claude/CLAUDE.md` or `CLAUDE.local.md` in the project folder or any folder above it. With one of them it reads that and not AGENTS.md, unless the CLAUDE.md imports it with an `@AGENTS.md` line. Your main `~/.claude/CLAUDE.md` (and the second account's folder's) does not count; a CLAUDE.md in the home folder itself or any folder above the project does. A setting in your Claude settings can change this; the block notes when such a setting is present in the main account's settings file (the second account's is not looked at) but does not read its value, so its line is for the default. The `@AGENTS.md` line is looked for in `CLAUDE.md`, `.claude/CLAUDE.md` and `CLAUDE.local.md` of the project. It never promises what a particular session did.

**Same file.** If AGENTS.md and CLAUDE.md are one file (one is a link to the other), the block says so in a line of its own and has nothing to add.

**The import line** is what makes the two work together without a second copy of the text, so the block offers the line, never a copy of AGENTS.md.

## Tips and limits

- Files that are links elsewhere, not plain files, or bigger than 256 KB are not opened; the block says why.
- This block never writes a file. The only change it can make is putting one line in the editor text, which stays unsaved until you press Save.
- Turning the feature off hides the block at once; nothing is stored.

## Related

- [Rules & memory window](help:rules)
- [Rule budget](help:rule-budget)
- [Features and switches](help:features)
