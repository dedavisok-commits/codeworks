---
id: notepad
title: Notepad window
kind: window
covers:
  - web/src/win/parts/Notepad.tsx
  - server/src/routes/notes.ts
  - web/src/win/parts/messageBox.ts
  - server/src/lib/privateFolder.ts
  - web/src/win/views/notepad.tsx
keywords: notepad, notes, note, scratch pad, jot, write, autosave, saves as you type, ctrl+s, give to claude, hand to claude, save as file, spec, docs, plain text, new note, rename, delete, changed on disk, keep mine, load theirs, private, password, key, secret, readable only by you
screenshots: v2-notepad.png, v2-notepad-step-type.png, v2-notepad-step-new.png, v2-notepad-step-give.png, v2-notepad-step-give-box.png, v2-notepad-step-saveas.png, v2-notepad-step-saved-copy.png, v2-notepad-step-reload.png, v2-notepad-step-conflict.png, v2-notepad-step-tidy.png, v2-notepad-step-delete.png
stamp: 1e3d8a02c96b
---
# Notepad window

A plain notepad for your own notes on this project: notes save as you type, are kept as files in the project, and one button hands a note to Claude. Claude can read and even edit them, and the Notepad picks up Claude's changes to the note you have open by itself.

![The Notepad window just after Claude edited the note: the reload message, the toolbar, the note, and its path at the bottom](shot:v2-notepad.png)

## How to open it

