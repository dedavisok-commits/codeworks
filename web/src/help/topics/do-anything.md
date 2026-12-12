---
id: do-anything
title: Do Anything box
kind: feature
feature: do-anything
covers:
  - server/src/features/do-anything/
  - web/src/features/do-anything/
keywords: do anything, search, command palette, ctrl+k, find, jump to, quick open, search everything, search box, open a window, find a session, find a setting, find a project, run a command
stamp: 779277df0956
---
# Do Anything box

One box that finds a project, a session, a window, a command, a Help topic or a setting from a few plain words, and does it. Instead of hunting through the Add window menu, the tabs or the Settings page, press **Ctrl+K**, type what you want ("files", "theme", the name of a project) and press **Enter**. It is a switch in [Settings](help:settings) › Features, in the **Sessions and cost** group, on to start with.

## How to open it

- Press **Ctrl+K** (**Cmd+K** on a Mac) in the main window. It works from anywhere, including the Conversation window's message box.
- Or click the small **magnifying glass** in the top bar, next to the alert buttons. That is the way in on a tablet with no keyboard.
- Close it with **Esc**, by clicking outside it, or by pressing **Ctrl+K** again. Keeping Ctrl+K pressed down does not close it: only a new press does.

It does not open inside a [terminal](help:terminal) (Ctrl+K is Claude Code's own "delete to the end of the line" there), in a code editor, on a [Design board](help:design) (Ctrl+K adds a link there), in the [Browser](help:browser) window's page, or while any other dialog is open (the keyboard cheat sheet counts). Menus are not dialogs, and neither are the panels that block nothing, such as Clipboard history or the Before / after panel in a Preview window; a dialog left open in a window or page you cannot see does not stop it either. The Code window is a page inside a frame, so its keys never reach the box at all. Some browsers use Ctrl+K for their own search bar; CodeWorks asks the browser to leave it alone, and if yours does not, use the button.

## Walkthrough

1. Press **Ctrl+K**. A line to type in and a short list appear.
2. Type a word or two. Every word must begin a word in a row's name or in its hidden search words ("new ses" finds "New session", and so do "start" and "claude"; "dark" finds the theme setting; a session is also found by its project's name). The list refills as you type, grouped as **Sessions**, **Projects**, **Windows**, **Commands**, **Help**, **Settings** and **Past conversations**.
3. Under every row a line says in plain words what it will do. Read it first.
4. **Up** and **Down** move the highlight (the mouse does too). **Enter**, or a click, does the highlighted row and closes the box. The highlight stays on the row you chose even if other rows appear above it a moment later, so Enter never does something you did not see. A held-down Enter does nothing, and neither does an Enter that is part of typing with an input method. **Tab** stays in the box, and **Esc** puts you back where you were.

## What each part does

- **Sessions**: your running sessions that have a terminal here. Picking one opens its worksheet.
- **Projects**: up to two rows for a project. **New session in …** comes first and opens the New session dialog for that project; nothing starts until you press **Start**. **Continue last in …** (shown when the project has a conversation you typed in) reopens that conversation the way the Home button does, and asks first if it is running somewhere else or another session is working in that folder.
- **Windows**: always in A-to-Z order, whatever you type. Picking one adds that kind of window to the worksheet you have open, floating in front. With no worksheet open the row says "Needs a session worksheet to be open first" and does nothing.
- **Commands**: New session, Refresh, Keyboard cheat sheet, Show (or Stop showing) hidden sessions, and Go to Home, Sessions, Activity, Control, Settings or Help.
- **Help**: topics and glossary words that match. Picking one opens it in [Help](help:help).
- **Settings**: the sections of the Settings page, and one row per feature switch. The Education features share one switch, so they share one row, **Feature: Education**, found by "education" or by the name of any Education feature. Picking one opens Settings, scrolls to that section and outlines it for a moment. It changes nothing for you; only names are listed, never a value.
- **Past conversations**: after three letters and a pause of about three quarters of a second in typing, the same search of earlier conversations that [Home](help:home) uses. Picking one continues it, with the same two questions as Continue last.

## Tips and limits

- **Hidden sessions stay hidden.** Sessions you hid, and CodeWorks' own test sessions, are left out here exactly as on Home. The bottom of the box says how many hidden sessions were left out (a number, never their names; only the ones Show hidden sessions would add to the Sessions list for what you typed, so a hidden session that does not match is not counted). Pick **Show hidden sessions** to include them.
- **Nothing destructive is in the list.** No delete, no stop, no end, and nothing that types into a session or sends a prompt. A row that would start a session goes through the same dialog or the same questions as the button does.
- **Plain word search.** No AI: most rows come from lists the page already holds. The box makes two requests of its own: one when it opens, for each project's **Continue last**, and the past-conversation search, only after you type three letters or more and pause.
- **Past conversations show a title and a project, no snippet.** They are the same rows Home's list shows.
- **Settings sections** are found by their heading on the Settings page. If a section is not on this edition's page its row is not listed.
- Assumptions written down for this first version: Ctrl+K is the only key (a second key is added if yours clashes); the box is for the main window only, not Screen 2 or Screen 3.

## Related

- [Keyboard shortcuts](help:shortcuts): the cheat sheet lists Ctrl+K while this is on.
- [The Home page](help:home): hiding sessions, Continue last and the sessions list.
- [Settings](help:settings): the switch.
- [Help](help:help): where Help rows open.
