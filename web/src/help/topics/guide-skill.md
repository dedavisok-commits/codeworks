---
id: guide-skill
title: CodeWorks Guide
kind: feature
feature: guide-skill
covers:
  - server/src/features/guide-skill/
keywords: guide, codeworks guide, ask help, help in a session, ask a question about codeworks, how do I, cw-guide, ask, skill, slash command, restore a file, where is, help skill
stamp: d47a65c461c5
---
# CodeWorks Guide

A typed-only [slash command](help:glossary#slash-command), `/cw-guide:ask`, that answers a question about CodeWorks itself from CodeWorks' own Help, in the session you are already typing in. A student who has just let Claude rewrite a file can type `/cw-guide:ask how do I get the old file back?` and be told about the Changes window's Restore points tab, without opening Help and hunting for the right page. Settings › Features has a switch for it (Add-ons group).


## How to open it

- In a **project** session, type `/cw-guide:ask` at the start of the message box, then your question, or pick it from the Commands menu. It is added when a session starts, so a session that was already running gets it only after a restart.
- It shows in the Commands list and on the Control page's **Skills** card as `cw-guide:ask`, origin "CodeWorks Guide".

## Walkthrough

1. Start a session in a project (or restart one).
2. Type `/cw-guide:ask` and a question, for example `/cw-guide:ask where do I set the password?`, and press Enter.
3. Claude reads an index of the Help topics, opens the one to three that fit, and answers in short steps with the names of buttons and windows as Help writes them. Where Help has a picture, Claude cannot show it, so it describes where to look and points to the Help page.
4. If Help does not cover the question, Claude says so instead of guessing. If the question is about your own code, git or another tool, it says the guide is only for CodeWorks and answers the usual way.

## What each part does

- **Made from Help, not written by hand.** When CodeWorks is packed, a script turns every Help topic of this edition and the glossary into plain files (one per topic, an index, the glossary) and adds a short file telling Claude how to look a question up. It uses the same Help the Help page shows, so it can say nothing Help does not. It will not build while the Help check is failing, since a guide made from out-of-date Help would repeat it. No model is used to write it.
- **Typed only.** Claude never starts it on its own, and its description is not added to any session's context, so having it costs a session nothing until you type the command. (Letting Claude use it by itself when a question is about CodeWorks is a one-line change, at the price of a small cost in every session. It is not done.)
- **Where the files are.** In CodeWorks' own folder `mods/codeworks-guide`, a plugin named `cw-guide`. Nothing is written into your project or your own `~/.claude`.
- **A check at every start.** This is a check of the files CodeWorks ships, to catch a slip or a damaged copy; it is not a security boundary. Before a session gets the guide, CodeWorks reads it again and refuses the whole plugin if anything is out of shape: a file other than `plugin.json`, the skill's `SKILL.md` and its `reference` folder of plain Markdown files, a link, a skill Claude may start by itself, skill text that names a setting, key file or risky command, or a Help file with control characters, an off-limits name or a key in a well-known key format (the limits on the number and size of Help files count for the whole plugin). While nothing in the folder has changed, the result of the check is remembered, so starting a session does not read all the Help again. The Help files are data Claude reads, so they may say what Help says (for example about settings). The session then starts without the guide, and its timeline says why. This never stops a session from starting.
- **Pictures** become a sentence from their description; a link to another topic names its file.

## Tips and limits

- **Assumptions written down:** (1) Claude Code loads the plugin's skill as `cw-guide:ask` the same way it loads the skills pack's (tried for that pack, not yet for this one in a real session). (2) How well Claude finds the right topic from the index has not been measured; if it often picks the wrong one, the index's words are the place to improve. (3) The Help it reads is only as true as the last time each topic was checked against its code.
- It answers from Help, so it can be a little behind a very new change until that topic is updated.
- Folder sessions do not get it.
- Turning the feature off removes the command from the Commands list at once; sessions already running keep it until they restart.

## Related

- [CodeWorks skills pack](help:skills-pack)
- [Features and switches](help:features)
- [The Help page](help:help)
