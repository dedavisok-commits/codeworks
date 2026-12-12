---
id: shortcuts
title: Keyboard shortcuts
kind: feature
covers:
  - web/src/shell/Shortcuts.tsx
  - web/src/layout/dock.ts
  - web/src/panels/Terminal/index.tsx
  - web/src/win/parts/Composer.tsx
  - web/src/win/screens/owner.ts
  - web/src/panels/Composer/
keywords: ctrl+v, keyboard, shortcuts, keys, hotkeys, key combinations, cheat sheet, question mark, help keys, G then, N, new session, Esc, escape, Enter, send, new line, Ctrl+Enter, Ctrl+Shift+C, copy, Ctrl+Shift+V, paste, Ctrl+Shift+F, search, Ctrl+S, save, F5, reload
screenshots: v2-shortcuts-step-sheet.png
stamp: b4fb7ad5742f
---
# Keyboard shortcuts

CodeWorks has a few keys that work anywhere in the main window, plus keys inside particular windows. Press **?** for the cheat sheet; this page also says what each key really does today.

## How to open it
- Press **?** (Shift and the / key) in the main CodeWorks window while you are not typing in a box or the terminal. The **Keyboard shortcuts** sheet opens.
- Close it with **?** or **Esc** again, with **Close** or ✕, or by clicking outside it.

