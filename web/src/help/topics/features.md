---
id: features
title: Features and switches
kind: feature
covers:
  - server/src/features/loader.ts
  - server/src/features/launch.ts
  - server/src/features/newProject.ts
  - server/src/features/telemetry.ts
  - server/src/features/timeout.ts
  - server/src/routes/features.ts
  - web/src/features/state.ts
  - web/src/panels/Settings/Features.tsx
slots: settings.card
keywords: features, feature switch, switches, turn on, turn off, optional, add-on, education, safety, engineering, sessions and cost, server, always on, not loaded, settings card, new sessions only, stops at once, only you, refused, 403, android tools, openclaw, other boxes, part of another feature
stamp: 00d523fbabfe
---
# Features and switches

Most of what CodeWorks can do beyond the basics is a **feature**: one optional piece with its own folder, its own windows and buttons, and (for most) a switch. Settings › **Features** is where the switches are. A copy of CodeWorks starts with each feature in its starting state, and you change only the ones you want different.

## How to open it

- **Settings** in the top menu › the **Features** card (below Console helper).

## Walkthrough

1. Open **Settings** and find the **Features** card. Under its title it says: "Turning a feature off stops it at once. Turning it on reaches sessions started after this change."
2. Find the feature in its group: **Safety**, **Engineering**, **Education**, **Sessions and cost**, **Server** or **Add-ons**. Each row is a tick box, the feature's name and one sentence on what turning it on does.
3. Click the tick box. The change is saved on this CodeWorks and every device you open it from sees it at once.
4. While a feature is on it may show a small card of its own settings right under its switch. Change them there; they are saved when the card says so.

## What each part does

**A switch.** Off stops the feature at once: its buttons, windows and other places on screen go, its background work stops, and anything else that asks it for something is told "Not found". Its saved data stays, so turning it on again picks up where it was. On shows its buttons and windows at once. What a feature adds to the start of a Claude session (its [launch part](help:glossary#launch-part): a setting, an extra instruction, a helper behind the scenes; [New session](help:new-session) says what CodeWorks checks) reaches only sessions started or restarted after the change: a session that is already running keeps what it was started with until it restarts. One kind of start-up addition is more tightly held than the rest: asking for Claude Code's own [telemetry](help:glossary#telemetry) is open to the [Usage ledger](help:usage-ledger) alone, CodeWorks writes every value itself (it is aimed only at this server, with prompts and tool content off), and it can't be used to change hooks or permissions.

**New project options.** A feature can add a row to the New project dialog (Project recipes does). What it adds is asked for only when the row has a value and the feature is on; if the feature refuses (a recipe that no longer matches what was saved, say), or has been turned off meanwhile, New project stops before it makes anything and says why, rather than hand back a project without what you picked. An option's files can never be settings, hooks, MCP servers or private instructions for Claude Code: a new project refuses files under any `.claude` or `.codeworks` folder, `.mcp.json` and `CLAUDE.local.md`, and the folders that hold logins.

**A switch never stops a session.** Turning a feature on or off never stops, blocks or refuses starting, restarting or running a session. A feature that breaks is skipped and the session goes on without it.

**Starting state.** Each feature says whether it starts on or off. **Safety** features start on. Only a switch you change is remembered; put one back to its starting state and CodeWorks forgets the change.

**Education.** One switch for the whole group, with its features listed under it. It starts on: this edition is meant for students and teachers.

**Always on** (folded away at the bottom): features with no switch, listed so you can see what they are. A feature that is part of another (Mobile test flows is part of Android tools) has no switch of its own: it is on only while that one is on, and isn't listed while that one is off.

**Android tools, OpenClaw and Other boxes** (under **Add-ons**) are parts of CodeWorks with a switch each: the Phone, Logcat, Android builds and Mobile flows windows with the phone badge ([Android tools](help:android)), the Control page's OpenClaw column ([The Control page](help:control)), and sessions on other computers ([Other boxes](help:other-boxes)). Turned off, nothing of them shows or runs.
All three start off in a new CodeWorks; turn one on when you need it.

**Not loaded**: a feature CodeWorks refused to start, with the plain reason (a broken start-up step, a route that clashes with another). The rest of CodeWorks carries on without it, and it can't be switched on.

**Switched on, but its background work didn't start.** A feature that is on but whose background work failed to start (or took too long) shows this in red, with the reason: under its switch, or under its line in the Education list or the **Always on** list (which then opens by itself). The switch stays on and its buttons show. To try again, turn its switch off and on; for an Education feature, turn the Education switch off and on; an always-on feature has no switch, so restart CodeWorks.

**Only you.** Changing a switch, the Education switch included, or saving a feature's settings needs proof that it came from your own browser: your signed-in login and its token, through Apache (the program holding the other end of the connection must be Apache's own, which a Claude session's programs are not, whatever headers they add), carrying Apache's stamp for one of your devices. On a clean server the Cloudflare Access pass stands for Apache. Anything else, a Claude session's programs included, is refused and nothing changes, and so is a call it cannot tell; the card shows the reason. This keeps a session from switching off a Safety feature that holds it, or changing a feature's settings. Seeing the switches and the settings is not limited. A session that can use sudo, or run code as www-data (for example a PHP page in a site Apache serves from a folder it can write), can get past it; this closes the way a session could act as you with only its own programs.

## Tips and limits

- A switch applies to this whole CodeWorks, not to one device or one project.
- If you open CodeWorks on two devices, a switch turned on one shows on the other straight away.
- A minute after it starts, and then once an hour, CodeWorks clears out old data that a feature keeps for a limited time, whether the feature is on or off.
- A feature that takes too long to set itself up at start-up (over 5 seconds) is listed under **Not loaded** instead of holding CodeWorks up.
- **Android tools**, **OpenClaw** and **Other boxes** are parts of CodeWorks itself that have a switch. If CodeWorks couldn't set up its features at all when it started, those three still follow their switch as last saved (or their starting state), so they don't go off just because the others weren't loaded. Their windows, buttons and Settings cards show as they run; the Features card lists them with their tick box greyed out until CodeWorks starts with its features loaded.
- A feature's settings are limited to 64 KB; a bigger save is refused with a plain message. If a feature's settings can't be read, its card says "<feature> couldn't load its settings." and reads them again at the next change.
- A card that can't draw says "<feature> couldn't draw its settings." and the rest of Settings stays as it is.

## Related

- [Settings](help:settings)
- [Mods window](help:mods)
