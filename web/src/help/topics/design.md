---
id: design
title: Design board window
kind: window
covers:
  - web/src/panels/Board/
  - web/src/win/views/design.tsx
  - server/src/routes/boards.ts
  - server/src/routes/boardAi.ts
  - server/src/routes/boardAssets.ts
  - server/src/routes/boardCapture.ts
  - server/src/lib/boardTemplates.ts
  - server/src/lib/boardHistory.ts
  - server/src/services/boardWatcher.ts
  - server/src/services/pageCapture.ts
  - mods/codeworks-bridge/hooks/parts/core.tsx
  - server/src/routes/mod.ts
keywords: design board, board, excalidraw, sketch, wireframe, diagram, flowchart, template, new board, draw, ask claude to draw, draw what exists, build this, note, sticky note, send notes, send to claude, frames, present, slides, history, restore, import page, project pages, image, all boards, cw-board
screenshots: v2-board.png, v2-board-new-dialog.png, v2-board-step-new.png, v2-board-step-draw.png, v2-board-step-claude.png, v2-board-step-note.png, v2-board-step-notes-added.png, v2-board-step-build.png, v2-board-step-send.png, v2-board-step-frames.png, v2-board-step-history.png, v2-board-step-all.png
stamp: ca47348dc829
---
# Design board window