- It isn't in the standard layout. Sessions ribbon › **Add window** › **Notepad**: it appears floating in the middle; drag it by its header onto another window's edge to dock it.
- Or turn a window you already have into this one: click the window's name at its top left (the name with ⌄) and pick **Notepad**.
- It works for sessions in a [project](help:glossary#project). In a [folder session](help:glossary#folder-session) (one whose folder isn't a project) it says "This folder isn't a project" and keeps nothing.

## Walkthrough

1. **Open it.** It opens the note you used last in this project (as this browser remembers it), else the most recently changed note, else a new note called "notes" ("New note" at the top until you type).
2. **Type.** The note saves by itself a second after you stop typing: the status beside the buttons goes "Unsaved…", "Saving…", "Saved". **Ctrl+S** or the disk icon saves at once. Tab types a tab character.

   ![2: the note's text, which saves by itself; 2: the status (Unsaved…, Saving…, Saved); 2: the disk icon, to save at once; 3: the dropdown to switch notes; 3: New, to start another](shot:v2-notepad-step-type.png)

3. **Start another note.** Click **New**. It suggests a name with today's date ("note 2026-10-13"); change it if you like and click **Create**. Switch between notes with the dropdown at the top left.

   ![3: the New note box: a name (it suggests one with today's date; change it if you like), and Create](shot:v2-notepad-step-new.png)

4. **Give a note to Claude.** Click **Give to Claude**. The note is saved, then its file path goes into your [message box](help:glossary#message-box) in the Conversation window, without sending: add what you want Claude to do with it ("turn this into a plan") and press **Send**. Claude reads the file. The arrow beside the button has **Put its text in my message**, which puts the note's words in the message box instead of its path.

   ![4: Give to Claude and its arrow; 4: the arrow's menu, with its two choices: Put its path in my message (first) and Put its text in my message (second)](shot:v2-notepad-step-give.png)

   ![4: after Give to Claude, the note's path is in the Conversation window's message box, not sent; 4: Send, when you have added what you want](shot:v2-notepad-step-give-box.png)

5. **Turn a note into a project file.** Click **Save as file…**. It suggests `docs/<note name>.md` (spaces in the name become dashes); type another place inside the project if you like and click **Save copy**. The bar that confirms it has **Give that file to Claude**, which puts that file's path in your message box.

   ![5: the Save as file box: the place inside the project, and Save copy](shot:v2-notepad-step-saveas.png)

   ![5: after Save copy, the bar that confirms it, with Give that file to Claude](shot:v2-notepad-step-saved-copy.png)

6. **When Claude edits a note.** If you have nothing unsaved, the open note reloads within about 5 seconds (it checks only while CodeWorks is on your screen): '"notes" changed on disk (Claude may have edited it), so it was reloaded.' If you were typing at the same moment, nothing is overwritten: a warning bar (orange) says the note changed on disk and offers **Keep mine** (your text is saved over theirs) or **Load theirs** (their version replaces your typing).

   ![6: the reload message at the top, and the line Claude added](shot:v2-notepad-step-reload.png)

   ![6: when you were typing at the same moment: the warning bar with Keep mine (left) and Load theirs (right)](shot:v2-notepad-step-conflict.png)

7. **Tidy up.** The pencil renames the note; the bin deletes it after asking. Both are greyed out on a new note until it has been saved once.

   ![7: the pencil (rename) and the bin (delete)](shot:v2-notepad-step-tidy.png)

   ![7: the delete question for the same note: Cancel (left) or Delete (right)](shot:v2-notepad-step-delete.png)


## What each part does

**Toolbar, left to right**

- **Note** dropdown: every note of this project, most recently changed first.
- **New** ("A new note in this project"): the **New note** dialog: **Name**, **Cancel**, **Create**.
- Pencil ("Rename this note"): the **Rename note** dialog: **Name**, **Cancel**, **Rename**.
- Bin ("Delete this note"): asks 'Delete "<name>"?': "The note's file (<path>) is deleted. This can't be undone." **Cancel** or **Delete**.
- Status: **Saved**, **Unsaved…**, **Saving…**, **New note** (not saved yet), and in red **Not saved** (saving failed; it tries again every 5 seconds) or **Changed on disk** (see step 6).
- Disk icon: "Save now (Ctrl+S). Notes also save as you type."
- Font icon: switches between a fixed-width font (the default; every letter the same width) and the normal font ("Use a fixed-width font" / "Use the normal font"). Remembered in this browser. Spelling mistakes are underlined only in the normal font.
- Copy icon ("Copy the whole note"): copies the note to the clipboard ("Copied the note."), and into the Clipboard history. Greyed out while the note is empty.
- **Save as file…** ("Save a copy as a file in the project, e.g. docs/spec.md"): the dialog 'Save "<name>" as a file': "Where, inside <project>", "The note keeps saving to its own file; this is a copy of it as it is now.", **Cancel** and **Save copy**. If a file is already there, Save copy stops and shows a "<path> already exists: replace it" tick box: tick it and press **Save copy** again to replace that file. The copy must be inside the project and not inside `.git`; missing folders are made. Greyed out while the note is empty.
- **Give to Claude** ("Put this note's path in your message box: Claude reads the file"), and its arrow: **Put its path in my message (Claude reads the file)** and **Put its text in my message**. Greyed out while the note is empty.

**Bars under the toolbar**

- The key warning (orange, one line): "This note looks like it holds a key or password: Give to Claude would send it to Claude." It shows while the note, as last saved or opened, has something shaped like a key, a token or a password in its first 256 KB (only that much of a long note is looked at; the same check [Clipboard history](help:clipboard) uses to hide such copies), and goes away once the saved note no longer does. It only warns: Give to Claude still works.
- The warning bar (orange): "This note changed on disk while you were editing it (Claude may have edited it)." or "This note was deleted on disk while you were editing it.", with **Keep mine** and **Load theirs** (greyed out when it was deleted).
- Messages: what just happened, with **Dismiss**. Confirmations close themselves after a few seconds; warnings and errors stay until you dismiss them. One you may see: '"<name>" was deleted on disk. Typing here creates it again.' (the open note's file was removed while you had nothing unsaved).

**The page**: the note's text. Its placeholder, on a new note, says where it will be saved.

**Bottom line**: "<n> lines · <n> words · <n> characters", and the note file's full path on the right.

## Tips and limits


- **Notes are plain files** in `<project>/.codeworks/notes/<name>.md`. Every session of the project, and every device, sees the same notes; Claude can read and change them like any file.
- **Only you can read them.** A saved note's file can be read only by your own account on the box, and saving or renaming a note makes the project's `.codeworks` and `notes` folders private too if they aren't yet, so other accounts (the web server's included) can't open them. Projects made before get this the first time you save a note there.


- **Give to Claude never sends anything**: it only fills your message box. With no Conversation window open for the session, the path is typed into Claude's input line in the Terminal instead (also not sent). That typing can be refused while Claude is asking you something; the bar then says why. **Put its text in my message** leaves out hidden control characters (the invisible codes a terminal reads as keys, such as Escape, which can come along in pasted text); line breaks and tabs stay.
- What you typed is saved when you close the window, switch to another worksheet tab, or leave the page. (Leaving within a second of typing, the browser may ask whether to leave the site while that last save goes out.)
- A deleted note is gone: only git (if the project's git keeps the notes) could bring it back.
- Names use letters, digits, spaces, "-" and "_", start with a letter or digit, and are at most 61 characters. A note can hold up to 2 MB.
- It is plain text: Markdown is saved as typed, not shown formatted.
- Each project has its own notes. To see a note's file among the project's files, look in the Files window under `.codeworks/notes/`.
- The **Note** dropdown's list is read when the window opens and when you make, rename or delete a note. A note Claude adds to `.codeworks/notes/` shows up in it after one of those, or when you open the window again.
- For a one-line marker in the session's history (rather than a note to keep), pin a note in the Timeline & notes window.

## Related

- [Conversation window](help:conversation)
- [Files window](help:files)
- [Timeline & notes window](help:timeline)
- [Clipboard history](help:clipboard)
- [Upload, drag and drop, paste](help:upload)
- [Windows in a worksheet](help:windows)
