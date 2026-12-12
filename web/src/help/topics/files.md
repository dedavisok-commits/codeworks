---
id: files
title: Files window
kind: window
covers:
  - web/src/panels/Files/
  - web/src/win/fileRequests.ts
  - web/src/layout/dock.ts
  - web/src/win/views/files.tsx
  - server/src/routes/files.ts
  - server/src/lib/fsafe.ts
keywords: files, file browser, explorer, folder tree, folders, open a file, view, read, code, source, edit, editor, save, ctrl+s, project files, conflict, changed on disk, file path link, jump to line, project dropdown
screenshots: v2-files.png, v2-files-step-open.png, v2-files-step-edit.png, v2-files-step-saved.png, v2-files-step-claude.png, v2-files-step-conflict.png, v2-files-step-jump.png
stamp: df637c95fd22
---
# Files window

Browse the session's project folder, read any text file with its code coloured, and make a quick edit yourself. File paths Claude prints in the Terminal open here, at the right line.

![The Files window with index.php open](shot:v2-files.png)

## How to open it

- The standard layout has no Files window, but the Code group in its third column can hold one as a tab (Files is the first tab once the Code window is in this CodeWorks). **Classic 4 × 2** in the Layout menu has one in the fourth column, at the bottom.
- To add one: Sessions ribbon › **Add window** › **Files**. It appears floating in the middle; drag it by its amber header onto another window's edge to dock it.
- To turn a window you already have into this one: click the window's name at its top left (the name with ⌄) and pick **Files**.
- Click a file path in the Terminal window: this session's Files window opens that file. If the worksheet has no Files window, the one on another CodeWorks screen is used; if there is none anywhere, one is added, floating.
- It is the same window as Changes: its **Changes** and **Commits** tabs show what is uncommitted and the project's history, and its **Restore points** tab keeps copies of the project's files you can put back ([Changes window](help:changes)).

## Walkthrough

1. **Open it.** It shows the session's [project](help:glossary#project) on the **Files** tab: folders first (▶ closed, ▼ open), then files, each in A to Z order.
2. **Find a file.** Click a folder to open or close it. Point at a file to see its path and size. Click it to read it on the right: its path at the top, its language beside it ("typescript", "php", "markdown"…). It opens read-only, so nothing changes by accident.

   ![1: the Files tab, with the folder list under it; 2: a folder opened (▼) and a file clicked, with its path and language at the top of the right side (it opens read-only); 4: the Edit button; 7: Refresh; 8: the project dropdown](shot:v2-files-step-open.png)

3. **Jump to a file from the Terminal.** Click a path such as `web/src/App.tsx:42` in the Terminal window. The Files window opens that file, unfolds the folders above it, scrolls to line 42 and lights that line up in yellow for 3 seconds.

   ![3: after clicking a file path in the Terminal (here marks-files/login.php:3): the file open, with its path at the top and line 3 lit up in yellow for 3 seconds](shot:v2-files-step-jump.png)

