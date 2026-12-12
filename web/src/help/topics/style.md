---
id: style
title: Style guide window
kind: window
covers:
  - web/src/win/parts/StyleGuide.tsx
  - web/src/win/parts/styleGuide.ts
  - server/src/routes/styleGuide.ts
  - server/src/services/styleScan.ts
  - server/src/lib/styleGuide.ts
  - mods/codeworks-bridge/hooks/lib.ts
  - mods/codeworks-bridge/hooks/parts/core.tsx
  - web/src/win/parts/messageBox.ts
  - web/src/win/views/style.tsx
keywords: style guide, colours, colors, fonts, text sizes, line height, spacing, corner radius, rounded corners, contrast, wcag, dark mode, light mode, scan, check, style.md, style-guide.json, look and feel, theme of a project
screenshots: v2-style-guide.png, v2-style-check.png, v2-style-step-start.png, v2-style-step-scan.png, v2-style-step-colours.png, v2-style-step-sample.png, v2-style-step-fonts.png, v2-style-step-sizes.png, v2-style-step-radius.png, v2-style-step-save.png, v2-style-step-check.png, v2-style-step-send.png, v2-style-step-conflict.png
stamp: 88e117a88068
---
# Style guide window

One page per project that says how its screens should look: its colours (for light and dark mode), fonts, text sizes, spacing and corner rounding. When you save it, CodeWorks writes it where Claude reads it, so the screens Claude builds in that project use those values; **Check** lists the places in the project that don't.

## How to open it

- **Sessions** › **Add window** › **Style guide**, in a session of the project. It shows that project's guide. The new window floats in front; drag it by its header to dock it (see [Windows](help:windows)).
- A session whose folder isn't a project shows "This folder isn't a project" instead: a guide belongs to a project.

## Walkthrough

