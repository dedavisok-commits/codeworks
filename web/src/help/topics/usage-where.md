---
id: usage-where
title: Where the usage went
kind: feature
feature: usage-where
covers:
  - server/src/features/usage-where/
  - web/src/features/usage-where/
keywords: where the usage went, where it went, usage, drain, what is using room, rules size, memory files, unused plugin, unused connector, quiet connector, cache cold, cache went cold, woke by itself, loop, tokens, share, fix, command, approximate, context
stamp: fd2affd9a487
---
# Where the usage went

Usage that runs out faster than expected is hard to act on when the meters only say how much is gone. This feature says, for one session, what is taking the room and what to do about it. A row might read "Your rules and memory files take about 9,000 tokens on every request", "The plugin hookify is loaded and none of its skills, agents or connectors were used in this session", "The session's saved context went cold 2 times after a break of an hour or more: about 160,000 tokens written again", or "The session got to work 14 times with no prompt typed since the session last stopped". Each row ends with a fix, with the command shown first.

It only reads and advises. Every figure is approximate, shares can overlap (so they may add up to more than 100%), and CodeWorks never runs a fix: you copy the command and run it yourself, in the session or a terminal. It shows tokens and shares, never prices.

## How to open it

- The switch is in Settings › **Features**, under **Sessions and cost** (Where the usage went). It starts on.
- For one session: in its worksheet, open the **Tools & connectors** window ([help](help:tools)) and open **Where it went** at the bottom. It reads nothing until you open it.
- For every session: the **Where the usage went** card on **Home** ([help](help:home)). Open it to see the sessions that used new tokens in the last 24 hours, biggest first, each with its top rows.

## Walkthrough

1. Open **Where it went** in a session's Tools & connectors window. The rows come biggest first.
2. Read a row. Its second line says what the share is a share of and how far back the row looks.
3. To act, copy the command under **To fix it, run:** and run it where it belongs. Rows without a command say where to make the change instead. Read the note under it first: it says what else the change affects.
4. **Read again** reads the figures again. They are also read again every minute while the section is open.

## What each part does

**Rules and memory files, connector tools, skills, custom agents.** Read from the session's last `/context` list, which the CodeWorks bridge reports after a turn. The size is what is in every request. The share is of what is in the context window now. Until a session has had a turn with the bridge on, these rows are missing and the list says so.

**Connector never called or rarely called.** A connector that is loaded in this session and has no calls, or fewer than 1 call in 20 tool calls (judged only after 40 tool calls). "Not used here" can mean "used in another session": the note says to look before removing it. Connectors added through claude.ai are changed at claude.ai, so they have no command. Connectors whose tools are loaded on demand cost little room, so removing one saves little. CodeWorks' own connector is never listed.

**Plugin that did nothing.** A plugin whose skills, agents and connectors were not used in this session. It may still serve commands or hooks, which this cannot see. Switching off a plugin that carries a connector makes the session read the whole conversation again, so do it between tasks; a plugin of only skills does not.

**Cache gone cold.** A session's saved context lasts about an hour on a subscription. When the session was quiet for an hour or more and the next message wrote 20,000 or more cache tokens, that is counted as a rebuild. Shorter breaks cannot be told from normal work in the 5-minute readings, so they are not counted. On an API key or usage credits the cache lasts only 5 minutes, so this row understates there.

**Woke by itself.** Busy stretches that began with no prompt typed since the session last stopped (or, with no stop on record, in the 10 minutes before): loops, check-ins, messages from other sessions. It starts counting at the first prompt CodeWorks recorded for the session, and needs at least 3 such stretches. A loop's firing may itself be recorded as a prompt, and then it does not show here.

## Tips and limits

- The token rows look back at most 8 days (the length of CodeWorks' 5-minute record), and the connector and plugin rows look at the session's transcript, which Claude Code deletes after 30 days by default. Each row says which.
- Every list is stamped with the Claude Code version this server has now (a session started before an update may run an older one). The format of `/context` and the plugin list can change between versions; when a figure cannot be read, the row is left out and the list says why.
- The all-sessions card leaves out the sessions of CodeWorks' own tests (and the always-on sessions, where the server has any), and sessions you hid unless hidden ones are shown. It lists the 30 biggest; when more sessions used tokens, a line under the list says how many were left out. It reads no transcripts, so it shows only each session's top rows from the rules, cache and woke-by-itself readings, without fixes and without the connector and plugin rows; the fixes are in the session's own window.
- This is an assumption the first version makes: shares are of the context window or of the session's own new tokens, not of your plan's meter, because CodeWorks cannot see how the plan weighs each kind of token. The fuel meters in the top bar show the plan.
- The feature starts no Claude run of its own beyond the plugin-list lookup that Tools & connectors already makes, and uses no usage.

## Related

- [Tools & connectors](help:tools)
- [Fuel forecast](help:fuel-forecast)
- [Home](help:home)
- [Features and switches](help:features)
