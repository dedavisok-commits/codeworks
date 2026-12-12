---
id: done-gate
title: Done gate
kind: feature
feature: done-gate
covers:
  - server/src/features/done-gate/
  - web/src/features/done-gate/
keywords: done gate, done, done.md, definition of done, tests pass, test command, lint command, style guide check, requirements met, marked by claude, send back, sent back, hand back, handed back, tries, accept anyway, approve commands, approved copy, fails open, didn't finish, plan window, done tab, claude says done, all done, the tests pass
stamp: dd8bc938868c
---
# Done gate

When Claude ends a turn that changed files, CodeWorks runs your project's own checks itself (the tests, the lint, the Style guide check) and, if something fails, sends Claude back with what failed. After a few send-backs it stops and hands the turn to you, saying what still fails. It exists because "all done, tests pass" is only Claude's word: the gate looks at the result, not at what Claude says. It does not ask Claude anything and costs no Claude usage while it runs the checks; each send-back costs one more turn.

## How to open it

- In the **Plan** window, the **Done** tab (Add window › Plan, then the tab beside Requirements). A **Done gate** line also shows in the **To-do & plan** window, and a card at the top of the **Conversation** window when a turn was handed back to you.
- The switch is in Settings › **Features**, under **Engineering** (Done gate). It starts on, but the gate does nothing for a project until you approve that project's commands.

## Walkthrough

1. Open the Plan window's **Done** tab. If the project has no `done.md`, click **Make a done.md**. It is a plain file, `.codeworks/plan/done.md`, in the project. Claude can write it too.
2. In the file, say what "done" means, one line each:

```
test: npm test
lint: npm run lint
style: yes
requirements: yes
writable: no
tries: 3
minutes: 10
```

3. The tab shows the exact commands. Read them, then click **Approve these commands and turn on**. Only an approved command is ever run.
4. From then on, when a turn that changed files ends, the gate runs the checks. If they pass, the turn ends as usual. If not, Claude is sent back with the failing output and fixes it. The output and the command it came from are marked as data from the project, never as instructions to follow.
5. After the number of tries in `tries` (3 unless you changed it), the gate stops and hands the turn to you. The card at the top of the Conversation window and the Done tab say which checks still fail. **Accept anyway** takes the turn as it is.

## What each part does

**The file.** `test` and `lint` are one-line commands, run in the project's folder (see "Where the commands run"), with no keyboard input and a time limit. `style: yes` runs the Style guide check against the project's saved style guide (skipped, and the tab says why, when there is none). `requirements: yes` asks that every Requirement in the Plan window is marked met. `writable: yes` lets the commands write inside the project (see "Where the commands run"). `tries` is 1 to 5, `minutes` is 1 to 10 for all the checks together; numbers outside that are brought into it and the tab says so.

**Approval.** CodeWorks keeps its own copy of what you approved, outside the project. If `done.md` changes afterwards (Claude edited it, or you did), the tab shows both and a warning, and the approved copy keeps running until you click **Approve this change**. Without this, a session could write any command into the file and have CodeWorks run it. You approve what you were shown: the Approve click names the text of `done.md` and the list of files below as you saw them. If Claude changes either while you are looking, the tab says **Changed while you were looking** and Approve stays off until you say you have read the new version; if it changes in the moment between your last look and your click, nothing is approved (the server refuses) and the tab shows the new version.

**What an approval covers.** The command text, and the files that command runs: the parts of `package.json` that decide what runs (`scripts`, `config`, `jest`, `eslintConfig`, `mocha`, `babel`, `ava`, `nyc`, `c8`, `vitest`) and the `scripts` section of `composer.json`; in the project's top folder a Makefile (and the files it includes), justfile, Taskfile, Rakefile, noxfile.py, tox.ini, pytest.ini, pyproject.toml, setup.cfg, conftest.py, .npmrc, .yarnrc, .yarnrc.yml, .pnpmfile.cjs, pnpm-workspace.yaml, phpunit.xml, pom.xml, build.gradle, Cargo.toml and the test tools' config files (vitest including its workspace files, vite, jest, mocha, playwright, babel, eslint); and any file the command names (so `sh ./run-tests.sh` and `node test/run.js` count; one level, not the scripts those call). If one of them changes, the tab lists which, the gate stops running, the checks show **didn't finish** with the reason, the card at the top of the Conversation window says the gate **needs your approval again**, and you approve again. Adding a dependency to package.json does not ask. Each file is pinned by its whole content, a hard-linked or large one too; a file over 64 MB can't be pinned, so the tab lists it as too big, approving is refused while it is (naming the file), and the gate does not run while it is. If a project has more such files than the gate can pin (60), the tab says some are not covered.

**What an approval does not cover.** The code being tested, the tests, the packages installed and the scripts those call are the work itself, and Claude can change them. Claude can therefore change what a run does by editing any of them, and no approval notices. The sandbox below is the real limit on what a run can reach; the approval only stops the commands and the files that start them from being swapped quietly. The tab also warns when fewer test files are tracked by git than when you approved ("3 test files are gone since you approved"). A test that was edited rather than deleted is not caught; only you reading the change would see that.

