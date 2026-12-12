---
id: right-sized-specs
title: Right-sized specs
kind: feature
feature: right-sized-specs
covers:
  - server/src/features/right-sized-specs/
  - web/src/features/right-sized-specs/
keywords: right-sized specs, spec size, quick, standard, full, interview size, small job, spec kit, kiro, export spec, start from a spec folder, constitution, requirements.md, design.md, tasks.md, specs folder
stamp: 2dc136bb4a88
---
# Right-sized specs

An interview does not have to be long. With this feature on, the **Interview me** box has a **Size** choice, so a small job gets a short interview and a big one a deep one, and a finished [spec](help:glossary#spec) can be written out for two other spec tools, [Spec Kit](help:glossary#spec-kit) and [Kiro](help:glossary#kiro), so your work is not locked into CodeWorks. It is a switch under Settings › **Features** › Engineering, on to begin with ([Features and switches](help:features)).

## How to open it

- **Home** › **Interview me** › the **Size** row, between **Your idea** and **Model** ([Interview window](help:interview)).
- **Export as…** is on the Interview window's finished card, beside **Send to planning**.

## Walkthrough

1. Press **Interview me**, choose the project and write your idea.
2. Pick the **Size**. **Standard** is picked to begin with and is the interview CodeWorks has always had. The line under the choice says what the picked size does:
   - **Quick**: a short spec for a small job (a button, a small fix). Claude asks two to four questions, then writes a one-paragraph summary, **Done when** (what "done" means) and a **Checklist**. Nothing else.
   - **Standard**: about 8 to 15 questions, then the full spec: **Users**, **Screens**, **Data**, **Rules and edge cases**, **Look**, **Done when**, **Decided by Claude**, **Open questions**.
   - **Full**: about 15 to 25 deeper questions about edge cases, then the Standard sections plus **Principles** (the few rules the work must follow) and **Requirements** (lines a test, or a look at the screen, can prove).
3. Press **Start the interview**. The Interview window says "Quick interview: a short spec for a small job." (or "Full interview…") under your idea. A Quick interview's bar shows "Question 1 of about 3" and so on: the numbers are Claude's own.
4. When the spec is finished, press **Export as…** and pick **GitHub Spec Kit** or **Kiro**. A new folder is written in the project, and the card says where, and which sections the spec had nothing for ("The spec had nothing for: Open questions").
   - Spec Kit: `specs/NNN-name/spec.md` and `tasks.md` (NNN is one more than the highest number there), and your Principles in `.specify/memory/constitution.md` when the project has none.
   - Kiro: `.kiro/specs/name/` with `requirements.md`, `design.md` and `tasks.md`.
5. To begin from work you already have, press **Start from a spec folder…** in the box, type the folder inside the project (for example `specs/001-contacts`), and press **Use this folder**. Its Markdown files are read and added to **Your idea** after what you already typed (never replacing it), up to the 4000 characters the box holds (if the box is nearly full it says so; shorten your idea first), with anything that looks like a secret masked, with a first line telling Claude to read the whole folder and interview you about what is missing or should change.

## What each part does

- **Size** (Quick, Standard, Full): picked once, when the interview starts. It lasts for that interview's life: continuing it later brings it back the same size, even if the feature is switched off in between.
- **Export as…** is on the finished card; it names what the spec has nothing for. It never follows a link: if `specs`, `.specify` or `.kiro` (or a folder in them) is a link, or a place CodeWorks locks, it checks everything first and writes nothing, and the card says so. It never overwrites: it makes a new folder (a second Kiro export of one spec is `…-2`) and leaves a file that is already there alone. It never touches `docs/specs`, PLAN.md or the plan.
- **A practice report is not a spec.** An [Explain my work](help:explain-it-back) report cannot be exported.
- **Start from a spec folder…** reads only inside the project, ignores links to files, and reads at most 12 Markdown files of 200 KB each, only plain files with one name (a file with a second name, a hard link, is skipped). A folder CodeWorks locks (a project's `.git`, logins and keys, CodeWorks' and Claude Code's own data), or a link that leads to one, is refused with the lock's reason. The folder's file names go into the box's first line in quotes, as data.

## Tips and limits

- **Your spec here stays the main copy.** An export is made once, on request, and is not kept in sync; change the CodeWorks spec and export again to get a new folder.
- **An export is a starting point, so check it.** The split is by the spec's headings, and it is a judgement call (for example, **Done when** becomes the acceptance criteria and the task list). Each file starts with a comment saying where it came from.
- **Assumptions written down:** (1) Spec Kit's layout is taken from its current scripts and templates (the repository's `create-new-feature.sh` and constitution command), not from a real Spec Kit run on this machine. (2) Kiro's docs do not name the folder; `.kiro/specs/<name>/` comes from secondary sources and was not checked against a real Kiro. (3) A Quick interview staying within four questions, and a Full one not wandering, depend on Claude following the instructions; the wording was not tuned against a real run in this build.
- **A thin spec feels complete.** A Quick spec is short on purpose; do not build a large feature from it.
- Turning the feature off hides the Size row and the export, the two routes answer "not found", and every interview starts as Standard. Interviews already started keep their size.

## Related

- [Interview window](help:interview)
- [Features and switches](help:features)
- [Plan window](help:plan)
