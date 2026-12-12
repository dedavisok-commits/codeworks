---
id: role-presets
title: Role presets and a first project
kind: feature
feature: role-presets
covers:
  - server/src/features/role-presets/
  - web/src/features/role-presets/
keywords: role, role presets, starting role, guide me, show me everything, beginner, student, first project, guided first project, first real project, short window list, show all windows, cheaper model, starting layout, python3 http.server, my-first-page
stamp: d13506c85eb9
---
# Role presets and a first project

A new CodeWorks has many windows and a ribbon built for a very wide screen. Role presets give a new person a way in: on first arrival a card on Home asks **How do you want to start?**, and offers a small **guided first project** to try. Settings › Features has one switch for the Education group, which this belongs to; it is on in a new server. Turning it off puts the full window list and the standard layout back at once and hides the card.

## How to open it

- **The choice:** the card at the bottom of Home's project list, the first time (and Settings › Features › **Role presets and a first project** later).
- **The first project:** Home, the card **Your first project** after choosing Guide me; or **New project** › **Guided first project**.

## Walkthrough

1. On Home, read the card **How do you want to start?** and click **Guide me** or **Show me everything**.
2. **Guide me** keeps the Add window menus short (the Conversation, Terminal, Preview, Plan, To-do, Changes, Files and the inbox windows), makes a project with nothing saved open in a simple layout (the Conversation over the Terminal, then Preview, then the Plan), gives the first-run tour a **Preview** step in place of the one about window groups (the same number of steps), and sets new sessions to the Sonnet model, Accept file edits (Claude asks before it runs a command), Bypass off and no Coordinator.
3. **Show me everything** as a first choice changes nothing: every window in the menus, the standard layout, your settings as they are. (Picked later, after Guide me, it puts back the defaults Guide me set: step 7.)
4. After Guide me, the card **Your first project** offers **Start the guided project**. It makes a folder (my-first-page), starts a session in it and opens it. Claude's first message says you are new, asks you **one multiple-choice question** (so you meet a question card on day one), finds why the button on the page does nothing, fixes it with you, starts a small web server (bound to this server only, 127.0.0.1, never open to the network) and shows the page in Preview. It takes about 15 minutes and uses a few turns of your own Claude plan.
5. If Claude isn't signed in on the server (you pressed "Do this later" on Sign in to Claude), the card says so and the button stays off until you sign in under Settings › **Sign in to Claude** ([Sign in to Claude](help:claude-signin)).
6. **Not now** hides the offer in this browser. **New project** › **Guided first project** makes the same project whenever you like.
7. To change your mind, open Settings › Features, find **Role presets and a first project** and pick the other choice. Choosing **Show me everything** after Guide me puts back the model and permission defaults Guide me set, except any you changed since.

## What each part does

- **Every window stays one click away.** The short list ends with **Show all windows (N more)**; it lists everything (and **Show the short list** goes back). Windows already on a worksheet and saved layouts are never touched. The Terminal stays in the list and the layout for every role: a question that can't be answered in the Conversation window needs it.
- **Only you choose.** The choice changes CodeWorks' defaults, so a call from a Claude session is refused. It is saved in this CodeWorks and applies on every device.
- **The starter** is three plain files (a page, its style and a script with one wrong name). It is made in the project's first commit with a note under Project notes in its CLAUDE.md that tells Claude to explain things in plain words. Nothing in it touches `.claude`, hooks or settings.
- **Preview** shows the page because the session starts it with `python3 -m http.server`, which every server has; the optional PHP and MariaDB pieces are not needed. A server with no Python 3 refuses the guided project before anything is made.

## Assumptions (the teaching parts are built on written assumptions)

- **Two choices, not four roles.** The idea proposed Student, Hobbyist, Professional and Teacher; it also laid out a better alternative (two choices), which the plan takes: half the setups to test and explain, and no invented difference between Hobbyist and Student or a Teacher setup with nothing behind it yet. Adding a role is a line in one table.
- **Accept file edits for Guide me**, rather than Ask me first: edits go through, commands still ask. A student who finds that too quiet or too noisy changes it in Settings.
- **Sonnet** as the cheaper model, because two Opus sessions would drain a student's plan.
- **15 minutes** is an estimate, not measured with real beginners; the idea asks for that test (a first-time user) before the Help is final.
- **No before-and-after step.** The idea's comparison needs Chrome, an option that is off by default; this project does not use it.
- **Help pictures** are not made yet; the screen can differ by role, so they will be retaken from the Guide me layout with this topic.

## Tips and limits

- The full tour for "Show me everything" is the one in [Window groups and the first-run tour](help:window-groups).
- A folder named my-first-page that exists already gets the next number (my-first-page-2).
- The role is about what you see first, not what you may do.
- Turning the feature off puts the full window list and the standard layout back, but leaves the session defaults Guide me wrote (Sonnet, Accept file edits, Bypass off, no Coordinator) as they are. To put them back, choose **Show me everything** first, or change them in Settings.
- With Guide me, **Layout** › **Reset to the Guide me layout** gives the simple starting layout; its Preview and Plan spots hold only windows on the short list.

## Related

- [New project](help:new-project)
- [Layouts and templates](help:layouts)
- [Windows in a worksheet](help:windows)
- [Features and switches](help:features)
