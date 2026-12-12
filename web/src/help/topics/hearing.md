---
id: hearing
title: When CodeWorks can't hear Claude
kind: feature
covers:
  - web/src/win/parts/HearingAlert.tsx
  - web/src/win/parts/hearing.ts
  - web/src/win/parts/HeardLine.tsx
  - server/src/services/hearing.ts
  - server/src/routes/hearing.ts
  - server/src/routes/hooks.ts
  - server/src/services/sessionKeys.ts
  - server/src/lib/hearEvents.ts
  - server/src/services/claudeVersion.ts
  - server/src/lib/plainLink.ts
  - server/src/services/compat/
keywords: elicitation, mcp question, connector asks, permission denied, auto mode refused, instructions loaded, config change, settings changed, file changed, newer events, optional events, session key, own key, each session's key, can't hear claude, cannot hear, not hearing, hooks missing, hook key, key file, wrong key, token, refused, refused calls, bridge, bridge mod, heard, hooks heard, silent, quiet, frozen status, statuses stuck, no needs you, port, reinstall, restart session
screenshots: v2-hearing-step-card.png, v2-hearing-step-heard.png, v2-hearing-step-alert.png, v2-hearing-step-flag.png
stamp: 9b8425561113
---
# When CodeWorks can't hear Claude

