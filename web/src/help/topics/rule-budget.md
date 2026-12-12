---
id: rule-budget
title: Rule budget
kind: feature
feature: rule-budget
covers:
  - server/src/features/rule-budget/
  - web/src/features/rule-budget/
keywords: rule budget, budget, tokens per request, claude.md size, instructions cost, memory index, 200 lines, 25 KB, cut-off, duplicate lines, stale lines, missing file, npm script, health check, prompt-audit, doctor
stamp: f0df9e9163dc
---
# Rule budget

A **Budget** block at the top of the right side of the **Rules & memory** window. It answers: how much do the instruction files Claude Code loads for this project cost on every request, and is anything in them repeated, pointing at something that isn't there, or falling where Claude doesn't read? It is a list, not a grade: no score, no colour for "bad", no alert, and it never changes a file. It costs no Claude usage: it only reads files on this server.

## How to open it

- In the **Rules & memory** window, click **Budget** (top of the right side). It starts closed and reads nothing until you open it. **Read again** reads again.
- The switch is in Settings › **Features**, under **Engineering** (Rule budget). It starts on in both editions.

## Walkthrough

1. Open **Budget**. The table lists every file Claude loads for each request, with its lines, size and about-tokens, and a **Total per request** line.
2. Read the grey line under it: the figures are estimates (characters divided by four). Run `/context` in a session for the exact count.
3. Look at **Memory index**. Claude reads only the first 200 lines or 25 KB of `MEMORY.md` (whichever comes first) at the start of a session. If yours is longer, the entries past that point are listed as findings, and its row in the table (and the **Total per request**) counts only the part Claude reads.
4. Read the **Findings**. Each shows the line (with any key or password masked), why it was listed, and where else it appears. Press **Open it** to move the CLAUDE.md editor to that line, or to open that memory entry in the list. Nothing is edited for you.
5. To also look for near-matches and lines that contradict each other, press **Put /doctor prompt-audit in the message box**. It only puts the command in the box; it runs when you send it, and it spends usage.

## What each part does

**The files counted per request:** the project's `CLAUDE.md` (or `.claude/CLAUDE.md`), `CLAUDE.local.md`, the `CLAUDE.md` and `CLAUDE.local.md` of each folder above the project (Claude Code loads those too; only those two files are looked at, the folders are never listed), your main `~/.claude/CLAUDE.md`, rules in `.claude/rules/` that have no `paths:` line, files they pull in with `@path` (followed up to 4 hops; in a project only inside the project, never hidden files or folders except the project's own `.claude`, and never a folder CodeWorks keeps locked; from a folder above the project only files directly in that folder; from your main CLAUDE.md only top-level `.md` files of `~/.claude`. Any other import is named in a note and not read), and the part of the memory index Claude reads.

**Read only when needed (not in the total):** memory topic files, and rules with `paths:` lines, which load only beside matching files. They are listed with their size.

**Findings, kept narrow on purpose:**

- **Repeated line**: the same line (ignoring spaces and capitals) in two or more places in the files that load every request: twice in one file counts, as well as once each in two files. Short lines, headings and code blocks are skipped. Near-matches are not found; that is what `/doctor prompt-audit` is for.
- **File not found**: a path in backticks, like `src/app.ts`, that is not in this project. It says "not found in this project" because the path may be right but relative to somewhere else.
- **Script not found**: `npm run name` in backticks, where the project's `package.json` has no script of that name.
- **Past the memory cut-off**: a memory index entry after the point Claude stops reading.

## Tips and limits

- Written down as assumptions: the 200-line and 25 KB figures are what Claude Code's memory documentation says today; they live as named constants in the code and are worth re-checking when Claude Code changes. The estimate of characters divided by four is the same one used elsewhere in CodeWorks; it is not Claude's own count.
- The memory folder shown is the one CodeWorks uses for the project's folder path. Claude Code can pick the folder of the enclosing git repository instead; for a project inside a bigger repository the two can differ.
- A path in a file outside the project (one above it, or in `~/.claude`) is not checked for "file not found": only the project's own files are.
- Files that are links, are not plain files, or are bigger than 256 KB are not opened; a big file still counts by its size. A very large pile of files is cut short and the block says so.
- Instruction files may hold a key by mistake. Lines shown here are masked first.
- Turning the feature off hides the block and stops the route at once; nothing is stored, so there is nothing to clean up.

## Related

- [Rules & memory window](help:rules)
- [Features and switches](help:features)
