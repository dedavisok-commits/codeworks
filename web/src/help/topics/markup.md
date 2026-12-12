---
id: markup
title: Mark up pictures before they go to Claude
kind: feature
covers:
  - web/src/win/parts/markup/
  - server/src/routes/pictures.ts
  - server/src/services/markup.ts
  - server/src/services/pageMarkup.ts
  - server/src/routes/pageMarkup.ts
  - web/src/win/parts/Composer.tsx
  - web/src/win/parts/PhoneView.tsx
  - web/src/win/parts/BrowserView.tsx
keywords: mark up, markup, annotate, draw, drawing, pen, arrow, box, circle, text, crop, blur, hide, redact, password, key, secret, thumbnail, thumbnails, picture, screenshot, image, check before send, marked copy, undo
screenshots: v2-markup-step-thumb.png, v2-markup-step-tools.png, v2-markup-step-saved.png
stamp: e1a2b5f278b4
---
# Mark up pictures before they go to Claude

Every picture on its way to Claude can be marked up first: draw on it with a pen, an arrow, a box, a circle or words, crop it to the part that matters, or blur a part Claude shouldn't see (a key, a password). **Save** puts the marked copy in your message in the picture's place. If you blurred something, the unblurred original is removed from the uploads folder, so it isn't kept where Claude reads the files you send.

The message box also shows a small thumbnail of each picture in it, so you can check them before **Send**.

## How to open it

- **The message box** (Conversation window): every picture in the session's uploads folder whose path is in the box (a PNG, JPEG, WebP, GIF or BMP) shows as a thumbnail right above the box, with **Mark up** under it. Click **Mark up** (or the thumbnail itself). This covers every way pictures arrive there: pasted (Ctrl+V), dropped, picked with **Upload**, sent from the phone page or the phone's Share › CodeWorks, and put there by the Browser window.


- **A whole page, page by page**: the Browser window's own **Mark up** button (and the Preview window's **✎ Mark up**) draws on a picture of the page with a red pen, a highlighter and numbered notes, and sends each page with its notes; see [Mark up a page](help:browser#mark-up-a-page).
- **Browser window**: after **Send to Claude**, the note "Screenshot saved and added to the message box. Type a note and press Send." has a **Mark up** button for that screenshot, for 15 seconds. After that, use the thumbnail in the message box.

## Walkthrough

1. Paste or drop a screenshot into the Conversation window's message box (or take one in the Browser window). Its thumbnail appears above the box.
2. Click **Mark up**. The editor opens with the picture as large as fits. It always fits the window at any text size (**Bigger**, **Smaller** and **Automatic** in the Settings menu bar), so **Save** is never off the screen, and a mark lands exactly where you draw it. The picture itself can't be moved or changed; you draw on top of it.

   ![1: the picture's thumbnail above the message box; 2: Mark up under it (or click the thumbnail)](shot:v2-markup-step-thumb.png)
3. Pick a tool (**Arrow** is picked to start; point at a tool for a hint) and drag on the picture:
   - **Pen**: draw freehand.
   - **Arrow**: drag from the tail to where it points.
   - **Box** and **Circle**: drag around what you mean.
   - **Text**: click where the words go, type, then press Enter (Esc drops them).
   - **Crop**: drag the part to keep. Everything outside it is dimmed, and the saved copy leaves it out. Drag again to change it.
   - **Blur**: drag a box over a key, a password or anything Claude shouldn't see. It turns into large flat squares.
4. Pick a colour from the six dots (red, yellow, green, blue, black, white; red to start) before drawing. The lines and the words grow with the picture, so they are as easy to see on a 4K screenshot as on a small one.

   ![The editor with a box, an arrow, words and a blur drawn. 3: the tools, Pen to Blur; 4: the six colour dots; the ring labelled Undo, Redo, Clear all; the ring labelled "ticked and locked after a blur" is the Remove the original box; 5: Save](shot:v2-markup-step-tools.png)
5. Click **Save** (words you are still typing go in too; no need to press Enter first). The marked copy is saved beside the picture and takes its place in your message; a green note says "The marked copy is in your message." (with "; the original was removed from the uploads folder" after a blur, and ", with 1 other copy of it" or ", with *n* other copies of it" when other marked copies went too). From the Browser window its own note says "The marked copy is in the message box. Type a note and press Send." (with "; the original was removed from the uploads folder" after a blur).


   ![5: the green note that the marked copy is in your message, and the thumbnail now showing it; 6: Send](shot:v2-markup-step-saved.png)
6. Write what Claude should do and press **Send**.

## What each part does

- **Thumbnails** above the message box: one per picture whose path is in the box (only pictures in an uploads folder), in the order they appear, each picture once. Clicking the thumbnail opens **Mark up** too. Hover one to see its full path. A picture the browser can't show (it is gone, or of a kind the browser can't draw, such as some phone photos) says "No preview: the picture is gone, or the browser can't show it", without **Mark up**. Other files (a PDF, a text file) get no thumbnail. When the window is short (on the tablet, while the on-screen keyboard is up), the thumbnails give up their room first and scroll, so the message box always stays on screen; they come back in full when there is room again.
- **Undo** and **Redo** (Ctrl+Z, Ctrl+Y or Ctrl+Shift+Z): step back and forward through your marks and crops. **Clear all** takes off every mark and the crop; Undo brings them back.
- **Remove the original from the uploads folder**: ticked and locked after a blur ("always after a blur, so what the blur hides isn't kept where Claude reads your files"). Without a blur it is your choice; tick it when Claude should get only the marked copy, for example after cropping something out.
- **Save**: greyed out until there is a mark, a crop or words being typed. **Cancel** closes the editor and changes nothing. **Esc** does the same when nothing is marked; with marks on the picture it first asks "Close without saving? Your marks are thrown away. (Esc again closes too.)" with **Close without saving** and **Keep marking**. A click beside the editor never closes it.
- The marked copy is a PNG named after the picture with `-marked` added, for example `phone-2026-10-16-01-00-00-marked.png` (`-marked-1`, `-marked-2`… when that name is taken), at the picture's own size (or the crop's). Marking a marked copy again gives `-marked` once more, never `-marked-marked`. It goes in the same uploads folder as the picture.