## Walkthrough
1. Click an empty part of the page, so you aren't typing anywhere, and press **?** to see the cheat sheet.
2. Press **N** to open the New session dialog.
3. Press **G**, let go, then press a second key within a second and a half to jump somewhere: **G** then **A** for the Activity page, **G** then **,** for Settings (the full list is below).
4. Press **Esc** to close the cheat sheet or another open dialog.
5. In the Conversation window's message box, **Enter** sends, **Shift+Enter** starts a new line, and a **/** at the start lists Claude Code's commands.
6. In a Terminal window, **Ctrl+Shift+C** copies, **Ctrl+V** or **Ctrl+Shift+V** pastes and **Ctrl+Shift+F** searches what has scrolled by.

   ![2: N; 3: G then a letter (G then A, G then ); 4: Esc; 5: the Prompt panel group, whose keys are the message box's keys on the PC; 6: the Terminal group](shot:v2-shortcuts-step-sheet.png)

## What each part does
**The cheat sheet** (**Keyboard shortcuts**) has three parts, "Anywhere (not while typing in a box or the terminal)", "Terminal" and "Prompt panel" (and a "Search" part between the first two while the Do Anything box is on), and ends with "Press ? or Esc to close." and **Close**. Some of its names come from CodeWorks' first version (Dashboard, Needs You, Prompt panel). Here is what each key does today on the PC.

**Anywhere in the main window** (not while typing):
- **?** ("Show this cheat sheet"): opens or closes the cheat sheet.
- **N** ("New session"): opens the New session dialog.
- **T** ("Triage Run"), listed on the cheat sheet only while the [Triage Run](help:triage-run) feature is on: starts a walk through everything waiting on you, the longest wait first. A **T** pressed right after **G** is the Terminal shortcut below, not this.
- **G** then **D** ("Open Dashboard"): goes to Home.
- **G** then **A** ("Open Activity"): goes to the Activity page.
- **G** then **T** ("Open Terminal"): goes to Sessions, on the worksheet of the session you were last in (or else the first running session).
- **G** then **F** ("Open Files"), **G** then **B** ("Open Design Board") and **G** then **P** ("Open Preview"): go to Sessions, on the worksheet of the session you were last in. They don't add a window. If the session you were last in has ended, these keys (and **G** then **T**) may do nothing: click **Sessions** instead.
- **G** then **S** ("Open System"): goes to the Activity page, whose right half is the System pane.
- **G** then **H** ("Open Sessions (History)"): goes to Home, where the sessions list is.
- **G** then **Y** ("Open Needs You"): goes to Home, where the Needs you card is.
- **G** then **,** ("Open Settings"): goes to Settings.
- **Esc** ("Close the open dialog"): closes the cheat sheet or the dialog that is open.
- **Ctrl+K** ("Open the Do Anything box"), listed under "Search" on the cheat sheet only while the [Do Anything box](help:do-anything) feature is on: unlike the keys above it also works while you are typing in the Conversation window's message box. It never works inside a terminal, a code editor, the Browser window's page or while a dialog is open.

**Terminal** (in a Terminal window):
- **Ctrl+Shift+C** ("Copy selection"): copies the selected text; it also goes into [Clipboard history](help:clipboard).
- **Ctrl+V** ("Paste (Settings can send it to the program instead)"): pastes, as in Windows Terminal. With Settings › **Ctrl+V in the Terminal** set to **Send to the program**, it goes to the program as a key instead. (The picture above was taken before this row was added: it sits above Ctrl+Shift+V.)
- **Ctrl+Shift+V** ("Paste"): pastes, whatever that setting says.
- **Ctrl+Shift+F** ("Search the scrollback"): searches the text that has scrolled by. In the search box, **Enter** finds the next match, **Shift+Enter** the one before, and **Esc** closes the search.
- **Ctrl+=**, **Ctrl+-**, **Ctrl+0** ("Larger font", "Smaller font", "Reset font size"): these work only in the phone layout's Terminal. A Terminal window in a worksheet passes them on to the browser; use the window's **−** and **+** instead.

**Prompt panel**: its three lines (**Ctrl+Enter** sends, **/** at the start opens the command list, **Ctrl+Up** and **Ctrl+Down** go through earlier prompts) are for the phone layout's Prompt tab. On the PC, the Conversation window's message box works like this:
- **Enter**: send. **Ctrl+Enter** sends too.
- **Shift+Enter**: a new line.
- **/** as the first character: lists Claude Code's commands and skills as you type. **↑** and **↓** move through the list, **Tab** or **Enter** picks one.
- **Ctrl+V** with a picture or file on the clipboard (a screenshot, say): saves it on this server with this session and puts its path in the box. Plain text pastes as usual.
- Earlier messages are in the **History ▾** menu above the box; there's no key for them.

**Keys inside other windows** (not on the cheat sheet):
- [Notepad](help:notepad): **Ctrl+S** saves at once (it also saves as you type); **Tab** types a tab.
- [Files](help:files), while editing a file: **Ctrl+S** saves it.
- [Style guide](help:style): **Ctrl+S** saves the guide.
- [Ask AI](help:askclaude): **Enter** asks, **Shift+Enter** is a new line, **Esc** stops editing a question.
- [Up next](help:upnext): **Enter** adds a job (or saves the one you are editing), **Shift+Enter** is a new line, **Esc** stops editing a job.
- [Waiting On You](help:waitingonyou), in a task's **Ask…** box: **Ctrl+Enter** sends the question, **Enter** is a new line, **Esc** closes the box without sending.
- [Clipboard history](help:clipboard) list: **↑** and **↓** move, **Enter** pastes the one picked, **Esc** closes the list.
- Renaming a worksheet tab: **Enter** saves the name, **Esc** cancels.
- The **Layout** menu's number wheels: **↑** and **↓** change the number by one.
- A line in the Activity feed: **Enter** or **Space** opens or closes it.
- The [Design board](help:design) list of boards: **/** or **Ctrl+F** goes to the search box, and typing a letter starts a search.
- A Design board's presentation: **→**, **↓**, **Space**, **Page Down**, **Enter** or **N** for the next slide; **←**, **↑**, **Shift+Space**, **Page Up**, **Backspace** or **P** for the one before; **Home** and **End** for the first and last; a slide number then **Enter** to jump to it; **L** for the laser pointer; **B** or **W** to switch between a black and a white background; **F** for full screen; **G** or **O** for the overview of all slides; **Esc** to close.
- The [Mark up](help:markup) editor: **Ctrl+Z** undoes the last mark, **Ctrl+Y** (or **Ctrl+Shift+Z**) redoes it, **Esc** closes it without saving (with marks on the picture it asks first; Esc again closes); while typing words on the picture, **Enter** places them and **Esc** drops them.
- The [Browser](help:browser) window (click the page first): every key goes to the page it shows; **Ctrl+V** types your clipboard's text into the page.
- **F5** or **Ctrl+R** anywhere: the browser's own reload. The extra screens wait for the main window to come back.

## Tips and limits

- The one-key shortcuts (**?**, **N**, **T**, **G** then a letter) can be turned off on a device in Settings › Accessibility ([Accessibility](help:accessibility)).

- While you are [presenting](help:projector) the keyboard shortcuts and the Ctrl+K box are off. They come back when you exit.
- The one-key shortcuts (**?**, **N**, **G** …) don't work while you're typing in a box, in the terminal, in a code editor or in a Browser window's page, or while a dialog is open: there the keys belong to what you're typing in.
- After **G** you have a second and a half to press the second key.
- They work in the main window only, not on Screen 2 or Screen 3.
- There's no key to switch worksheet tabs; click the tab.
- The cheat sheet still uses the first version's names (Dashboard, Needs You, Prompt panel); this page says what the keys do now.

## Related
- [Conversation window](help:conversation)
- [Terminal window](help:terminal)
- [Clipboard history](help:clipboard)
- [Sessions and worksheet tabs](help:sessions)
- [Activity page](help:activity-page)
- [Settings](help:settings)