A drawing board for sketching screens, diagrams and plans together with Claude. Each board is an [Excalidraw](help:glossary#excalidraw) drawing saved in the project as `docs/design/<name>.excalidraw`, so you and Claude work on the same file: you draw, Claude draws, and you hand a board (or a piece of it) to Claude to build.

For structured diagrams kept as text, see the [Flowchart window](help:flowchart).

## How to open it

- **Sessions** › **Add window** › **Design board**. It shows the boards of the session's project. The new window floats in front; drag it by its header to dock it (see [Windows](help:windows)).
- Type `/cw-board` and a board name as a message to a session in a project, for example `/cw-board login screen`. CodeWorks makes that board if it doesn't exist yet (blank) and opens it in the Design board window of the worksheet in front, adding one if there is none.
- The Browser window's **To Design board** opens the board it drew the page on.
- Boards belong to projects. In a session whose folder isn't a project the window says "This folder isn't a project". (When a request names a board, such as **To Design board**, the window opens that board instead and keeps showing it.)

## Walkthrough

1. **Make a board.** Press **+ New board**. Type a name (letters, digits, spaces, "-" and "_", starting with a letter or digit, up to 61 characters), pick what to start from, and press **Create** (the button names the template, like **Create · Blank board**). Double-clicking a template creates the board at once.

   ![1: the New board box. 1: a name; 1: the template to start from (the picked one shows a ✓); 1: Create, which names the template](shot:v2-board-step-new.png)

2. **Draw.** Pick a tool in the bar at the top middle of the board: select, rectangle, diamond, ellipse, arrow, line, pencil, text, image or eraser (the small number under each is its key; F draws a frame). Change colours, lines and fonts of what you selected in the **Style** panel on the right. Everything saves by itself a moment after you stop; the pill at the top says **Saved**.

   ![2: the tool bar at the top middle of the board; 2: the Style panel on the right; 2: the status pill, here Saved](shot:v2-board-step-draw.png)

3. **Ask Claude to draw.** Type what you want in the **Ask Claude to draw…** box, for example "a login screen with email, password and a Sign in button", and press **Draw** or Enter. If you select something first, Claude draws next to it and can connect arrows to it. A chip shows "Claude is drawing…" with a timer. When the drawing lands it says **Drawing added**: it sits beside what was there, selected and scrolled into view, and one Ctrl+Z takes it all away again.

   ![Claude's row under the top row. 3: the Ask Claude to draw… box and Draw; 4: Draw what exists; 5: Note and Send notes; 6: Build this](shot:v2-board-step-claude.png)

4. **Let Claude draw what is already built.** **Draw what exists** has Claude read the project's code and draw it in frames: "Pages & routes", "Data model" and "Services", one at a time (only the parts that apply). The chip first says "Claude is studying the project", then counts the parts ("Claude is drawing: 2 parts so far") and ends with **All parts drawn** after the third.
5. **Leave notes for Claude.** Select the thing a note is about (or nothing), press **Note**, type what Claude should do and press **Add note** (or Ctrl+Enter). A sticky note appears next to the selection, or in the middle of the view. An empty note is fine too: double-click it on the board to write in it. Add as many as you like, then press **Send notes** (it shows how many are open). Claude works through them; each note it finishes turns green with ✅ and may show a short reply under it. The chip says "Claude is working on 2 notes", then "Claude finished 1 of 2 notes", and ends with **All notes done**.

   ![5: the New note box: what Claude should do, then Add note](shot:v2-board-step-note.png)

   ![5: the sticky note is on the board, next to what was selected, and Send notes shows how many notes are open](shot:v2-board-step-notes-added.png)

6. **Have Claude build it.** Select the part to build (or nothing, for the whole board) and press **Build this**. A picture of it (saved in the project's uploads folder) and a prompt that says "Implement what this design shows in the project" go into your Conversation message box, not sent; with no Conversation window they go into Claude's input line in the Terminal. Add anything and press **Send**.

   ![6: after Build this, a prompt (and the picture's file) in the Conversation window's message box, not sent; 6: Send, once you have added anything you want](shot:v2-board-step-build.png)

7. **Send the whole board.** **Send to Claude** (top right) saves a picture of the board next to its file, `docs/design/<name>.png`, and opens a box: pick the **Session**, finish the sentence that starts "Look at docs/design/(name).png and the matching docs/design/(name).excalidraw file and", leave **Send now (press Enter)** ticked, and press **Send**. Untick it and the button says **Insert**: the text waits in Claude's input line in the Terminal for you to press Enter.

   ![7: the Send to Claude box: the session, the sentence to finish, and the Send now tick box](shot:v2-board-step-send.png)

8. **Organise with frames.** A [frame](help:glossary#frame) is a slide or an artboard: one screen or one part. Press F and drag on the board, or open **▭ Frames** and press **+**. The Frames list zooms to, renames, downloads, copies or sends each frame.

   ![8: Frames, and its list with the frame drawn around part of the board; 9: Present, which shows the frames as slides](shot:v2-board-step-frames.png)

9. **Present.** **▶ Present** shows the frames full screen as slides, in reading order (rows, left to right). The arrow keys or Space move; L is a laser pointer; Esc ends it.
10. **Go back in time.** **🕘 History** lists the saved versions of the board. Drag the timeline or click a version to see it, then press **Restore this version**. What was on the board is kept in the history too.

   ![10: History and its panel: the picked version, and Restore this version](shot:v2-board-step-history.png)


![The Design board window: its toolbar, Claude's row and the board with the Style panel](shot:v2-board.png)

![The New board box: a name, then a template to start from, in groups](shot:v2-board-new-dialog.png)

## What each part does

The top row:

- **Project** list: whose boards are shown. It starts on the session's project.
- **Board** list: the boards in that project ("No boards yet" when there are none). With no board yet, the window shows **Design boards**, a short explanation and its own **+ New board** button; the tools below appear once a board is open.
- **+ New board**: the **New board** box. **Board name** (the line under it says which file it becomes), **Start from** with the templates in groups, **Cancel**, and **Create ·** the template's name. **Blank board** is picked until you pick another; the picked one shows a ✓.
- The templates. Basics: **Blank board**. Wireframes: **Phone screen**, **Tablet screen**, **Desktop web page**, **Web app wireframe**. Diagrams: **Flowchart**, **Sequence diagram**, **System architecture**, **Data flow diagram**, **Database ERD**. Planning: **Sitemap**, **User journey map**, **Mind map**, **Kanban board**. UI kit: **UI kit** (buttons, inputs, tabs, cards, a table, a modal and more, to copy from). Each card shows a small picture and a line about it.
- **Rename**: renames the open board (the same name rules).
- **Delete**: asks first: "This removes docs/design/(name).excalidraw and its PNG. Its version history is kept, so a board created again with the same name can restore any earlier version."
- Status pill: **Saved**, **Saving…**, **Unsaved changes**, **Changed on disk, reloaded** (Claude or another window changed the file and the board took it), **Changed on disk** (a clash, see Tips), **Save failed** or **Loading…**.
- **🗂 All boards**: every board of the project as cards with pictures, over the board. At the top: a search box (**Search names and text on boards**; Enter opens the first match), a sort list (**Last changed**, **Oldest first**, **Name A–Z**, **Name Z–A**, **Most elements**, **Largest file**), a card-size slider, refresh, and close (Esc). Each card shows when the board changed, how many elements it has and its size. Click its picture (or **Open**; **Back to it** for the open board) to open it; the eye button is **Quick look** (Space). Its other buttons: Duplicate, Export (**PNG image**, **PNG image, dark**, **SVG image**, **SVG image, dark**, **Excalidraw file (.excalidraw)**, **Copy as image**), Delete…, and ⋯ (**Quick look**, **Rename…** (F2), **Copy file path**, **Delete…**). A right-click on a card shows all of these in one menu.

  ![A: the search box of All boards; B: Open, on the card of a board that isn't open (the open one says Back to it)](shot:v2-board-step-all.png)

- **Image**: puts a picture on the board. It lists the images already sent to this project (phone screenshots, Browser window screenshots, files you dropped on CodeWorks), newest first, each with a badge for where it came from (**Phone**, **Browser**, **Board** or **Dropped**); a **Filter: name, phone, browser…** box and a refresh button sit above them. Click one to put it in, or press **From this computer…** (PNG, JPEG, GIF or WebP). It lands in the middle of the view, at most 900 px wide; big pictures are made smaller first. Dropping or pasting a picture straight onto the board works too.
- **🌐 Import page**: draws a live web page on the board as shapes you can change. Type its address in **Page address**, or click a page in the **Project pages** list under it to put its address there (its row is highlighted); nothing is imported until you press **Import** (or Enter in **Page address**). Above the list: a **Filter…** box, and a round arrow, **Look again**, to read it again. The list holds the project's own pages, each group with its count and only when it has any (**Our servers for this project**, **Pages in this project**, **Apache sites serving this project**, **Dev servers running from this project**), then, under a line, **Everything else on this server, by project**: the same site list as the [Browser window](help:browser)'s **Project pages**, without the rows already listed above. Its groups: this project (marked "(this project)", and only when something of it isn't listed above already), the other projects A to Z, then **Not in a project** and **Other web pages on this server**. The filter keeps the pages whose name or address matches, and a project's name keeps that project's whole group; point at a page for its details. The list shows only while a Claude session runs in this project; without one the dialog says "Open a Claude session in this project to pick from its pages here, or type an address above." Then **Screen size** (**Desktop 1440×900**, **Laptop 1280×800**, **Tablet 1024×1366**, **Phone 412×915**), **Whole page (not just the first screen)**, **Faint screenshot underneath**, **Open to the world (any site, not just ours)**, then **Import** (**Cancel**, or **Stop waiting** while the page loads). The dialog remembers the screen size and the three switches, and opens with the last address you imported in this project (on this device). The page lands as one frame to the right of what is already on the board, selected and scrolled into view; one Ctrl+Z takes it away again. It uses the Browser window's browser and logins and only reads the page: nothing is clicked or submitted. A page that needs a login: log in once in the Browser window first.
- **📤 Send changes to Claude**: after you changed an imported page on the board, select its frame (or anything in it) and press this. A list of exactly what you changed, the page's source file (when CodeWorks can tell which file serves it) and a picture of the edited frame go into your message box, not sent. With nothing changed it says so ("Nothing changed in" the frame "since it was imported"). Greyed out until part of an imported page is selected and a Claude session runs in the project.
- **▭ Frames**, **🕘 History**, **▶ Present**: the side panels and the slides, below.
- **⤢ Full screen** (**⤡ Exit full screen** while on): the board fills the whole CodeWorks page; Esc goes back.
- **Send to Claude**: see step 7. Greyed out until a Claude session runs in this project ("Start or open a Claude session in this project first").

Claude's row, under the top row:

- **Ask Claude to draw…** box and **Draw**: see step 3. The box says "Open a Claude session to ask for drawings" when no session runs in the project, and "Ask Claude to draw (about the 2 selected elements)…" when something is selected.
- **Draw what exists**, **Build this**, **Note** and **Send notes**: see steps 4 to 6.
- The waiting chip, for example "Claude is drawing… 1:05", with ✕ to stop waiting (anything Claude sends later is still added). Then a green chip: **Drawing added**, **All parts drawn** or **All notes done**.
- **⋯** (More Claude tools): **Check for Claude's drawing now**, and **Copy the drawing instructions for Claude**, to paste into any session so it can draw on this board.

The board:

- The tool bar at the top middle: lock, hand (move around), select, rectangle, diamond, ellipse, arrow, line, pencil, text, image, eraser, and more tools. The number under each is its key.
- **☰** at the top left: Excalidraw's own menu. **Library** at the top right: Excalidraw's shelf of shapes to reuse.
- The **Style** panel on the right, for what is selected (with nothing selected, for new shapes): **Stroke**, **Background**, **Fill**, **Stroke width**, **Stroke style**, **Sloppiness**, **Edges**, **Arrow type**, **Arrowheads**, **Font**, **Font size**, **Text align**, **Text position in shape**, **Opacity**, and, while something is selected, buttons under **Layers** (send to back, send backward, bring forward, bring to front), **Align** (2 or more selected), **Distribute** (3 or more) and **Arrange** (**Group**, **Ungroup**, **Lock** or **Unlock**, **Duplicate**, **Delete**). Only the parts that fit what is selected show (for text alone, **Stroke** is called **Text colour**; a frame has none). When something on the board is locked, **Unlock all** shows at the bottom with how many. The button at the panel's top right folds it into a small brush button; click that to open it again.
- Zoom − and +, undo and redo, at the bottom left.
- Messages show inside the board; click one to close it (errors stay until you do).
- When Claude changes the board while you have unsaved changes, a bar says "Changed on disk. Someone (probably Claude) edited this board while you had unsaved changes." with **Keep mine** and **Load theirs**.

The **▭ Frames** panel:

- Each frame in reading order with its number and how many items it holds (and a small picture when **Previews** is on). Click to zoom to it; double-click to rename it.
- **+** picks the frame tool, the same as pressing F: "Drag on the board to draw a frame. Everything inside it becomes part of the frame." **Present** starts the slides.
- Each frame's ⋯ menu: **Zoom to frame**, **Select frame**, **Rename…**, **Present from here**, **Download PNG**, **Download PNG (dark)**, **Download SVG**, **Download SVG (dark)**, **Copy as PNG**, and, while a Claude session runs in the project, **Send to Claude…** (a picture of the frame and the start of a sentence go into Claude's input line in the Terminal; finish the sentence and press Enter).
- With no frames: "No frames yet." and **Add frame**.

The **🕘 History** panel:

- "History:" and the board's name, ↻ to refresh, ✕ to close.
- A timeline from **Oldest** to **Newest**; the chosen version's time, how many elements it has, its size and which one it is ("version 3 of 12"); a picture of it; and **Restore this version**, which asks first ("Restore this version?", **Cancel** or **Restore**).
- The list of versions, newest first. With none yet: "No saved versions yet. A version is kept each time this board is saved over, renamed, restored or deleted."

**▶ Present** (the slides):

- One slide per frame in reading order; a board without frames is one slide.
- Keys: arrow keys, Page Up and Page Down, Space, Enter or Backspace to move; Home and End; type a slide number and Enter to jump; L laser pointer; B black or white background; G all slides; F full screen; Esc ends it. A click goes to the next slide (not while the laser is on), a right-click to the one before, and the mouse wheel moves too.
- The bar at the bottom (it hides while the mouse rests): previous, the slide number and name, next, laser pointer, background, all slides, full screen, **End**.

## Tips and limits

- `/cw-board <name>` typed in a session CodeWorks started makes (or opens) that board in the session's own project, the folder it was started in, wherever Claude has moved to since.

- **Draw, Draw what exists and Send notes send at once**: CodeWorks types the request into the session and presses Enter. If Claude is busy, it reads it when its current step ends. **Build this** only fills your message box.
- **Which session Claude's tools talk to:** the session of the worksheet in front when it works in this project, otherwise another running session in the project. With none running, **Draw**, **Draw what exists**, **Build this** and **Send notes** are greyed out ("Start or open a Claude session in this project to use this."); **Note** still works, so you can leave notes for later. While Claude waits for your answer to a question: "Claude is waiting for your answer in the session. Answer it first, then try again."
- **How Claude's drawings arrive:** Claude writes a drop file next to the board (`docs/design/<name>.add.json`) and the open board takes it in, then deletes it. If the board isn't open, the drawing waits and lands the next time you open it. A drop file CodeWorks can't use is explained to Claude in `<name>.add.error.txt`, so Claude can fix it and try again.
- **Waiting chips give up** after 30 minutes for a drawing and 90 minutes for notes; what Claude sends later is still added.
- **Clashes:** when Claude (or another window) changes the board while you have unsaved changes, **Keep mine** saves your version over the file (the file's version is kept in History) and **Load theirs** drops your unsaved changes.
- **History** is kept in the project at `.codeworks/board-history/`: every version from the last 24 hours, then one an hour for a week, then one a day for 90 days, at most 500. It stays when a board is deleted. Only your own account on the box can open it: each time a version is kept, CodeWorks makes `.codeworks`, `board-history` and that board's folder in it private if they aren't yet.


- **Size:** a board file can be up to 20 MB; pictures put in with **Image** are made smaller first.
- **The Style panel styles drawing shapes only.** The colours and fonts Claude must use when it builds screens are the project's [Style guide window](help:style).
- **Mermaid:** Claude can also draw from a Mermaid description (a short text format for diagrams). Flowcharts, sequence diagrams, class diagrams, database (entity-relationship) diagrams and state diagrams become shapes you can edit; other kinds arrive as a picture.
- The **Send to Claude** box and a frame's **Send to Claude…** type into Claude's input line in the Terminal, not into the Conversation message box.
- **Build this** and **Send changes to Claude** for a session whose tab isn't the one showing: the text waits in that session's message box (its saved draft) and is there when you open its tab.

## Related

- [Browser window](help:browser)
- [Style guide window](help:style)
- [Conversation window](help:conversation)
- [Files window](help:files)
- [Windows](help:windows)
