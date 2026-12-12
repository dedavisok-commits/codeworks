---
id: flowchart
title: Flowchart window
kind: window
covers:
  - web/src/win/parts/flowchart/
  - web/src/win/diagramRequests.ts
  - server/src/routes/diagrams.ts
  - server/src/services/diagramWatcher.ts
  - server/src/lib/diagramTemplates.ts
  - web/src/win/views/flowchart.tsx
keywords: flowchart, diagram, diagrams, mermaid, mmd, canvas, drag and drop, box, arrow, node, edge, screen flow, database layout, er diagram, entity relationship, sequence diagram, state diagram, text, picture, inspector, auto-arrange, fit, undo, redo, saved, copy reference, draw this from the code, build from this diagram, up next, seen, highlight, changed, added, removed, my edits, merge, read-only, layout.json, diagram-trash, docs/diagrams, design board
screenshots: v2-flowchart-step-list.png, v2-flowchart-step-new.png, v2-flowchart-step-canvas.png, v2-flowchart-step-inspector.png, v2-flowchart-step-text.png, v2-flowchart-step-draw.png, v2-flowchart-step-changed.png, v2-flowchart-step-readonly.png
stamp: 8478028e4f72
---
# Flowchart window

Pictures of how something works: the steps of a process, the screens of an app and how you get from one to the next, the tables of a database, who talks to whom. You draw them by dragging boxes and arrows, and each one is saved in the project as a plain text file ([Mermaid](help:glossary#mermaid)), so Claude can read it, write it and build from it. (New on 2026-10-30.)

## How to open it

- In the **Sessions** tab, with a session's [worksheet](help:glossary#worksheet) open, click **Add window** in the menu bar and choose **Flowchart**. The new window floats in the middle of the worksheet with a deep aubergine header. It never opens by itself. It is also a tab of the ready-made **Design** group, with Design board and Artifacts (Add window › Window groups; see [Window groups](help:window-groups)).
- Or turn a window you already have into it: click the name at the left end of that window's header (the name with ▾) and choose **Flowchart**.

It works on the project the worksheet's session was started in, so every session of that project shows the same diagrams, and never another project's. A session started in a folder that isn't a project has no diagrams: the window says "This folder isn't a project".

## Walkthrough

1. **See the list.** The window opens on "Diagrams in this project": one row per diagram with an icon for its kind, its name, the kind in words ("Database layout") and when it last changed. A project with none yet shows a short note on what the window is for and the five kinds. Click a row to open it. Each row also has **Rename** and **Delete**.

   ![1: Diagrams in this project, one row per diagram; 2: New diagram](shot:v2-flowchart-step-list.png)

2. **Make a diagram.** Press **New diagram**, type a name (letters, digits, spaces, "-" and "_", starting with a letter or digit, up to 61 characters), pick a starter and press **Create**. Each starter is a small example you change into your own:
   - **Flowchart**: boxes and arrows for the steps of something, with yes/no decisions.
   - **Screen flow**: each box is a screen of an app, each arrow is what the user does to get to the next one.
   - **Database layout**: the tables of a database, their columns, and how they relate (an ER diagram, see the glossary).
   - **Sequence diagram**: who sends what to whom, top to bottom in time (a user, a website, a database).
   - **State diagram**: the states something can be in (an order: new, paid, shipped) and what moves it from one to the next.
   - **Blank flowchart**: nothing in it yet.

   ![2: the New diagram box: 1: a name; 2: the starters, each with a line saying what it is for (the picked one has a thick outline); 3: Create](shot:v2-flowchart-step-new.png)

3. **Draw on the canvas.** The diagram opens with the canvas on the left. Everything you do changes the text file at once:
   - **Double-click empty space** to add a box there, or use **Add box** in the canvas's own bar to pick a shape first.
   - In a **State diagram** the black start dot and the ringed end dot are always there, even in a new diagram: draw an arrow from the start dot to the first state, and from the last state to the end dot.
   - **Drag a box** to move it. Where it lands is kept.
   - **Point at a box** and four small dots show on its edges. **Drag from a dot to another box** to draw an arrow between them.
   - **Double-click a box or an arrow** to type its name in place. Enter keeps it, Esc cancels.
   - **Click a box or an arrow, then press Delete** (or Backspace) to remove it. An arrow into or out of a deleted box goes with it.
   - **Auto-arrange** in the canvas's bar lays every box out neatly in layers. **Fit view** zooms to show the whole diagram. **Direction** beside them says which way a flowchart or state diagram flows; press Auto-arrange afterwards.
   - The **arrow keys** move a selected box. Ctrl+click or Shift+click selects several, Shift+drag selects a whole area, dragging the empty canvas moves the view, and the mouse wheel zooms.

   ![3: the canvas with a box being connected: the arrow follows the mouse from the dot of one box to another; Add box, Auto-arrange and Fit view in the canvas's bar](shot:v2-flowchart-step-canvas.png)

4. **Fine-tune in the Inspector.** Click a box or an arrow and the Inspector opens over the right of the canvas with its details (click empty canvas to close it): the label (the name written in the box, or on the arrow), the shape, the arrow style (solid, dotted or thick, with or without an arrowhead). In a database layout it also has the table's columns (one per line) and four plain choices for each end of a relationship: "exactly one", "zero or one", "zero or more", "one or more". In a state diagram it has a short description.

   ![4: the Inspector for the selected box: label and shape](shot:v2-flowchart-step-inspector.png)

5. **Picture and Text.** The pane on the right has two tabs. **Picture** is the finished diagram, drawn from the text as you work. **Text** is the Mermaid text itself, which you can edit by hand; the picture and the canvas follow. If the text has a mistake, the picture says what and on which line, and keeps the last good picture faded behind it. Drag the bar between the canvas and the pane to size them.

   ![5: the Text tab: the diagram as Mermaid text, with the Picture tab beside it](shot:v2-flowchart-step-text.png)

6. **Undo and Redo.** The toolbar has **Undo** and **Redo** for every box, arrow, move and text change (up to 200 steps). Ctrl+Z undoes, Ctrl+Shift+Z or Ctrl+Y redoes, while you are in the window but not typing in the Text tab (it has its own undo).
7. **Saving is automatic.** A moment after your last change the toolbar says **Saved**; just after a change it says "Not saved yet", while it works "Saving…", and if the file couldn't be written "Not saved:" and why (it tries again by itself). Nothing waits for a Save button.
8. **Copy reference** copies the diagram's path, for example `docs/diagrams/login.mmd`. Paste it into a message to Claude, or a plan item, to point at this exact diagram.
9. **All diagrams** (top left) goes back to the list.

## Ask Claude to draw it

Press **Draw this from the code** (in the list or in an open diagram). A box asks:

![Draw this from the code: What should Claude draw?, the kind of diagram, the diagram's name](shot:v2-flowchart-step-draw.png)

1. **What should Claude draw?** Say it in plain words: "how a user signs in", "the database tables", "the pages and how they link", or a folder such as "src/payments".
2. **The kind.** Pick one of the five, or **Let Claude pick**.
3. **The name.** A new name makes a new diagram. Opened from a diagram, it redraws that one.
4. Press **Send to Claude**. The window says "Sent to Claude: it starts when the session is free (Up next j4)". The job goes into the session's [Up next](help:upnext) queue, so it starts as soon as the session finishes what it is doing. Claude reads the real code, writes the diagram file with names from your code, and tells you in a few lines what it drew. The diagram appears in the list, and in the window if it is open.

The buttons are off, with a note saying why on hover, when the worksheet has no session or the session isn't running.

## Build from this diagram

The other way round: the diagram is the plan, and Claude changes the code to match it. Press **Build from this diagram** in an open diagram. The window saves the diagram first, then sends the job through Up next the same way. Claude reads the code first, says what is unclear instead of guessing, leaves the diagram alone unless you ask, asks before deleting files or changing a database, and reports what it changed.

## When Claude changes a diagram

When a file changes under you (Claude edited it, or another editor did), the window loads the new version and marks what is different, with a bar at the top: "Changed outside this window (Claude, or another editor): 2 added, 1 changed, 1 removed · **Seen**".

![A bar saying what changed with the Seen button; on the canvas a new box in green, a changed one in amber with a small badge, a removed one as a faded red dashed ghost](shot:v2-flowchart-step-changed.png)

- **Green**: added.
- **Amber** (outlined, with a small badge): changed.
- **Faded red, dashed**: removed. It stays as a ghost where it used to be, and you can't select it.

The marks stay until you press **Seen**, even if you close the window or reload CodeWorks, and a second change while the first is still unseen adds to them. Your own edits never leave marks, but a second Flowchart window on the same diagram counts as another editor.

A change made while the diagram wasn't open (you were on the list while Claude drew) is marked too, the next time you open it in this browser.

**Undo** stops at such a change: it can't take you back past a version someone else wrote, because that would throw their work away. To go back further, use **Text**, or ask Claude.

## If you were editing at the same time

Nothing asks you. If you had changes that weren't saved yet when the file changed, CodeWorks combines yours and the new ones line by line:

- **They fit together**: your edits and the new changes are both kept, and a note says "Your edits and the new changes were combined".
- **They touch the same lines**: the new version from disk is shown, and your version is saved as a second diagram called `<name> my edits` (then `<name> my edits 2` and so on). A note says so and has an **Open it** button.

Either way, nothing you typed is lost.

## Files the editor can't edit by drag and drop

- **Sequence diagrams** open with the text and the picture side by side, with no canvas. Dragging boxes doesn't fit a timeline, where the order of the lines is the order in time. Edit the lines in **Text** and the picture follows.

  ![A sequence diagram: no canvas, a note on top, the Text and the Picture](shot:v2-flowchart-step-readonly.png)

- **Other Mermaid kinds** (a Gantt chart, say), and **files with a line the canvas doesn't understand** (a newer Mermaid feature, say), open the same way: the picture and the Text tab, and a note on top. For a line the canvas can't read, the note says which line and why. **Text** still edits them. Nothing is changed or dropped in a file you only look at.

- **A file that isn't UTF-8 text** won't open at all: saving it from here would damage the characters it holds. Convert it to UTF-8 first.

## Where the files are

- `docs/diagrams/<name>.mmd` in the project: the diagram as plain [Mermaid](help:glossary#mermaid) text, nothing added. GitHub, VS Code and other Mermaid tools read it too. See [diagram file](help:glossary#diagram-file).
- `docs/diagrams/<name>.layout.json` beside it: where each box sits on the canvas. It is kept with the project so your layout travels with it. Mermaid tools never see it. Delete it and Auto-arrange places everything again.
- **Delete** in the list doesn't destroy anything: the diagram and its layout move into the project's `.codeworks/diagram-trash/` folder with the time, and you can copy them back.
- Other windows and Claude point at a diagram by its path from the project's folder: `docs/diagrams/<name>.mmd`. **Copy reference** copies that path, and a diagram linked on a Plan card opens here.

## Flowchart or Design board?

- **Design board** is a freehand drawing board ([Excalidraw](help:glossary#excalidraw)): sketches, screen mock-ups, anything you can draw, in any shape, anywhere. See [Design board](help:design).
- **Flowchart** is for structured diagrams kept as text: boxes and arrows with meaning, a file Claude can write, edit and build from, and that reads well in GitHub and in code review. Pick it when the diagram should be exact, or should stay current with the code.

## What each part does

- **The list**: the project's diagrams (kind, name, changed when), **New diagram**, **Draw this from the code**, and **Rename** and **Delete** in each row's **⋯** menu.
- **The toolbar** of an open diagram: **All diagrams**, the diagram's name and kind, **Undo**, **Redo**, **Copy reference**, **Draw this from the code**, **Build from this diagram**, and the save status.
- **Big diagrams**: more than 400 boxes or 800 arrows open with the picture and the Text tab, because the canvas would be too slow.
- **The picture**: **Fit** scales it to the pane, **100%** shows its full size.
- **The canvas**: boxes and arrows you drag, with **Add box**, **Auto-arrange** and **Fit view** in its own bar, and the Inspector for what is selected. An empty canvas shows the hint "Double-click to add a box. Point at a box to see its dots, then drag from a dot to another box to draw an arrow."
- **The pane**: **Picture** and **Text**.
- Which diagram is open and which tab is showing are kept while CodeWorks restarts or reconnects, and so is any edit that hadn't been saved yet: the window comes back as you left it.

## Tips and limits

- The text is the truth. The canvas only edits the lines it needs to, so comments, colours and other things you wrote by hand in the Text tab stay exactly as they were.
- A diagram is up to 512 KB of text. The picture is made with Mermaid's strict safety setting: links and click actions in a diagram do nothing here.
- Claude is asked to keep to boxes and arrows the canvas understands and to draw at most about 30 boxes, so what it draws opens on the canvas.
- The two Claude buttons need a running session in the worksheet, and they wait their turn in Up next if the session is busy.

## Related

- [Design board window](help:design)
- [Windows in a worksheet](help:windows)
- [Up next](help:upnext)
