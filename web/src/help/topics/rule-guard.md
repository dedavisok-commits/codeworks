---
id: rule-guard
title: Guards (Rule to guard)
kind: feature
feature: rule-guard
covers:
  - server/src/features/rule-guard/
  - web/src/features/rule-guard/
keywords: guard, rule to guard, make this a guard, enforce a rule, claude.md is advice, hook, pretooluse, dry run, enforced, advice, refuse a command, refuse editing a file, ask first, names only, remove all guards, breaker, net not a wall
stamp: d3e299c38527
---
# Guards (Rule to guard)

A **Guards** block in the **Rules & memory** window. A rule in CLAUDE.md is only advice: Claude Code treats it as context, and a session can ignore it. A **guard** is a check that runs before each tool call and refuses the ones that match a rule, so a rule you care about has something behind it. This block marks every rule of the project's CLAUDE.md **Advice** (words only), **Dry run** (the guard only reports what it would have refused) or **Enforced**, and helps you draft, test and switch on a guard without writing JSON or a script.

**A guard reads the names in a call. It is a net against slips, not a wall.** It looks at the words of a shell command or at the path of a file and nothing else. A script file, a command built from variables, a command wrapped in `sh -c`, a program it doesn't know, or the same change made another way gets past it. It is meant to stop the accidental slip and to send Claude back to ask you; it does not make anything secure or protected.

## How to open it

- In the **Rules & memory** window, click **Guards** on the right side. It starts closed and reads nothing until you open it.
- The switch is in Settings › **Features**, under **Safety** (Rule to guard). It starts on.
- Nothing changes in Claude Code's settings until you press **Install the rule guard**.

## Walkthrough

1. Open **Guards**. The first line says again that a guard reads names only. Below it, each rule of the project's CLAUDE.md (a `##` section or a top-level bullet) shows its mark and where it is. Rules with a guard come first; type in the box to find one.
2. Press **Install the rule guard**. This copies one script into CodeWorks' data folder, tries it on a call it must refuse and one it must let through, keeps a backup of Claude Code's user settings, and adds one entry marked `# codeworks-rule-guard` to them. Every other hook stays exactly as it was. The guard fails open: if it cannot run, the call goes ahead.
3. On a rule, press **Make this a guard**. Pick what it does: refuse shell commands that hold certain words, refuse editing or reading files that match a path, or stop Claude and make it ask first. An "ask first" guard does not refuse: it makes Claude Code stop and ask you, and the call goes ahead only if you say yes. Words in backticks in the rule are filled in as a first guess.
4. Write the patterns: for commands, one phrase per line (a command matches when one of its simple commands holds every word of a phrase; `*` stands for any characters); for files, one path per line (`*` within a name, `**` for anything, for example `config/**` or `.env`). Never a regular expression.
5. Write at least one example that must be refused and one that must be let through. Choose whether the guard covers this project only or every project.
6. Press **Save and run tests**. Each example is tried on the installed copy, the file that will really run. While that copy is out of date (CodeWorks shipped a changed script), the tests are refused until you press **Update**, and this holds even while one account (such as a second account added later) has no entry yet, so a pass always counts for the script that will run. A guard cannot be switched on until every example did what you said, and any change to the draft switches it off again. Saving it with nothing changed (for example to run the tests again after CodeWorks updated the guard script) keeps it in dry run or enforced. If the draft is changed or deleted while its tests run, that run is not counted (you are told to run the tests again); switching or deleting other guards meanwhile is kept as you did it. The results also list **ways round it that were tried** (wrapped in `sh -c`, `eval`, a pipe into a shell, a script file, a variable; for files, a `../` detour and a shell command that writes the file) and which got through: that is the honest picture.
7. Press **Dry run**. The guard lets everything through but notes each call it would have refused (the rule and the time, never the command or path). The rule shows how often it fired in the last 30 days. After a day or two, press **Enforce** if it fired only when you would have wanted it to. Enforce is available only from dry run. Dry run and Enforce act on the saved guard, so while the card has changes you have not saved they stay off and the card says **Save and run tests first**.
8. **Switch off** puts a guard back to advice. **Delete guard** removes it. **Remove all guards** takes the entry out of Claude Code's settings and switches every guard off.

## What each part does

**The marks.** *Advice*: no guard, or one that is off. *Dry run* and *Enforced* show only while the guard really runs. *Not running* means a guard is switched on but the rule guard is not installed or is out of date. *Off in this project* means the project's own `.claude/settings.json` turns hooks off (`disableAllHooks`), which overrides yours. *Rule changed since the guard was drafted* lists a guard whose rule's words were edited: it keeps its old words until you switch it off or delete it.

**The breaker.** An enforced guard refuses at most 20 calls a minute in one session. Once it has refused 20 of that session's calls within the last minute, it only reports that session's matching calls, until the oldest of those refusals is a minute old; then it refuses again. So a pattern that is too wide slows a session down but cannot stop its work. Other sessions are still guarded, and the rule shows how many times the breaker held it.

**Several accounts.** Claude Code reads its settings from one folder per account. Install puts the entry in each account's settings (Main's, and the second account's when it has a folder of its own), and the block says "Not running on ..." for any account where it is missing.

**"Every project".** A guard made for every project acts in every Claude Code session of the account, including sessions that run on their own without you watching. In another project it appears under "Guards that cover every project", not as a changed rule, also when that project has a guard of its own for the same rule. A rule's mark comes from whichever of its guards is on.

**Never its own files.** No path rule is ever applied to the rules folder in CodeWorks' data folder or to Claude Code's settings files, so a wide rule cannot lock you out of removing a guard. Guard patterns are checked again by the script itself; one with anything but words and `*` is not used.

**Where it is kept.** Your drafts, the data file the guard reads and the record of how often each fired live in CodeWorks' data folder, not in the project and not in CLAUDE.md. A refusal tells Claude the rule's words and that you made it a guard.

## Tips and limits

- No AI is asked to write a guard and no script is written: a guard is words or paths in a data file that a fixed script reads.
- Written down as assumptions: the hook entry and its fields are those of the Claude Code version this was built against; the installer tries the copy but cannot test it inside a running Claude Code.
- The tests, the settings change and the script all refuse to run against the real Claude Code settings from a test copy of CodeWorks. A draft's tests are tied to the guard script too: after CodeWorks ships a changed script, run the tests again before switching a guard on.
- A session that can edit Claude Code's settings file or CodeWorks' data folder, or that can run programs outside what it is watched on, can change or get round a guard; it is the same limit as the session guard's.
- Turning the feature off hides the block and stops its routes at once; an installed guard keeps running until you press **Remove all guards**.
- Every change here (install, draft, tests, switching on or off, delete) is yours to press from your browser; a Claude session cannot do any of them.

## Related

- [Rules & memory window](help:rules)
- [Session guard](help:session-guard)
- [Said more than once](help:remember-this)
- [Features and switches](help:features)
