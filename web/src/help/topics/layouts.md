---
id: layouts
title: Layouts and templates
kind: feature
covers:
  - web/src/win/parts/LayoutPicker.tsx
  - web/src/win/workbook.ts
  - web/src/win/docking.ts
  - web/src/win/Shell.tsx
  - web/src/win/screens/templates.ts
  - server/src/routes/v2.ts
keywords: standard layout, classic 4 x 2, reset to standard layout, layout, layouts, 4x2, 4 by 2, default layout, grid, columns, rows, reset layout, arrange windows, template, templates, save as template, apply template, startup default, remember layout, project layout, saved layout
screenshots: v2-fix-sessions-4x2.png, v2-layout-picker.png, v2-layouts-step-picker.png, v2-layouts-step-commands.png
stamp: c6d845d2bc55
---
# Layouts and templates

A layout is how a worksheet's windows are arranged. Every project remembers its own layout by itself, the **Layout** menu turns a worksheet into an even grid of windows, and templates keep a layout under a name so you can use it again in any project.

## How to open it
- On the Sessions page, with a session open: **Layout ▾** is in the menu bar next to **Add window**. **Save as template**, **Apply template ▾** and **Startup default ▾** are further right.
- An extra screen has its own **Layout ▾** on its bar (see [Extra screens](help:screens)).

## Walkthrough
1. **Start from the standard layout.** A project with nothing saved (and no startup default template) opens three columns, with related windows grouped as tabs ([Window groups](help:window-groups)): the Conversation over the Inbox group (Waiting On You, Ask AI, Error inbox); the Terminal over the Watch group (Activity in front, Status & helpers behind it); and the Plan group (To-do & plan in front), the Code group (Changes in front) and the Web group (Preview in front), one above the other. Plan and Code hold more tabs once this CodeWorks has the Plan and Code windows; a group leaves out any window it doesn't have yet. The screen can differ by role: with the "Guide me" starting role ([Role presets](help:role-presets)) a project with nothing saved opens in a simpler layout instead (the Conversation over the Terminal, then Preview, then the Plan), and the reset button reads **Reset to the Guide me layout** and gives that one. Saved layouts are never changed by a role, and every other window is one click away in **Add window**.
2. **Arrange it your way**: add, dock, resize and close windows (see [Windows in a worksheet](help:windows)). CodeWorks saves the arrangement for this project about a second after each change (after you let go, for a resize). There is no Save button to press.
3. **Open the next session in that project**: it opens the way you left it.
4. **Make an even grid**: click **Layout ▾**, scroll the **Columns** and **Rows** number wheels (or click a number), check the preview, and click **Apply** (it names the grid, for example **Apply 3 × 2**).
5. **Go back to the default**: **Layout ▾** › **Reset to standard layout**. For the older eight single windows in four columns (Conversation over Changes, Terminal over Activity, Status & helpers over To-do & plan, Preview over Files), pick **Classic 4 × 2** in the same menu.

   ![4: the Columns and Rows wheels, the preview and Apply; 5: the reset buttons](shot:v2-layouts-step-picker.png)
6. **Keep a layout as a template**: arrange a worksheet, click **Save as template**, type a name (it suggests "My layout") and click OK.
7. **Use a template**: in any session, **Apply template ▾** › pick it. The worksheet takes that layout, and from then on it is that project's saved layout.
8. **Choose the startup default**: **Startup default ▾** › pick a template. Projects that have no layout of their own open with it instead of the standard layout.

   ![4: Layout; 6: Save as template; 7: Apply template; 8: Startup default](shot:v2-layouts-step-commands.png)

## What each part does
![The Conversation window, at the top left (in the Classic 4 × 2 layout the rest is Changes below it, then Terminal over Activity, Status & helpers over To-do & plan, Preview over Files)](shot:v2-fix-sessions-4x2.png)

