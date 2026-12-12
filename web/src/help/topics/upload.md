---
id: upload
title: Upload, drag and drop, paste
kind: feature
covers:
  - web/src/win/parts/Composer.tsx
  - web/src/win/pages/Workbook.tsx
  - web/src/win/parts/messageBox.ts
  - server/src/routes/v2.ts
  - server/src/lib/privateFolder.ts
  - web/src/panels/Terminal/index.tsx
  - server/src/routes/sessions.ts
  - server/src/config.ts
keywords: upload, file, files, attach, attachment, drag, drop, drag and drop, paste, ctrl+v, screenshot, image, picture, pdf, uploads folder, send a file
screenshots: v2-upload-open.png, v2-upload-step-button.png, v2-upload-step-path.png, v2-upload-step-paste.png, v2-upload-step-dropframe.png, v2-upload-step-bar.png, v2-upload-step-dropped.png
stamp: 5927a702a8ee
---
# Upload, drag and drop, paste

Three ways to hand Claude a file from your computer: the **Upload** button, dragging files onto the session's windows, and pasting (a screenshot or file into the message box, or a picture into the Terminal window). Each one saves the file on this server and puts the file's path in your message; Claude opens it from there once you send.

## How to open it

- **Upload**: the button with the green arrow in the Conversation window's toolbar, between **Clipboard** and **Handoff**.
- Drag and drop: drag files from Windows Explorer or the desktop onto the session's windows on the **Sessions** tab.
- Paste: copy a screenshot, click in the Conversation window's message box and press Ctrl+V. (Pasting a picture into the Terminal window works too; see below.)

![Where to start: Upload is the button with the green arrow in the toolbar, after Clipboard; Ctrl+V pastes in the message box](shot:v2-upload-open.png)

## Walkthrough

### With Upload

1. Click in the message box where the path should go (or leave the cursor at the end).
2. Click **Upload**. Your computer's file window opens. Pick one or more files of any type and click Open.

   ![With Upload. 1: the cursor in the message box, where the path will go; 2: the Upload button](shot:v2-upload-step-button.png)