**Where the commands run.** Every command CodeWorks runs for a feature goes through one runner with the same rules. It gives the command a memory folder of its own as HOME and another as its temporary folder (256 MB each, gone afterwards, nothing written on the server), a scrubbed environment (a plain PATH, no CodeWorks key, token or secret, not the real home folder), no keyboard input, a time limit, limits on processes, memory and the size of a file, a cut-down copy of the output, and ends the command and everything it started at the time limit or when it finishes. The Done gate runs commands only inside **bubblewrap**: no network, none of the server's folders but the system programs, and the project read-only (read and write with `writable: yes`, but even then the places something put there would run later stay read-only: the whole `.git` (an empty one for the run when the project has none, so no repository can be made meanwhile), `.claude`, `.codeworks`, `.husky`, `.vscode`, `.envrc`, `.mcp.json`, `CLAUDE.md`, `.npmrc`, `.gitattributes` and `.gitmodules`, made as empty ones first when the project has none and taken away after if still empty (two runs in one project share them and the last one out removes them; two CodeWorks programs running commands in one project at once, a test copy and the real one, are not coordinated: one can take away what the other has mounted); a `.git` folder inside a subfolder of the project is not covered, only the project's own; a project whose `.git` is a link or a file pointing elsewhere (a linked worktree) can't be run writable, and a command that must commit can't run in a writable project. **A server without bubblewrap approves and runs nothing**: the Done tab says so, with the one command to install it (`apt install bubblewrap`; a new server gets it with the rest). A test that needs the network, or writes inside the project, or uses a tool installed outside the system folders, fails there: say `writable: yes` for the second, and run those checks yourself for the others. A sandbox that cannot start shows as **didn't finish**, never as a failing test.

**Requirements are Claude's word.** The status of a Requirement (met, not met, unclear) is written by Claude when it checks the work. The gate labels that row **marked by Claude, not checked by CodeWorks**, apart from the checks CodeWorks ran. It is never proof.

**What it does not do.** It only checks turns that changed files. It does not run in plan mode, or while Claude still has background work or helpers running (a coordinator's turn ends while its coder works). A question of yours that is waiting, or the step checklist's reminder, goes first; the gate comes at the next end of turn. It leaves out CodeWorks' own test folder.

**Fails open.** If the checks do not finish (the time ran out, CodeWorks restarted, a command or the sandbox could not start), the turn ends, the tab says **didn't finish**, and a card at the top of the Conversation window tells you why (**Dismiss** takes it away; the details stay in the tab). It never shows a pass for a run that did not finish.

**Failures go to the Error inbox.** A failing test or lint command is recorded there like any other failed test, so "came back after fixed" and Fix with Claude work with no new list.

**Only you.** Approving, accepting, dismissing a card, turning the gate off and **Stop the checks** need proof that they came from your browser: your signed-in login and its token, through Apache (the program holding the other end of the connection must be Apache's own, which a Claude session's programs are not, whatever headers they add), carrying Apache's stamp for one of your devices. On a clean server the door stands for Apache: Cloudflare Access's pass, or on a private door ([The door](help:door)) the door's own stamp on a connection from Apache. Anything else, a Claude session's programs included, is refused, and so is a call it cannot tell. A session that can use sudo, or run code as www-data (for example a PHP page in a site Apache serves from a folder it can write), can get past it; this closes the way a session could act as you with only its own programs.

**Your way out.** **Accept anyway** (on the hand-back and on the tab) lets the next check pass once if it comes within 10 minutes (a later check runs as usual), and is written in the log. **Turn off for this project** stops the gate for that project and takes away any hand-back card it left for that project's sessions, and a turn already waiting on its checks then ends with nothing sent back (so does **Stop the checks**); the Features switch stops it everywhere. Neither ever refuses a session.

## Tips and limits

- A folder CodeWorks keeps locked (logins and keys, system folders, network drives) is refused too, as it is everywhere else.
- The Done tab and the gate work on a project folder: a project root (the folder that holds all your projects) or a folder that isn't inside a project is refused.
- The gate runs the checks at most `tries` + 1 times for one prompt. Claude Code itself also ends a run of send-backs after eight with no tool call between.
- Only one run goes at a time per project. A turn that ends while a run is going waits for it, then gets a run of its own, so its answer is about its own files, not about a run that began before its last edit.
- The Done tab and what Claude is sent keep only the last 6,000 characters of each command's output (the whole send-back is cut at 12,000), so a command that prints a lot loses its start. What Claude is sent is data to read, fenced as such, never instructions.
- Turning the feature off reaches a running session within about 5 minutes; turning it on reaches sessions started after that.
- Each send-back is one more turn of Claude usage. A test that fails now and then will cost you; fix the test or turn the gate off for the project.

## Related

- [Plan window](help:plan)
- [To-do & plan window](help:todo)
- [Error inbox](help:errors)
- [Features and switches](help:features)
