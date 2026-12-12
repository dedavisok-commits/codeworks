---
id: claude-compat
title: Compatibility check: new versions, tested, and what to do when one is newer
kind: feature
feature: claude-compat
covers:
  - server/src/features/claude-compat/
  - web/src/features/claude-compat/
keywords: compatibility check, new versions, claude code version, tested version, tested with, newer claude code, update claude code, compatibility, compatible, breaks after update, sessions look wrong, claude code update, stable channel, version pin, out of date, tested version out of date
stamp: 760dd9db0ddc
---
# New versions: tested, and what to do when one is newer

CodeWorks learns what Claude is doing from Claude Code's hooks, its log files and what it draws on the screen, and some of that matching is exact. So CodeWorks is tested against one Claude Code version, and it tells you which, and warns you when the Claude Code on this server is newer than that one. It only tells: nothing is stopped, held back or updated.

## How to open it

- Settings › **Claude Code hooks** has a **Claude Code** row: "2.1.316 installed · this CodeWorks was tested with 2.1.316 (2026-11-01)".
- A button in the [top bar](help:top-bar) appears when the Claude Code installed is newer than the tested one: **Claude Code 2.1.320 isn't tested yet**. Click it for the sentence and **Dismiss** to hide it.

## What each part does

- **The tested version** is the one CodeWorks was last confirmed to work with, and the day that was. It ships with CodeWorks.
- **A newer Claude Code than tested** isn't broken, it is just not tested yet. Claude Code releases often, and a release can change what a screen looks like or a hook carries. If sessions start to look wrong (a question not showing as one, a status stuck), that is the first thing to suspect. The newer events CodeWorks listens to are only installed for a Claude Code that has them ([Hooks](help:hearing)).
- **Which Claude Code this server gets:** the one installed, which follows Anthropic's **stable** channel: about a week behind the newest, skipping releases with major problems. It is not held back, and this page's warning is how you find out it has moved past the tested one.

## Tips and limits

- **Updating Claude Code yourself** is up to you: this page doesn't do it.
  Update when you are ready (Claude Code's own `claude update`, or npm) and watch the sessions afterwards.
- The version is read by asking `claude --version` (kept for ten minutes); if it can't be asked the row says the version is unknown and there is no warning.
- Nothing is sent anywhere for this.

## Related

- [When CodeWorks can't hear Claude](help:hearing): the hooks, and which newer events are installed for which version.
- [Settings](help:settings): the Claude Code hooks card.
