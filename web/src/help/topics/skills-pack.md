---
id: skills-pack
title: CodeWorks skills pack
kind: feature
feature: skills-pack
covers:
  - server/src/features/skills-pack/
  - mods/codeworks-skills/
keywords: skills pack, skills, slash command, cw, fault-first-tests, fault first, mutation testing, mutants, planted bugs, weak tests, test the tests, ready-for-review, park, verify-in-preview, explain-this-change, plan-from-requirements, ready for review, park an idea, future ideas, preview, explain, requirements, plan board, typed only, disable-model-invocation
stamp: efda1cfe95ff
---
# CodeWorks skills pack

Six ready-made [slash commands](help:glossary#slash-command) that fit CodeWorks' windows. Each is a short text file of instructions ([a skill](help:glossary#skill)) that Claude follows when you type its name at the start of a message, so you get the same careful steps every time instead of a vague "is it done?". Settings › Features has a switch for it (Add-ons group). It is on to begin with. Turning it off stops the commands appearing in new sessions at once.

## How to open it

Nothing new appears on screen. In a **project** session, type `/cw:` at the start of the message box (or open the Commands menu) and pick one. They show in the Commands list and on the Control page's **Skills** card, named `cw:park` and so on, with the origin "CodeWorks skills pack". Folder sessions do not get them, and the Commands list shows them only for a project.

## Walkthrough

1. Start a new session in a project. The pack is added when the session starts, so a session that was already running gets it only after a restart.
2. Type one of the six:
   - **`/cw:ready-for-review`**: before Claude says "done", it runs the project's tests, lists what changed, reads the open entries in the [Error inbox](help:errors), compares the [Requirements](help:plan) and ends with a list called **Not checked**. It does not change code.
   - **`/cw:park an idea in a sentence`**: adds the idea to the end of the project's [Future ideas](help:ideas) list (`.codeworks/ideas.md`) in the right format and carries on with the task. It only adds a block; it never rewrites or reorders the file.
   - **`/cw:verify-in-preview`**: starts the project's dev server on a free port, bound to 127.0.0.1 only (it stops if the server cannot be told that), reuses only a server that was started from this project's folder, checks that the page answers, and tells you which port to open in the [Preview window](help:preview) and the command that stops the server, which keeps running after the session ends. It cannot open the window for you.
   - **`/cw:explain-this-change`**: explains the current changes (or the code you selected in the Code window) in everyday words for a beginner. It changes nothing.
   - **`/cw:plan-from-requirements`**: turns the Requirements that are not met into cards at the end of **Planned** on the [Plan board](help:plan). It shows you the cards first, and only adds.
   - **`/cw:fault-first-tests` and what worries you** (for example `a wrong total in the cart`): finds holes in the project's tests. Claude hands the job to one helper, which makes a throwaway copy of the project, plants at most five small, realistic [faults](help:glossary#fault-first-tests) in that copy, and runs the project's own tests. Each fault the old tests miss gets a new test that fails on the faulty copy and passes on the real code, and only those new test files come back to your project, each as a new file: it never overwrites one of your files, and adds lines to an existing test file only if you say so. It stops if the tests are red to begin with, asks before running tests that touch a database or the network, never changes your code to make a new test pass, never copies `.env` files or keys, and removes the copy when done. The report lists what was tried, what the old tests already caught, the tests added, and what was not checked. It never says the project is "tested" or "safe": a fault the helper did not think of is not covered.
3. Read what Claude reports. Each skill says what it did not check; a skill that shows no such line has told you less than it should.

## What each part does

- **Typed only.** Every skill is marked so that Claude never starts it on its own, and its description is not added to any session's context, so having the pack costs a session nothing until you type a command.
- **Where the files are.** In CodeWorks' own folder `mods/codeworks-skills`, a small plugin named `cw`. Nothing is written into your project's `.claude` folder or your own `~/.claude`; the pack is added to the session's start like any other part of a launch.
- **A check at every start.** This is a check of the files CodeWorks ships, to catch a slip or a damaged copy; it is not a security boundary (anyone who can change the files on the server can change the check too). Before a session gets the pack, CodeWorks reads it again and refuses the whole pack if anything is out of shape: a file other than `plugin.json` and the skills, a link, a skill without the typed-only mark, a front matter line that grants a tool or a hook or a model, text that runs a command when the skill loads, mentions a settings or key file, a hook, an install or a risky command, an address other than this computer's own, an off-limits name, or something that looks like a secret. The session then starts without the pack, and its timeline says why (without quoting the refused text). This never stops a session from starting.
- **The same check holds the CodeWorks Guide** ([CodeWorks Guide](help:guide-skill)), which is allowed one more thing: a `reference` folder of plain Markdown files, read as data. A reference folder in this pack is refused.
- **The skills run inside your own Claude session**, on your own plan, with your own permission prompts. CodeWorks makes no model calls for them, and the pack downloads nothing.

## Tips and limits

- **Assumptions written down:** (1) Claude Code 2.1.316 loads the pack's skills as `cw:<name>` and lists them (tried by asking Claude Code for its list of commands, with no request sent); how each skill behaves when typed in a real session has not been tried. (2) The skills read and write only the files named above, and name the same tools Claude Code already has. (3) Claude Code may change how skills are loaded; the check catches a missing field, not a change in behaviour, so after a Claude Code update try each command once.
- **`/cw:fault-first-tests` uses your own plan, and several test runs.** Each fault is a test run plus some of Claude's work, so it costs more than the other five. The faults run in a helper so the failures it plants on purpose stay out of the [Error inbox](help:errors). The method is used at large companies, but nothing here has measured how many real gaps it finds; judge it by what it adds to your project.
- **`/cw:ready-for-review` is Claude checking its own work.** It is not the [Done gate](help:done-gate), which runs the project's approved checks itself and sends the turn back.
- **`/cw:park` leaves out the "by" name** when no idea in the file shows one.
- Turning the feature off removes the six from the Commands list and the Skills card at once; sessions already running keep them until they restart.

## Related

- [Features and switches](help:features)
- [Future ideas](help:ideas)
- [Plan window](help:plan)
- [Tools & connectors](help:tools)