3. The toolbar says "Uploading report.pdf…" (or "Uploading 3 files…"). Then each file's path appears at the cursor in the message box, for example `~/projects/myproject/.codeworks/uploads/report.pdf`.
4. Write around the path what Claude should do with the file, and click **Send**.

   ![With Upload. 3: the picked file's path at the cursor; 4: write around it, then Send](shot:v2-upload-step-path.png)

### With drag and drop

1. Drag the files over the session's windows. A dashed blue frame appears: "Drop to send to this server", "Saved on this server in this session's uploads folder, and the path is inserted for Claude".

   ![With drag and drop, 1: the dashed blue frame round the worksheet and its message while files are dragged over it (the windows are hidden in this picture)](shot:v2-upload-step-dropframe.png)
2. Let go:
   - anywhere except the Terminal window: the paths are added at the end of the Conversation window's message box (a Conversation window on Screen 2 or 3 counts too);
   - on the Terminal window: the paths are typed into the terminal instead, where its cursor is (normally Claude's input line);
   - if the session has no Conversation window open anywhere, the paths also go into Claude's input line in the terminal.

   ![With drag and drop, 2: after you let go over the Conversation window, the dropped files' paths are added at the end of the message box](shot:v2-upload-step-dropped.png)
3. A bar at the top of the worksheet says "Uploading 2 file(s) to this server…", then "Uploaded: notes.txt, shot.png. The path is in your message."

   ![With drag and drop, 3: the bar at the top of the worksheet (the windows are hidden in this picture, so only the bar shows)](shot:v2-upload-step-bar.png)
4. Send the message: **Send** in the Conversation window, or Enter in the Terminal window.

### With paste

1. Copy a screenshot (for example with Windows' Snipping Tool, Win+Shift+S).
2. Click in the message box where it should go and press Ctrl+V. The toolbar says "Saving the pasted file…", then the saved file's path appears at the cursor.

   ![With paste, 2: the pasted picture's path goes into the message box at the cursor, and the picture also shows as a thumbnail above the box, with Mark up under it](shot:v2-upload-step-paste.png)
3. Click **Send**.

Plain text pastes as usual; only a paste that carries a file (a screenshot, an image, or any file your browser passes along) is saved this way.

In the Terminal window, Ctrl+V or Ctrl+Shift+V (or right-click › **Paste**) with a picture on the clipboard does the same there: the picture is saved in the same uploads folder as `paste-<date and time in UTC>-<6 letters and digits>.png` (or .jpg, .gif, .webp, .bmp), its path is typed into the terminal, and the terminal briefly shows "Image saved: …". Only pictures go this way in the terminal; for any other file use the message box, **Upload** or drag and drop.

## What each part does

- **Upload** button: "Pick files to send to Claude: they are saved with this session and their paths go into the message box".
- The drop frame: shows while you drag files over the worksheet; tells you where they will be saved.
- Notes in the Conversation toolbar: "Uploading …", "Saving the pasted file…", "Couldn't upload: …", "Couldn't save the pasted file: …".
- The bar at the top of the worksheet (drag and drop): "Uploading N file(s) to this server…", "Uploaded: report.pdf. The path is in your message.", "Upload failed: …".
- Where the files are saved:
  - a session in a project: the project's `.codeworks/uploads/` folder, always at the project's top folder, even when Claude has moved into a subfolder. Only your own account on the box can open it: each time a file is saved there, CodeWorks makes `.codeworks` and `uploads` private if they aren't yet;


  - a [folder session](help:glossary#folder-session) (a session started in a folder that isn't a project): its own uploads folder that CodeWorks keeps for it, `~/.local/state/codeworks/folder-sessions/<first 8 characters of the session id>/uploads/`, never the folder it works in.
- File names: kept as they are, except that spaces and any other characters than plain letters (a to z, without accents), digits and `. @ + ( ) - _` become `_`, one `_` for each run of them (`my notes.txt` is saved as `my_notes.txt`), dots at the start become `_` (`.env` is saved as `_env`), names are cut at 120 characters, and if the name is already taken a number is added (`report.pdf`, then `report-1.pdf`, `report-2.pdf`). A screenshot pasted into the message box keeps the name the browser gives it, for example `image.png`; one with no name at all becomes `pasted-<number>.png`.
- A path that still has a space in it (from a folder name with a space) is put in quotes, so Claude reads it as one path.

## Tips and limits

- A [minimized](help:glossary#minimize) Conversation window comes back by itself when a dropped file's path goes into its message box, and one hidden under a maximized window is uncovered, so the path never lands in a hidden box.

- Nothing goes to Claude until you send the message. Until then you can edit or delete the path. The file stays in the uploads folder either way.
- Each picture in the message box shows as a small thumbnail above the box, with **Mark up**: draw on it, crop it or blur part of it before it goes to Claude. See [Mark up pictures before they go to Claude](help:markup).
- **Upload** and paste put the path where your cursor is (replacing any words you had selected); drag and drop adds it at the end of the box.
- When a picture's path is in your message, Claude Code attaches the picture itself (the terminal shows `[Image #1]`), so Claude really looks at your screenshot.
- Up to 20 files at a time, and up to 500 MB each. A bigger file is refused with, for example, "video.mp4 is larger than 500 MB; nothing was saved".
- Only sessions running in CodeWorks can take files. A session whose folder isn't in a project, and that isn't a folder session either, can't: "This session's folder isn't a project, so files can't be saved for it."
- Pictures dropped on a Design board go onto the board, not to Claude.
- If the upload worked but its path couldn't be typed into the terminal (for example Claude had a question open), the bar keeps the path on screen for you to copy: "Uploaded report.pdf, but its path wasn't typed: … Path: …".
- The same uploads folder also receives files from your phone (the phone page and the phone's Share › CodeWorks, see [Sending files from the phone](help:phone-page)), the screenshots from the Browser window's **Send to Claude** and Pick (see [Browser window](help:browser)), and the pictures the Design board's **Build this** sends (see [Design board window](help:design)).
- To look at what is in a project's uploads folder, open `.codeworks/uploads` in the [Files window](help:files). (For a folder session the Files window says "This folder isn't a project" and shows none of its files.)
- Files Claude sends to you come the other way: they show in the Conversation window. See [Conversation window](help:conversation).

## Related

- [Mark up pictures before they go to Claude](help:markup)
- [Conversation window](help:conversation)
- [Sending files from the phone](help:phone-page)
- [Browser window](help:browser)


- [Files window](help:files)
- [Design board window](help:design)
- [Terminal window](help:terminal)