Everything CodeWorks shows about a session (its status, the needs-you flash, the Activity feed, the To-do meters, Ask AI) comes from two places: the [hooks](help:glossary#hooks) CodeWorks put into Claude Code's settings, which report each prompt and tool call, and the [bridge mod](help:glossary#bridge-mod) inside each session CodeWorks starts. Both only get in with CodeWorks' own key. When a hook goes missing or a key stops matching, CodeWorks used to go quiet with nothing on screen saying so. Now it tells you.

## How to open it

- It comes to you: a flashing red **CodeWorks can't hear Claude: … · Fix in Settings** in the [top bar](help:top-bar) while something is wrong.
- Settings › **Claude Code hooks** shows the full check at any time ([Settings](help:settings)).
- Each session's [Status & helpers window](help:status) has a **Heard** line for that session.

## Walkthrough

1. **See the alert.** For example "CodeWorks can't hear Claude: 3 hooks missing since 2:05 PM · Fix in Settings". Point at it for every problem, followed by how to fix it: "Settings › Claude Code hooks › Reinstall puts the hooks and keys right. A session that started with a wrong key keeps it until it is restarted."

   ![1: the red alert in the top bar, shown here with a made-up problem](shot:v2-hearing-step-alert.png)
2. **Click it.** Settings opens at the **Claude Code hooks** card. Its **Status** says **Installed, but CodeWorks can't hear them** when every hook is there but a key or the port is wrong, or calls were refused for a wrong key in the last 10 minutes, and the rows under it say which: **Key in the settings**, **Key file the hooks send**, **Port** and **Refused calls**.

   ![2: the hooks card's Status and the rows under it (Key in the settings, Key file the hooks send, Refused calls) that say which part is wrong, here with everything fine; 3: Reinstall (not clicked for this picture)](shot:v2-hearing-step-card.png)
3. **Click Reinstall.** It puts every hook back and writes both keys again. CodeWorks looks again straight away, and the alert goes once nothing is wrong.
4. **Restart the sessions whose bridge went quiet.** A session keeps the key it started with for its bridge calls, so one that was running when the key changed is still refused (its step checklist line and Ask AI don't get through). Its hooks keep coming, so its **Heard** line says in red "The bridge has been quiet for 5 min while hooks keep coming. If the title bar says calls are refused for a wrong key, restart this session: its bridge keeps the key it started with." (the title bar there is the top bar's alert). **End** it and **Resume** it from [Home](help:home). While calls were refused in the last 10 minutes, Settings says the same under **Refused calls**: "Refused calls are counted for CodeWorks as a whole, not by session. A session that started with a wrong key keeps it: after Reinstall, restart any session whose Heard line says its bridge has gone quiet."

   ![4: a session's Heard line with the red line under it (made up for the picture)](shot:v2-hearing-step-flag.png)
5. **Check a single session** any time in its Status & helpers window: "hooks heard 4 s ago · bridge 12 s ago".

   ![5: a session's Heard line in its Status & helpers window](shot:v2-hearing-step-heard.png)

## What each part does

- **The regular check**: every minute (and each time Settings opens or Install or Remove runs), CodeWorks reads Claude Code's settings file (`~/.claude/settings.json`) and the small key file its hooks send with each report, and compares both keys with its own. It only reads them: it never changes either file. Changing them is **Install**, **Reinstall** or **Remove** in Settings, and whenever CodeWorks starts and finds its own hook entries of the kind before session keys, it brings those entries up to date by itself (see **Each session's own key** below).
- **What it can find**, in the alert's words:
  - "CodeWorks' hooks aren't in Claude Code's settings" or "3 hooks missing"
  - "the key in Claude Code's settings isn't CodeWorks' key" or "Claude Code's settings have no key for CodeWorks" (the bridge mod uses that key)
  - "the key file the hooks send doesn't hold CodeWorks' key", "… is missing or empty" or "… can't be read"
  - "the hooks send to port 7601, not 7600" (they report to another CodeWorks)
  - "CodeWorks' hooks are an older kind (Settings › Claude Code hooks › Reinstall)": hooks from before session keys, which send only the shared key; a session with its own key can't get in with that one. **Reinstall** fixes it.
  - "Claude Code's settings file can't be read"
  - "12 calls refused for a wrong key": reports or bridge calls from this box that came with no key, another one, or a session's own key naming a different session. They show for 10 minutes after the last one.
- **since …**: when this CodeWorks first saw the problem (counting from when it last started).
- **Refused calls** are only those from this server itself with a missing or wrong key; anything that came in through Apache from another device isn't counted. A refused hook is still answered the usual way, so it never changes what Claude Code does. They are counted for CodeWorks as a whole, never for a session: without the key, the session a call names is only its own word, and any program on this box could otherwise make a healthy session say "Restart this session".
- **Each session's own key**: every session CodeWorks starts on this server gets a key of its own (a new one each time it starts, resumes, restarts or moves account), kept in a small file only that session is told about. Its hooks and its bridge send that key, and CodeWorks lets a call in only for the session the key belongs to: one session can no longer speak for another just by naming it. The key ends with its session. Claude started outside CodeWorks (a terminal, an automatic desk) still reports with the shared key, as before. Sessions that were already running when this came in keep using the shared key until they end, for 7 days at most; after that, restart any whose **Heard** line says its bridge has gone quiet.
- **Heard** (Status & helpers): when this session's hooks and its bridge were last heard. A red line under it flags a session where one of the two has gone silent for 3 minutes while the other keeps coming (only calls that were let in count, so nothing sent without the key can flag a session): no hooks while the bridge says Claude is working, or no bridge while hooks keep coming. The bridge's check-in every 15 seconds while the session is idle doesn't count as working, since an idle session sends no hooks.

## Newer events: what CodeWorks no longer has to guess

Besides the first 17 hook events, CodeWorks listens to five that newer Claude Code versions send (Settings › Claude Code hooks › **Newer events**). Each replaces a place where CodeWorks used to read the terminal screen, wait for a late notice or know nothing:

- **An MCP connector asks a question** (Elicitation). The session shows **Waiting for your answer** at once, with the connector's name and its question ("asker asks: Which colour?"), or "my-server asks you to sign in (auth.example.com)" and the sign-in link. The notice Claude Code sends about the same question comes about 6 seconds later and says less, so the first one is kept. When the question is answered or dropped, the session goes back to working: the "response" and "complete" notices no longer count as a new question. Only the connector's name, the question and the link are kept; a form is reduced to the names of its fields, and anything typed into it is never seen. A sign-in link is kept in the Activity row only while the question is open; afterwards the row keeps the address without what follows a "?" (where a one-time code would be).
- **Auto mode refused a command** (PermissionDenied). A row in [Activity](help:activity): "Auto mode refused: Running: rm -rf /tmp/build — [Irreversible Local Destruction]". The refusal stands and Claude carries on; CodeWorks only shows it, joined to the step it refused (marked "refused"), and that step stops counting as running. Anything in the command or the reason that looks like a key is taken out first.
- **A rules file loaded** (InstructionsLoaded). One row per session start (not one per file): "4 rules files loaded (at start): CLAUDE.md, … and 2 more". Rows for files loaded later (a nested CLAUDE.md, a rule matched by a path) are merged the same way.
- **Settings changed under a running session** (ConfigChange). A row in Activity (and in the Timeline) and the **Settings changes** line in Settings, with which file. CodeWorks' own Reinstall or guard install is marked "CodeWorks updated its hooks in your Claude Code settings" in Activity and left out of the Timeline and the Settings line.
- **CLAUDE.md or .mcp.json changed** (FileChanged): "CLAUDE.md changed while this session runs", once for the project however many of its sessions are running. Claude Code watches only the file names the hook names, so these two are the only ones.

None of the three file events (rules loaded, settings changed, file changed) counts as Claude working, as having heard from Claude, or as proof that Claude is running, so an idle session isn't made to look busy by a settings change. A Claude Code that doesn't know them gets none of them and shows no warning.

## Tips and limits

- If the key file the hooks send is ever overwritten with another key, CodeWorks turns away every hook; without this check nothing on screen would say so. This shows such a thing within a minute.
- It checks this server only.
- A session being closed, by you or as a finished [helper session](help:helper-sessions), sends its last hooks after its key has gone. Those are dropped without counting as refused calls.
- The counts and heard times start afresh when CodeWorks restarts.
- A test copy of CodeWorks running on its own port with its own key shows the alert too, correctly: Claude Code's hooks report to the main CodeWorks, not to it.
- The keys themselves are never shown anywhere; only whether they match.
- Every session runs as the same Linux user, so a program that sets out to read another session's key file still can: the keys stop a session from simply naming another one, not a determined program on the box.

## Related

- [The top bar](help:top-bar)
- [Settings](help:settings)
- [Status & helpers window](help:status)
- [Ask AI window](help:askclaude)
