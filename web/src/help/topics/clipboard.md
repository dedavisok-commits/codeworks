---
id: clipboard
title: Clipboard history
kind: feature
covers:
  - web/src/win/parts/ClipboardHistory.tsx
  - web/src/lib/clipboard.ts
  - server/src/routes/clipboard.ts
  - server/src/lib/secretish.ts
  - web/src/panels/Terminal/index.tsx
  - web/src/win/parts/BrowserView.tsx
  - server/src/services/browser.ts
  - web/src/panels/registry.ts
  - server/src/services/control/box.ts
keywords: clipboard, copy, copied, paste, history, pin, pinned, search, password, secret, key, hidden, show, ctrl+c, ctrl+v, copy on select
screenshots: v2-clipboard.png, v2-clipboard-step-open.png, v2-clipboard-step-search.png, v2-clipboard-step-pasted.png, v2-clipboard-step-pin.png, v2-clipboard-step-hidden.png
stamp: 1af4bd5a32c4
---
# Clipboard history

CodeWorks remembers everything you copy inside it: the last 50 copies (another number can be picked in [Data and retention](help:retention)), plus up to 50 you pin. Open the list, find what you copied and click it to paste it where your cursor was. Anything that looks like a password or a key is kept but hidden until you ask to see it.

## How to open it

- The clipboard button in the title bar, on the right between the usage meters and the reload button: "Clipboard history: what you copied in CodeWorks".
- **Clipboard** in the Conversation window's toolbar: "What you copied in CodeWorks: pick one to paste it here". Your pick goes into the message box.
- In the Terminal window: right-click › **Clipboard history…**. Your pick goes into the terminal.

## Walkthrough

1. Copy things as you normally would: the Copy buttons anywhere in CodeWorks, Ctrl+C or Ctrl+X in text boxes, the chat, Notepad and the file viewer, and copying in the Terminal window.
2. Click in the place you want to paste into: the message box, a note, any text box, the terminal, the file editor while you're editing, or the page in the Browser window.
3. Open the list. Its top line says where a pick will go, for example "Click an item to paste it into the message box" (or "… into the terminal", "… into the note"), or "Click an item to copy it" when no place to paste is selected.

   ![2: your cursor in the half-typed message in the message box; 3: the Clipboard button in the toolbar, and the list that opens above it, whose top line says where a pick will go](shot:v2-clipboard-step-open.png)

4. Type in **Search what you copied…** to narrow the list down.

   ![4: typing in the search box narrows the list to the items that match](shot:v2-clipboard-step-search.png)

5. Click an item, or move to it with the arrow keys and press Enter. It is pasted where your cursor was, and the list closes.

   ![5: after the click, the item is in the message box where the cursor was, and the list has closed; nothing is sent until you press Send](shot:v2-clipboard-step-pasted.png)

6. Pin the ones you use often: click the pin on the item. Pinned items stay at the top under **Pinned** and never drop off the list.

   ![6: a pinned item under Pinned (its pin is blue), and the pin of an unpinned item under Recent](shot:v2-clipboard-step-pin.png)


![The clipboard list with one item: where it came from, how long ago, and its pin, copy and remove buttons](shot:v2-clipboard.png)

## What each part does

- **Clipboard** at the top, the line saying where a pick goes, and ✕ to close the list (your cursor goes back where it was). Esc closes it too, and so does clicking anywhere outside it.
- **Search what you copied…**: matches the text of ordinary items. Hidden items match only on where they were copied from, never on their text.
- **Pinned** and **Recent**: the two groups, pinned first.
- Each item shows where it was copied (Terminal, Conversation, Message box, Notepad, Files, Control, Design board, Browser, Status, Timeline, Future ideas, Plan, Waiting On You, Dev Console, Artifacts; in any other window, that window's short name, such as askclaude or errors; or CodeWorks for anywhere outside a window), how long ago, its length when it is over 400 characters, and its first three lines.
- The buttons on each item:
  - eye ("Show it"): shows the text of a hidden item (only on hidden items);
  - pin: "Pin: never drops off the list", or "Unpin";
  - copy: "Copy to the clipboard (without pasting)", so you can paste it with Ctrl+V anywhere, outside CodeWorks too;
  - bin: "Remove from the list".
- A hidden item shows a lock and "Hidden: looks like a password or key (N characters)". Clicking it still pastes it; the eye shows it in the list.

  ![A: the eye, which shows the text of a hidden item (the lock line); B: copy, to put it on the clipboard without pasting; C: the bin, to remove it from the list](shot:v2-clipboard-step-hidden.png)

- "Nothing copied yet. Anything you copy in CodeWorks shows up here." on an empty list, and "Nothing matches." when the search finds nothing.
- After a click it may say, for a few seconds at the top right: "No text box was selected, so it was copied: press Ctrl+V where you want it." or "Too long to type into the Browser window page, so it was copied: press Ctrl+V there."

### What counts as a copy

- Saved: the Copy buttons in CodeWorks (in messages, code blocks, answers, Notepad, the Control tab and the like); Ctrl+C, Ctrl+X and the browser's own Copy in the chat, in text boxes, the message box, Notepad and the Files window; the Terminal window (Ctrl+Shift+C, copy-on-select, and text a program running in the terminal puts on the clipboard); the Control tab; text from the Design board's copy buttons.
- In the terminal with copy-on-select (Settings › Copy on select), only the selection your drag ends with is saved, not every step of the drag.
- Not saved: copies made in other programs (a web page can't watch the Windows clipboard), in the page shown in the Preview window or the page inside the Browser window; anything in a password box; the matches the terminal's search highlights; shapes on a Design board; anything over 1 MB.
- Copying the same text again moves it back to the top instead of adding it twice, and the same text copied twice within 2 seconds counts once.

## Tips and limits

- The list is kept in CodeWorks' own database on this server, not in the browser, so your PC, laptop and tablet all see the same list.
- Up to 50 pinned items: "You already have 50 pinned items; unpin one first". Unpinning an item counts as using it, so it goes to the top of Recent.
- What gets hidden: text that looks like a password, key or token. That includes known key formats, settings like NAME=value that hold secrets, logins inside web addresses, long random strings, passwords typed into commands (MySQL's IDENTIFIED BY '…', sshpass -p, piping a password into sudo -S and the like), a single word that looks like a password, and any run of more than 1,024 characters without a space. It would rather hide too much than too little. A git commit id (or a similar id) copied on its own is not hidden; inside longer text, a long string of letters and digits like that can still make the item hidden.
- Hidden items are stored as you copied them. The list and the search never send their text to your screen; only the eye or a paste fetches it.
- If no text box is selected when you click an item, it is copied instead, for you to paste with Ctrl+V. The Browser window's page takes at most 100,000 characters at a time; longer text is copied instead. While the [Flows](help:flows) feature is recording that window, text pasted into it is read by the recorder, kept only in memory until you review it, and dropped when it goes into a password field or looks like a key.
- The narrow phone layout has no Clipboard list.

## Related

- [Conversation window](help:conversation)
- [Terminal window](help:terminal)
- [Notepad window](help:notepad)
- [Files window](help:files)
- [The top bar](help:top-bar)
- [Settings](help:settings)
