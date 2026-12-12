---
id: session-roles
title: Session roles
kind: feature
feature: session-roles
covers:
  - server/src/features/session-roles/
  - web/src/features/session-roles/
keywords: role, session role, roles, role file, reviewer, tester, explainer, security, starter roles, copy to my roles, new session role, .claude/roles, first message, fill in, skill, slash command, recipe browser
stamp: d4a2630e5dc7
---
# Session roles

A **role** is a named job for a new session: Reviewer, Tester, Explainer, Security, or one you write. Pick it in the **Role** box at the top of [New session](help:new-session) and the dialog fills in the model, the [permission mode](help:glossary#permission-mode), the [effort](help:glossary#effort), the first message and the session name for that job. Everything it fills in stays editable (a first message you already typed is not replaced without asking, though a session name you typed is, and picking **No role** or another folder puts back what the role replaced) until you press **Start session**, and a role never changes a session after it has started. Settings › Features has a switch for it (Add-ons group); it is on to start with.

## How to open it

- Open [New session](help:new-session). The **Role** box is under the folder.

## Walkthrough

1. Open New session and pick the folder.
2. Open the **Role** box. It lists your roles and this project's, then four **starter roles**, then your skills.
3. Pick **reviewer** (a starter). The model, mode, effort, first message and name below are filled in, and the box says what it filled in.
4. Change anything you like in the boxes below, then press **Start session**.
5. To keep a starter as your own, pick it and press **Copy to my roles**. It is saved as a plain file in your roles folder, and listed with your roles from then on. The Role box then shows the role in use by that name and fills the dialog from it: your new copy, or this project's role when the project has one of the same name (it replaces yours).
6. To start a skill, pick it from the last group: the first message becomes the command, for example `/review `. Press Start (or add words after it first).

## The role file

A role is one Markdown file, `<name>.md`, in `~/.claude/roles/` (yours) or in `.claude/roles/` inside a project (that project's; it wins over yours of the same name). Edit it with any editor; copy it with git to share it.

```
---
description: Look over the current changes
model: opus
mode: plan
effort: high
skills: review
---
Read the changes that are not committed yet and tell me what could be wrong. Do not edit any file.
```

- **Keys:** only `description`, `model` (opus, sonnet or haiku), `mode` (manual, acceptEdits, auto or plan), `effort` (low, medium, high, xhigh or max) and `skills` (names, separated by commas). Everything after the second `---` line is the first message.
- **The name** is the file's name: lowercase letters, digits and hyphens, up to 40 characters.
- **Limits:** a file up to 16 KB, a first message up to 8,000 characters, up to 10 skills, the first 100 files of a folder.

## What each part does

- **CodeWorks reads the files, not Claude Code.** A role is not a Claude Code "agent": Coordinator sessions already use Claude Code's agent setting, and a role must not replace a session's system prompt. A role only fills in the dialog's boxes; the session then starts the way any session does.
- **A role fills in, and never limits.** It cannot set tools, settings, hooks, environment or folders. Control, invisible and direction-changing characters anywhere in the file also make it unusable. A key it does not know (`tools`, `env`, `hooks` and so on) makes the whole file unusable, and the box says why in a yellow note, so a misspelling is never ignored quietly.
- **Bypass is yours to pick.** A role that asks for `bypassPermissions` has that one line left out and a note saying so; you can still pick Bypass by hand in the dialog.
- **A project's role is someone else's file** after a clone. The box says so, lists what it sets (mode, model, effort, first message) and tells you to read them before you press Start; if it replaces a role of your own with the same name it says that too. Links are never followed: a role file, the `roles` folder or `.claude` that is a link is listed as unusable.
- **Missing skills show in red.** If a role names a skill this machine does not have (your skills, this project's and plugins'), the box says which. If the list of skills could not be read, it claims nothing.
- **With Coordinator ticked** the model stays Opus, and the box says so; the mode, effort and message are still filled in.
- **Starters** are shipped with CodeWorks and show as read-only. **Copy to my roles** is only for you (a Claude session's call is refused), makes the folder if needed, and never overwrites a file.

## Assumptions (what was decided without being asked)

- The starter wording is a first version and has not been tuned with real runs; edit your copy.
- The four starters use ask-first, plan-only or accept-edits modes; none uses Bypass or names a skill.
- A skill picked from the box only writes `/name ` as the first message. Whether Claude Code runs a skill typed first in a message this way has not been tested here.

## Tips and limits

- A role does not install anything and adds only its message and the skills it names.
- A role you keep for a project belongs in that project's git, so a classmate or teammate gets it with a clone.
- If a role's file is missing or wrong, the box lists it as "can't be used" with the reason instead of leaving it out.

## Related

- [New session](help:new-session)
- [Features and switches](help:features)