## Tips and limits

- While you are [presenting](help:projector) Preview's **Mark up** button is not drawn.

- **Blur and the original**: after a blur, the picture you marked is deleted from the uploads folder, and so is every earlier version of it and every other marked copy made from any of them (and the copies made from those), since they all still show what the blur hides. For example: mark a screenshot with an arrow (the original stays), mark that marked copy again and blur a key in it: the first marked copy and the original screenshot both go. Or: mark a screenshot with an arrow from its thumbnail, then blur the key in the same screenshot from the Browser window: the arrow copy goes too, and the blurred copy takes its place in your message. Only files in that same uploads folder are ever removed.
- When a picture is marked up from its thumbnail, the Browser window's note offering **Mark up** for it goes, so it doesn't open or send the old picture.


- The blur turns each part of the box into one flat colour, in squares at least 24 pixels across (bigger for a bigger box), each nudged by a little noise you can't see, so the letters under it can't be read back. Your other marks are drawn on top of blurred parts, never under them.
- Pictures are only read from and saved into the session's own uploads folder; a picture anywhere else is never opened by the editor. A picture over 50 MB isn't opened, and a marked copy over 50 MB isn't saved.
- Marking up doesn't send anything: the marked copy waits in the message box like any other file until you press **Send**.
- If the picture's path is also in the box of a Conversation window on Screen 2 or 3, or in the saved draft of a tab that isn't showing, the marked copy takes its place there too.


- Thumbnails and the editor are read fresh each time and never kept in the browser's cache.
- **Marking a whole page** (the Browser window's **Mark up**) is kept safe if CodeWorks restarts, the page reloads or the connection drops: it comes back where you left off, and a page that can't be sent waits and goes when CodeWorks is back. See [If CodeWorks restarts, or the connection drops, while you mark up](help:browser#if-codeworks-restarts-or-the-connection-drops-while-you-mark-up).

## Related

- [Upload, drag and drop, paste](help:upload)
- [Conversation window](help:conversation)


- [Browser window](help:browser)
- [Sending files from the phone](help:phone-page)