**Layout ▾**:
- **Columns** (1 to 8) and **Rows** (1 to 6): number wheels: turn one with the mouse wheel (or a finger on a touch screen), or click a number on it; the choice sits in the shaded middle band. A turned wheel picks the number it comes to rest on; a click always picks the number you clicked, even right after a turn and even when it was already the choice, and the wheel turns back to it. After you click into a wheel, ↑ and ↓ change it by one. When the menu opens they show the worksheet's current shape: its number of columns, and the most windows in any column.
- The small grid and **3 × 3 = 9 windows**: a preview of what you'll get.
- "Your windows fill the cells in order; extras float so nothing is lost."
- **Apply 3 × 3** (with your numbers): rearranges the worksheet. Docked windows keep their order (down the first column, then the next) and fill the cells; a group of tabs fills one cell and stays together. Docked windows that don't fit become floating windows. Floating windows stay floating. Empty cells get useful windows this session doesn't show yet, in this order: Conversation, Terminal, Changes, Activity, Status & helpers, To-do & plan, Preview, Files, Timeline & notes, Design board, Browser, Notepad, Error inbox, Tools & connectors, Style guide, Rules & memory, Future ideas, skipping kinds this session already shows on an extra screen. Any cells still empty after that get Files windows.
- **Reset to standard layout**: replaces the whole worksheet, floating windows included, with the standard grouped layout (above). Only in the main window.
- **Classic 4 × 2**: replaces the whole worksheet, floating windows included, with the layout CodeWorks used before window groups: eight single windows, 4 columns by 2 rows. Only in the main window.

![The Layout menu set to 3 × 3, with the preview and the Apply 3 × 3 button](shot:v2-layout-picker.png)

**Save as template**: asks "Name this layout template:" and saves this worksheet's layout under that name, together with the layout each open extra screen has for this session. Saving under a name that already exists replaces that template without asking.

**Apply template ▾**: your templates; the startup default says "(default)" after its name. Picking one replaces this worksheet's layout with the template's. Groups, their tab order and the tab in front are saved in a template and come back as they were; a template saved before window groups loads as it was. Each extra screen gets its part of the template: an open screen shows it at once, a closed one gets it saved for this project. A screen the template has nothing for stays as it is. Greyed out until you have a template.

**Startup default ▾**: your templates, with ✓ before the one in use. The Projector template ([Projector layout](help:projector)) can't be the startup default: picking it changes nothing. The chosen template's layout is used for any project that has no saved layout of its own yet. Its screen parts, if it has them, are used for a screen that has nothing saved for the project. Greyed out until you have a template.

**How the layout is picked when a session opens** in the main window:
1. The project's own saved layout, if it has one.
2. Else the startup default template.
3. Else the standard layout.

An "Interview me" session is the exception: it always opens with the Interview window wide on the left and the Conversation over the Terminal on the right, and changes to it are never saved as the project's layout.

## Tips and limits

- The **Projector** template made by the Present button ([Projector layout](help:projector)) is different from other templates: **Apply template** on it starts presenting that session and never becomes the project's saved layout, and it has no part for extra screens.
- "Project" here means the project folder: a session started in a subfolder of a project uses the project's layout. A session in a folder that isn't a project (a [folder session](help:glossary#folder-session)) keeps a layout for that folder.
- Two sessions of the same project share one saved layout. Whichever changed last is what the next session there opens with.
- Layouts and templates are kept on this server, so every device you sign in from gets them. The last change saved wins, whichever device made it.
- **Reset to standard layout**, **Classic 4 × 2** and **Apply template** don't ask first and can't be undone, and every window is replaced, so unsaved work in one (an unsaved Files edit, for example) is lost. If you like the layout you have, save it as a template first.
- A template name can be up to 60 characters. A longer name isn't saved, and no message says so.
- Templates can't be renamed or deleted from CodeWorks, and the startup default can't be cleared, only switched to another template. To change a template, arrange the worksheet and save it again under the same name.
- If CodeWorks can't read a project's saved layout as a session opens (CodeWorks restarting, a network blip, your login just ran out), the worksheet shows the standard layout for the moment and saves nothing over the real one. It tries again after 2 and 4 seconds, then every 5 seconds, and at once when the connection comes back; then it shows the saved layout. If you changed the worksheet in the meantime, your change is kept and saved instead.
- Extra screens keep their own layout of each project, apart from the main window's (see [Extra screens](help:screens)). The Layout menu on a screen works the same, without the two reset buttons.
- The saved arrangement includes which windows are maximized, minimized or snapped to a half or quarter ([Windows in a worksheet](help:windows)), and so do templates and the startup default: applying one brings them back that way. **Apply** in the Layout menu (a grid of columns and rows) un-maximizes a maximized docked window, so you see the new grid; floating windows keep theirs. **Reset to standard layout** and **Classic 4 × 2** have none maximized or minimized.

## Related
- [Windows in a worksheet](help:windows)
- [Sessions and worksheet tabs](help:sessions)
- [Window groups and the first-run tour](help:window-groups)
- [Extra screens](help:screens)
- [Interview mode](help:interview)