4. **Edit.** Click **Edit**, change the text, then **Save** (or Ctrl+S). A ● after the file's name means there are unsaved changes; "Saved <path>" confirms the save. **Stop editing** leaves edit mode; with unsaved changes it asks "Discard unsaved changes?" first.

   ![4: after Edit and a change: Stop editing in place of Edit, the ● after the file's name (unsaved changes) and the Save button lit up](shot:v2-files-step-edit.png)

   ![4: after Save, "Saved <path>" confirms it](shot:v2-files-step-saved.png)

5. **If Claude is working on the same file**, clicking **Edit** shows a yellow bar first: "Claude is working on this file right now. Your edit could overwrite its changes, or Save may hit a conflict." **Edit anyway** goes ahead; **Cancel** doesn't. (CodeWorks shows this while the session is working and has edited that file in the last 2 minutes.) If Claude starts on the file while you are already editing, the same bar shows, without the buttons.

   ![5: Edit on a file Claude is working on: the yellow bar first, with Edit anyway and Cancel](shot:v2-files-step-claude.png)

6. **If the file changed while you edited it** (usually Claude), **Save** stops and shows **Save conflict**: "<file> changed on disk after you opened it (Claude or another program probably edited it). Saving now would overwrite those changes." Pick **Cancel** (keep editing), **Reload from disk (discard mine)**, or **Overwrite** (your version replaces theirs).

   ![6: Save when the file changed on disk meanwhile: the Save conflict box with Cancel (keep editing), Reload from disk (discard mine) and Overwrite](shot:v2-files-step-conflict.png)

7. **See the latest.** Press **⟳ Refresh** to reload the folder list, the git state and the open file.
8. **Look at another project.** Pick it in the first dropdown.

## What each part does

**Top bar**

- **Project** dropdown: the project shown. It follows the session's project until you pick another one by hand. "Choose a project…" when none is picked.
  A session in its [own copy](help:own-copies) of the project shows the copy instead, listed as "<project>: own copy cw/<name>".
- **Branch** dropdown: the project's current git branch. Only for looking ("Branches (read-only here; switch branches in the terminal)"); "no branches" when the folder isn't a git repository, or has no commits yet.
- **↑<n> ↓<n>**: commits ahead of and behind the server branch, as of the last time git talked to that server, when either isn't 0. On the Files tab it shows once the git state has been read (after **⟳ Refresh**, or a look at the Changes tab).
- **⟳ Refresh**: "Reload the tree, git state and the open file".

**Left side**

- Tabs: **Files**, **Changes (<n>)** (see the Changes window), **Commits** and **Restore points** (copies of the project's files CodeWorks keeps for about 48 hours, with a button to put files back; see the Changes window).
- The folder list: ▶ / ▼ open and close a folder; the open file is highlighted. Messages: "Loading…", "This folder is empty.", "Pick a project above."
- The list can be made wider: drag the small grip at its bottom right corner.

**Right side**

- Before you pick a file: "Files and changes", a short reminder of what each tab does.
- The file's path (● when unsaved; point at it for the full path on this server) and its language.
- **Edit** / **Stop editing**: switches between read-only and editing.
- **Save** (Ctrl+S): only while editing; greyed out until something changed.
- The editor: line numbers and code colouring. Ctrl+F inside it opens the editor's own find box.
- "Binary file (<n> bytes). It can't be shown as text." for images and other non-text files; "File is too large to open here (<n> MB; the limit is 2 MB)."

**Bars at the top**

- "Saved <path>", or an error message; **×** closes it.
- "Kept your unsaved edits to <file> (link pointed at line <n>). Save or discard them to reload.": a Terminal link pointed at the file you are editing, so your edits were kept. **×** closes it.
- "<path> is not inside a known project": a Terminal link pointed outside every CodeWorks project. **×** closes it.
- "This file changed on disk." with **Reload (discard my edits)**. It stays until you reload or save.
- The yellow "Claude is working on this file right now…" bar (step 5).

**Questions it asks**: "Discard unsaved changes to the open file?" before it opens another file, shows a diff, follows a link elsewhere or switches project while you have unsaved edits.

**In a [folder session](help:glossary#folder-session)** (one whose folder isn't a project): "This folder isn't a project". Pick a project in the dropdown to look at one of those instead.

## Tips and limits

- While you are [presenting](help:projector) the **Project** list is locked to the session's own project and shows no other, and features' tabs and banners are left out.

- **An open file doesn't reload by itself when Claude changes it.** (CodeWorks watches only PLAN.md, docs/PLAN.md, STATUS.md and design boards for that.) Press **⟳ Refresh** to see Claude's latest version. Your **Save** is still safe: it never silently overwrites a change made since you opened the file (Save conflict).
- With unsaved edits, **⟳ Refresh** keeps them and shows "This file changed on disk." with **Reload (discard my edits)** instead, even when the file hasn't actually changed.
- The folder list doesn't update by itself either: new files appear after **⟳ Refresh**.
- **Save before you leave the file.** Unsaved edits are lost, without a question, when you switch to another worksheet tab, reload the page, close the window with its ✕ or switch the window to another kind. They are also lost when the docked windows are rearranged, because that rebuilds every docked window: docking, moving or closing any docked window, even another one, or applying a layout. (Moving the window to another screen does ask first.)
- Not shown in the list: the `.git` and `node_modules` folders. Other hidden files and folders (`.env`, `.claude`, `.codeworks`) are shown.
- There is no new file, new folder, rename, delete or move here, and no branch switching: ask Claude, or use the Terminal window.
- Only text files up to 2 MB open. Saving never writes inside `.git`.
- The window's text size is the header's **−** and **+**; the editor's starting font size is Settings › **Terminal font size**.
- While you are editing, Clipboard history pastes at the editor's cursor.

## Related

- [Changes window](help:changes)
- [Terminal window](help:terminal)
- [Notepad window](help:notepad)
- [Clipboard history](help:clipboard)
- [Windows in a worksheet](help:windows)
- [Extra screens](help:screens)