1. Start from something. A project without a guide shows CodeWorks' default values and the status **Not saved yet**. Press **Scan** to have CodeWorks suggest a guide from the colours, fonts and sizes the project's own style files already use ("Suggested from 4 files in the project: review and press Save."), or keep the default.

   ![1: Scan, to suggest a guide from the project's own style files; 1: the status, "Not saved yet", while the project has no saved guide](shot:v2-style-step-start.png)

   ![1: after Scan, a note saying what it found ("Suggested from some files…: review and press Save"; the status says Unsaved changes until you press Save)](shot:v2-style-step-scan.png)

2. Set the colours. Under **Colours**, choose **Light** or **Dark**, then set each colour with its swatch (it opens a colour picker) or by typing its hex code (the colour written as # and six digits or letters a to f), like `#2563eb`. Do both modes.

   ![2: Light and Dark; 2: a colour's swatch (click it for the colour picker) and its hex code box](shot:v2-style-step-colours.png)

3. Watch the right side. **Sample** draws a page made from your values: a page title, body text with a link and a bit of code, secondary text, a tag, buttons, a heading and more. Above it, **Contrast** says whether each kind of text is easy to read on its background: "17.85:1 AA pass" in green, or "fail" in red. [WCAG](help:glossary#wcag) AA, the usual readability standard, asks for at least 4.5:1 for text.

   ![3: the two contrast badges that fail, white text on a pale yellow button and the same yellow used for links (both 1.32:1); 3: the sample page, drawn from the values in the form](shot:v2-style-step-sample.png)

4. Set the **Fonts**: **Body**, **Headings** and **Code**. Type a list of font names or pick a common one from the ▾ next to the box.

   ![4: the three font boxes, Body, Headings and Code](shot:v2-style-step-fonts.png)

5. Set the **Text sizes (px)** from **Fine print** up to **Page title**, the **Line height**, the **Spacing steps (px)** and the **Corner radius (px)** values.

   ![5: the text sizes and the line height](shot:v2-style-step-sizes.png)

   ![5: the corner radius values, each with a box showing the corner](shot:v2-style-step-radius.png)

6. Press **Save** (or Ctrl+S). The status says **Saved** and a green line says "Saved. CodeWorks sessions in this project now get docs/STYLE.md automatically."

   ![6: Save, the status "Saved", and the green line saying where it went](shot:v2-style-step-save.png)

7. Check the project: press **Check**. **Check results** lists each place in the project's screen files that uses a colour, font, text size, spacing or corner value the guide doesn't have: the file, the line, the value, the guide's nearest value after an arrow, and the line of code.

   ![7: after Save, Check, then the Check results tab: each place with its line, its value and the guide's nearest value after the arrow; 8: Send to Claude](shot:v2-style-step-check.png)

8. Press **Send to Claude** in the results. The list (up to 60 places at a time) and instructions to fix them go into your Conversation message box. Press **Send**; when Claude is done, press **Check again**.

   ![8: the list in the Conversation window's message box, not sent; 8: Send, when you are ready](shot:v2-style-step-send.png)


![The Style guide window just after Save: the colour form on the left, the contrast badges and the sample page on the right](shot:v2-style-guide.png)

## What each part does

The toolbar:

- **Scan**: suggests a whole guide from the project's style files and puts it in the form, replacing what is there (with unsaved changes it asks first: "Scan replaces what is in the form with its suggestion. Your unsaved changes will be lost. Scan anyway?"). Nothing is saved until you press **Save**.
- **Check**: compares the project with the saved guide (not with unsaved changes in the form) and opens **Check results**. Without a saved guide: "Save a style guide first: Check compares the project against the saved guide."
- **Reset to default**: puts CodeWorks' default guide in the form ("Back to the default guide. Nothing is saved until you press Save.").
- "1 field needs fixing" (in red): a value can't be saved yet. The field itself says what is wrong, in red, under it.
- The status: **Loading…**, **Not saved yet**, **Unsaved changes**, **Saving…**, **Saved**, or **Invalid file on disk** in red.
- **Save** (Ctrl+S): saves the guide. Greyed out when nothing changed since the last save or a field needs fixing; hovering it names the first problem. In a project with no saved guide yet it is on from the start, so the default guide can be saved as it is.

The form, on the left:

- **Colours**, with **Light** and **Dark** tabs: **Page background**, **Cards and panels**, **Text**, **Secondary text**, **Borders and lines**, **Main buttons and links**, **Text on main buttons**, **Success**, **Warning**, **Danger / errors** and **Information**. Each has a swatch (click it for a colour picker) and a box for its hex code; `#abc` becomes `#aabbcc` when you leave the box.
- **Fonts**: **Body**, **Headings** and **Code**. Each has a box for a list of font names, separated by commas, first choice first, and a ▾ list of common ones: System UI, Segoe UI, Helvetica / Arial, Inter, Roboto, Open Sans, Georgia (serif), Merriweather (serif), System monospace, Cascadia / Consolas, Courier.
- **Text sizes (px)**: **Fine print**, **Small**, **Body text**, **Large**, **Heading** and **Page title**, each 8 to 96, and each at least as big as the one above it. The word "Sample" next to each shows the size.
- **Line height**: 1 to 2.5 "times the text size".
- **Spacing steps (px)**, "margins, padding and gaps use only these": 2 to 12 steps, each 0 to 256, with a bar showing its size. ✕ removes a step; **Add step** adds a bigger one. Save puts the steps in order, smallest first, and drops a step that is there twice.
- **Corner radius (px)**: **Small (inputs, tags)**, **Medium (buttons)**, **Large (cards, dialogs)** and **Pill (fully round)**, each 0 to 999, with a box showing the corner.
- Under the form, once the guide has been saved: "Saved in docs/style-guide.json. Claude reads docs/STYLE.md (made from it), and .claude/rules/style-guide.md points any Claude Code session working on UI files to it. CodeWorks sessions in this project get STYLE.md automatically."

The right side (beside the form in a wide window, under it in a narrow one):

- **Sample** tab: **Showing** **Light** or **Dark** (the same switch as the **Light** and **Dark** tabs over the colours: changing one changes both); **Contrast (light): WCAG AA needs 4.5:1 for text** with a badge for each of 10 pairs (**Text on the page**, **Text on cards**, **Secondary text on the page**, **Secondary text on cards**, **Text on main buttons**, **Links on the page**, **Danger text on the page**, **Success text on the page**, **Warning text on the page**, **Information text on the page**; "not a colour yet" while a hex code is unfinished); then the sample page.
- **Check results** tab (with the count after a check): before a check, "Press Check to list the places in this project that don't follow the saved guide." After one: "18 places in 2 files (4 UI files looked at)", a count per kind (**colour**, **font**, **text size**, **corner radius**, **spacing**), **Check again** and **Send to Claude**. Then each file and its places: "line 8", the kind, the value, an arrow and the guide's nearest value, and the line of code. "Check used the saved guide, not the changes in the form: save, then Check again." shows when the form changed after the check. With nothing found: "Nothing found: the project's UI files use only the guide's values (or are marked style-guide-ignore)."

Bars under the toolbar (the ones you can close have **Dismiss**):

- A warning when the guide changed on disk: "The style guide changed on disk since it was loaded here (Claude or another window may have saved it)." with **Keep mine** (save yours over it) and **Load theirs** (take the saved one into the form). When the file was deleted meanwhile: "The style guide file was deleted on disk. Keep mine saves it again." When it was changed into something that isn't a valid guide: "The style guide file on disk changed and is not valid now. Keep mine replaces it." (**Load theirs** is greyed out in those two cases.)

  ![The warning when the guide changed on disk: Keep mine (left) saves yours over it, Load theirs (right) takes the saved one into the form](shot:v2-style-step-conflict.png)

- An error when the saved file can't be read: "The saved style guide can't be used:" and why. "The form shows the default; Save replaces the file."
- After **Scan**: "Suggested from N files in the project: review and press Save." with notes about what it found.
- Short notes after Save, Check or Send to Claude, for example "The list is in your message box (Conversation window). Add anything and press Send." Good news goes away by itself after 10 seconds; warnings and errors stay until you press **Dismiss**.

![Check results: each place that uses a value the guide doesn't have, with the guide's nearest value](shot:v2-style-check.png)

## Tips and limits

- **What Save writes**, in the project: `docs/style-guide.json` (the values), `docs/STYLE.md` (the guide in words, for Claude) and `.claude/rules/style-guide.md` (it tells any Claude Code session working on screen files to follow STYLE.md). Don't edit STYLE.md or the rules file by hand: the next Save writes them again. Change the guide here.
- **How Claude gets it:** each CodeWorks session in the project, or in a folder inside it, gets `docs/STYLE.md` (its first 8 KB) at the start of every conversation, with the line "Follow it when building or changing any screen: use only its colours, fonts, sizes, spacing and corner radii; ask before adding a new value." After you save a change, a running session gets the new guide with its next message. Sessions started outside CodeWorks get it through the rules file when they work on screen files.
- **What Scan and Check read:** the project's screen files (.css, .scss, .less, .html, .php, .tsx, .jsx, .vue and .svelte), up to 3000 of them. They skip folders like node_modules, vendor, dist and build, minified files, and in a [git](help:glossary#git) project the files git ignores. Colours written as Tailwind classes (like bg-blue-500) aren't seen; Scan says so when the project uses Tailwind.
- **A line that is different on purpose:** put a comment containing style-guide-ignore on that line, and Check leaves it out.
- **Big projects:** Check shows at most 500 places ("Showing the first 500 of" the total), and **Send to Claude** hands over 60 at a time: send, let Claude fix them, then **Check again** for the next ones.
- **Where the list goes:** **Send to Claude** puts it in the session's Conversation message box (on this screen or another), or types it into Claude's input line in the Terminal, not sent, when there is no Conversation window. When the session's worksheet tab isn't the one showing, the list waits in its message box: "The list is in this session's message box: switch to its tab and press Send." While Claude is asking you something it refuses: "Claude is waiting for your answer in this session. Answer it first, then send this."
- **Unsaved changes are kept for a day.** Switch tabs, move the window or close it, and your changes come back in the form the next time ("Your unsaved changes are back in the form. Press Save to keep them."). Reloading CodeWorks with unsaved changes asks first.
- **Saving never overwrites a change made meanwhile** (by Claude or another Style guide window): you get **Keep mine** or **Load theirs** first.
- **Sizes must go up:** Fine print must be the smallest and Page title the largest, or Save stays greyed out.
- **It is the project's look for Claude, not CodeWorks' look.** CodeWorks' own light or dark theme is set on the Settings tab, and the Design board's **Style** panel only styles drawing shapes.

## Related

- [Design board window](help:design)
- [Rules & memory window](help:rules)
- [Conversation window](help:conversation)
- [New project](help:new-project)
- [Settings](help:settings)
