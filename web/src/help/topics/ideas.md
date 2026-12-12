---
id: ideas
title: Future ideas
kind: window
covers:
  - web/src/win/parts/FutureIdeas.tsx
  - web/src/win/parts/ideas.ts
  - web/src/win/parts/ideaView.ts
  - web/src/win/parts/IdeaViewPicks.tsx
  - web/src/win/views/ideas.tsx
  - web/src/win/workbook.ts
  - server/src/lib/ideasFile.ts
  - server/src/routes/ideas.ts
  - web/src/win/parts/messageBox.ts
keywords: future ideas, ideas, future options, parked ideas, park it, later, not now, someday, wish list, backlog, suggestions, Claude's suggestions, Add idea, Keep, Drop, Send to Claude, move up, move down, priority, ideas.md, category, categories, category filter, No category, sort, My order, Work required, smallest first
screenshots: v2-ideas-step-empty.png, v2-ideas-step-add.png, v2-ideas-step-order.png, v2-ideas-step-open.png, v2-ideas-step-undo.png, v2-ideas-step-suggestions.png, v2-ideas-step-send.png, v2-ideas-step-filter.png, v2-ideas-step-sort.png, v2-ideas-step-category.png
stamp: 8bc3fe6405cf
---
# Future ideas
Your list of ideas for later, one list per project with the one you want most at the top, plus the ideas Claude suggests, kept in a group of their own until you keep or drop them. When you're ready for an idea, Send to Claude puts it in the message box for you. (New on 2026-10-13.)

This list is also the **Idea** column of the [Plan window](help:plan), the project's roadmap board. It is the same list, not a copy: at the top of this window, "These ideas are also the Idea column of the Plan window." has an **Open Plan** button that shows the board (it adds a Plan window to the worksheet if there is none). Moving an idea to Planned on the board takes it out of this list and puts it on the board; moving it back puts it back.

## How to open it

- In the **Sessions** tab, with a session's [worksheet](help:glossary#worksheet) open, click **Add window** in the menu bar and choose **Future ideas**. The new window floats in the middle of the worksheet with a dark gold header. Drag it by its header onto the edge of another window to dock it there (see [Windows and docking](help:windows)).
- Or turn a window you already have into it: click the name at the left end of that window's header (the name with ▾) and choose **Future ideas**.

It shows the list of the project the worksheet's session works in, so every session of that project shows the same list. A session started in a folder that isn't a project has no list to show: the window says "This folder isn't a project" and reads nothing.

## Walkthrough

1. Open the window in a worksheet of the project. The first time, it says "No future ideas yet" and explains what it is for. If the list can't be read just then (CodeWorks restarting, say), it says "Couldn't read the list: …" and tries again every few seconds by itself; **Try again** reads it at once.

   ![1: the empty window, "No future ideas yet"; 2: Add idea, the button to click first](shot:v2-ideas-step-empty.png)

2. Click **Add idea**. Type the idea's **Title** (what it is, in a few words) and, if you like, its **Details** (what it would do, why, anything Claude should know) and its **Size** (about how big it is, like "about 2 hours" or "a day"). Click **Add**. The idea goes to the end of **Your ideas**, noted with the date and your name.

   ![2: the Add idea form: Title, Details and Size, then Add](shot:v2-ideas-step-add.png)

3. Put the list in order, most wanted first, with the up and down arrows beside each idea (**Move up** and **Move down**). The number in front of each idea is its place in the list. After a move the keyboard stays on that idea's arrow, so Enter or Space moves it again. Once it reaches the top or the bottom, that arrow is greyed out and the keyboard goes to its other arrow, so Enter or Space would move it back.

   ![3: the number in front of each idea is its place; 3: Move up and Move down beside an idea (here Quick capture, just moved up from third to second place; an arrow is greyed out at the top and the bottom of the list)](shot:v2-ideas-step-order.png)

4. Click an idea to fold its details open. Under them are **Send to Claude**, **Edit** and **Remove**. **Edit** opens the same form as Add idea; click **Save** when you're done. **Remove** asks you first. Changed your mind? A note at the top says 'Removed "…".' with **Undo** for 20 seconds: click it and the idea is back where it was.

   ![4: click an idea to open it; 4: Edit and Remove under its details; 7: Send to Claude, step 7 below](shot:v2-ideas-step-open.png)

   ![4: after Remove, the note at the top with Undo for 20 seconds](shot:v2-ideas-step-undo.png)

5. You can also park an idea just by saying so: ask Claude to put what you park in this list instead of adding an unchecked item to PLAN.md. A line saying so in the project's rules (its CLAUDE.md) makes it a standing rule. If Claude doesn't know the list, tell it where it is: the file `.codeworks/ideas.md` in the project folder.
6. Claude can suggest ideas of its own. They wait under **Claude's suggestions**, below your list, in dashed boxes. Click **Keep** to move one to the end of your list, or **Drop** to take it off the list (Drop asks you first, and offers **Undo** afterwards, as Remove does).

   ![6: Claude's suggestions, in dashed boxes under your list, each with Keep and Drop; 8: the note that says the list was reloaded by itself](shot:v2-ideas-step-suggestions.png)

7. When you want to act on an idea, open it and click **Send to Claude**. Its title and details go into this session's [message box](help:glossary#message-box), starting "Let's work on this idea from Future ideas: …", and are **not sent**. Add anything you want, then press **Send** in the Conversation window.

   ![7: the idea in the Conversation window's message box, not sent; 7: Send, once you have added anything you want](shot:v2-ideas-step-send.png)

8. You never need to refresh. While the page is showing, the window checks the file every 5 seconds; when it has changed (Claude added a suggestion, or another window edited the list), the window reloads it and says "The list changed on disk (Claude may have added or edited an idea), so it was reloaded."
9. To see one kind of idea, pick it in the **category** list at the top. It offers **All categories**, every category found in your list with how many ideas it holds (Claude's suggestions count too), and **No category**. Only that category shows, in your own order. The list itself doesn't change: the choice is only about what this window shows.

   ![9: the category list, with a count beside each category; 9: only that category's ideas show, each still numbered by its place in your list; 9: the note that says Move up and Move down are off in this view](shot:v2-ideas-step-filter.png)

10. To see the smallest jobs first, pick **Work required, smallest first** in the sort list. **My order** goes back to your own order. Ideas whose size says no hours ("medium", say) come last.

   ![10: the sort list on Work required, smallest first; 10: the smallest job at the top, read from its size](shot:v2-ideas-step-sort.png)

11. To give an idea a category, open **Add idea** or **Edit** and pick it under **Category**. **New category…** starts a new one. It is written into the title, as `Category · 4. Title`, and you can see it happen in the **Title** box.

   ![11: Category in the Add idea form; 11: the Title box shows what it writes](shot:v2-ideas-step-category.png)

## What each part does

### Top

- **Add idea**: opens the Add idea form.
- The **category** list (shows once the list has a category): **All categories**, each category in the order it first appears in your list, and **No category**, each with its count. See [Categories](help:ideas#categories).
- The **sort** list: **My order** (your list as it is) or **Work required, smallest first**. See [Work required](help:ideas#work-required).
- The count at the right: how many ideas your list holds and how many suggestions from Claude are waiting, like "3 ideas · 2 suggestions from Claude". While a category is picked it says how many of them show, like "12 of 117 ideas".
- "Move up and Move down are off in this view: …", with **Show My order** (only while a category is picked or the list is sorted): why the arrows are gone, and the button that goes back to your own order with every category showing.
- A note bar under it after something happens, with **Dismiss**. Notes that something worked, or that the list was reloaded, clear themselves after 8 seconds; warnings and errors (a change that was refused, say) stay until you dismiss them or a newer note takes their place (a Remove or a Drop clears them for its Undo note), and a note that the list changed on disk never replaces one of those.
- The **Undo** note, after a Remove or a Drop: a note of its own, under the note bar, with **Undo** and **Dismiss** (see **Undo** below).
- "Couldn't refresh the list: …" (small, under the note bar): a later read failed; the list you see stays, and the window keeps checking.

### Your ideas

- **Your ideas**, with "most wanted first" beside it: your list, in your order. When it is empty but Claude has suggestions waiting, it says "Your list is empty. Add an idea, or keep one of Claude's suggestions below." With no suggestions either, the window shows "No future ideas yet" instead.
- Each idea: its place number, its title, and its note line, like "Added 2026-10-13 by Sam · about 2 hours" (when it was added, by whom, and its size). Click it to fold its details open or closed; it says "No details." when there are none.
- The arrows beside it: **Move up** and **Move down** (greyed out at the top and the bottom of the list).
- **Send to Claude** (in the opened details): puts the idea in this session's message box, not sent. The note bar then says where it went:
  - "The idea is in your message box (Conversation window). Add anything and press Send."
  - "The idea is in this session's message box, in its Conversation window. Add anything and press Send.": the session's Conversation window isn't showing right now (its worksheet tab is in the back); the text waits in its message box.
  - "The idea was typed into Claude's input line in the terminal (not sent).": no Conversation window shows this session.
- **Edit**: change its title, details or size.
- **Remove**: takes it off the list once you confirm. The question reads 'Remove "…"?' and says "It is taken out of the list (…). Undo, right after, puts it back, and earlier versions of the list are kept in .codeworks/ideas-history." **Cancel** or **Remove**. Afterwards the Undo note says 'Removed "…".' with **Undo**.

### Claude's suggestions

Shows only while Claude has suggestions waiting. Its heading, **Claude's suggestions**, has "Keep one to put it at the end of your list, or drop it." beside it.

- Each suggestion, in a dashed box: its title and note line (for example "Suggested 2026-10-13 by Claude · a day"); click it to open its details and its **Send to Claude**.
- **Keep** ("Move it to the end of your list"): it joins your list as the last idea, its note now saying when you kept it, and a note at the top says it is now last in your list.
- **Drop** ("Take it off the list"): removes it once you confirm. The question reads 'Drop Claude's suggestion "…"?' with the same words as Remove's; afterwards the Undo note says 'Dropped Claude's suggestion "…".' with **Undo**.

### Categories

A category is read from the idea's title, so your list stays a plain file and any list works. An idea has a category when its title reads `Category · 4. Title`: a short name, then " · ", then a number with a full stop, then the title. For example `Safety · 4. Hard fuel stop` is in **Safety**.

- The name starts with a letter, is at most 4 words and 32 characters, and has no colon and no "·". Capitals and extra spaces don't make a second category: `safety · 5. Key check` is in **Safety** too.
- The number is what tells a category from an ordinary title. `Home · sessions card`, `Fix: Home · 1. Tidy up` and `4. Hard fuel stop` have no category, so they show under **No category**.
- The categories come from your list: rename or remove the last idea of one and it goes from the list by itself. A category you were showing that no idea has any more stays in the list with (0), and the window says "No ideas in this category." with **Show all categories**.
- The picks stay with each window and project, in this browser, and come back after a reload. Two windows can show two different views.

### Work required

**Work required, smallest first** reads hours from each idea's size. Your ideas and Claude's suggestions are each sorted on their own.

- It reads sizes like "about 2 hours", "about 6-10 hours (Claude)", "about 2 to 3 hours", "about 30 minutes", "half a day", "a day", "two days", "2-3 days", "a 3-hour job", "a week" and "a month".
- A range counts as its middle: "about 6-10 hours" counts as 8. A day counts as 8 hours, a week as 40, a month as 160. When a size has several amounts, the first one counts, with a smaller amount right after it added on: "1 hour 30 minutes" is 1.5.
- A size that gives no amount ("small", "medium (step 1 small)", "a few hours"), or no size at all, comes last, in your own order. Ideas with the same hours also keep your order.

### Move up and Move down in a filtered or sorted view

**Move up** and **Move down** change your own order, so they show only in **My order** with **All categories**. In any other view they are gone and a note says why. Everything else works as usual: **Send to Claude**, **Edit**, **Remove**, **Keep** and **Drop** each act on the idea you clicked. An idea's number stays its place in your whole list, so a filtered list can read 2, 5, 9.

A category or a sort never rewrites the file. Only moves and edits do.

### Undo

**Undo** (in its own note after a Remove or a Drop, for 20 seconds) puts the list back exactly as it was before, and says "Undone: the list is as it was before." It is offered only while the list is still as that Remove or Drop left it: another change of yours that goes through, or Claude changing the file, ends it, since putting the old list back then would throw that newer change away. A change that is refused because of hand edits in the file changes nothing, so the Undo note stays. One refused because the list changed on disk meanwhile brings in that newer list, and that ends Undo, as above. If the file changes in the moment you click it, nothing is undone and the note says why ("The list changed on disk since (Claude may have edited it), so that wasn't undone. This is the list as it is now."). Every change the window makes first keeps the version it replaces in the project's `.codeworks/ideas-history` folder (the newest 20), so an older version can still be found there by hand, or by asking Claude.

### Lines that aren't ideas

Each idea starts with a "## " heading. Text in the list that belongs to no idea (a bullet list typed into the file by hand, say) doesn't show as an idea, and the window says so under the list, quoting the first such line: "A line in the list isn't an idea, so it doesn't show here: each idea starts with a "## " heading. The first, in your list: "…". Ask Claude to make it an idea." (or "… lines in the list aren't ideas …" for several). When the list has nothing but such lines, the window says "No ideas the window can show" instead of "No future ideas yet". The lines stay in the file as they are.

### The Add idea and Edit idea forms

- **Title** (needed): what the idea is, in a few words.
- **Category** (optional): **No category**, a category from your list, or **New category…**, which opens a box for a new name. The choice is written into the **Title** box as you pick it, with a number: the idea's own if it has one, else one past the highest in your list. **No category** takes it off again. With a category showing in the window, Add idea starts in it, so the new idea doesn't vanish from the view you added it in.
- **Details** (optional): what it would do, why, anything Claude should know.
- **Size** (optional): about how big it is.
- **Cancel** closes the form without saving. **Add** (or **Save** when editing) saves it; pressing Enter in Title or Size does the same.
- If the idea changed or moved on disk while you were editing it (Claude may have edited the list), your first **Save** doesn't write over it: the form stays open with your text and a warning. Then **Save** puts your version over the new one, and **Load theirs** fills the form with what is there now. If the idea was removed, renamed or copied meanwhile, the window can't tell which idea to change: the button becomes **Add as new idea**, which puts your text at the end of your list.

### Bottom

- "Saved in" and the file's whole path, like "Saved in ~/projects/myapp/.codeworks/ideas.md": where the list lives. Until the first idea is added it adds "(made when the first idea is added)". When the window is too narrow, the end is cut off; hover it to see the whole path.
- If the file holds other sections the window doesn't show, a line names them; they stay in the file as written.

## Tips and limits


- One list per project: every session and every window of the project shows the same list, and another project has a list of its own.
- The list is a plain text file in the project's `.codeworks` folder that Claude can read and edit too: each idea is a heading with its note line and details under it, and Claude's suggestions sit under a heading of their own. Editing it by hand is fine. When the window makes the file, it puts a short note at the top telling Claude how the list works, including that Claude's own ideas go under Claude's suggestions, never straight into your list.
- Only your own account on the box can open the list and its earlier versions: each time the window saves a change, CodeWorks makes the project's `.codeworks` folder (and its `ideas-history` folder) private if it isn't yet, so other accounts (the web server's included) can't read them.


- A title can be up to 200 characters, a size up to 80 and the details up to 20,000; the whole file up to 4 MB. A file that isn't plain text (UTF-8) is shown, but the window won't change it.
- When a button aims at an idea that changed on disk a moment before (Claude was editing the list), nothing is changed. The window shows the list as it is now and says so; try again if you still want to.
- **A change that would hide other ideas is refused.** Before a change is saved, CodeWorks reads the list back as it would be written. If any other idea would go missing or move, or the idea you add or edit wouldn't read back the way you wrote it (a note line written by hand can cause that), nothing is changed. The window then reads the list again and says why in a warning that stays until you dismiss it. When a code block or a comment that was opened by hand in the file and never closed is to blame, the warning names its line: "That change would hide other ideas, so nothing was changed: a code block (```) in the file was opened by hand and never closed, at line 4, in the idea "A" ("```sh"). Close it in the file (or ask Claude to), then try again." Otherwise it says "That change wouldn't read back the way it should (hand edits in the file get in its way), so nothing was changed. Ask Claude to make it in the file." In the Add idea and Edit idea forms the warning shows above the fields, with your text kept.
- **On a CodeWorks page that hasn't reloaded since an update**, a window kind added by the newer version shows with a grey header, **Needs a newer CodeWorks**, and the words "This window needs a newer CodeWorks": reload (the round arrows at the top right) to see it. Meanwhile it keeps its place and your layout is kept (see [Windows in a worksheet](help:windows#a-window-that-needs-a-newer-codeworks)). A page still running a version from before Future ideas came can't do that yet, so right after the update that brings Future ideas, reload every CodeWorks window (the PC's main window and its screens, and the tablet) before you dock a Future ideas window.
- **Send to Claude** never sends anything by itself: press **Send**. When no Conversation window shows the session, the idea is typed into Claude's input line in the Terminal window instead, also not sent. If Claude is asking you something in the terminal at that moment, nothing is typed and the note bar says so: answer Claude first, then click **Send to Claude** again.
- A new title takes the [requirements](help:plan)' links to the idea with it, so picking a category for an idea never breaks them. A note says so when it changed any.
- An idea you add or edit that doesn't fit the category showing goes to its place in the list, and a note says "… isn't in this category, so it isn't shown here. Pick All categories to see it."
- These are parked ideas, not planned work: the **Whole plan** meter in the [To-do & plan window](help:todo) counts PLAN.md's checkboxes, not this list.
- For a question you want Claude to answer, use the [Ask AI window](help:askclaude); for a job you want this session to do as soon as it is free, the [Up next window](help:upnext); for your own notes, the [Notepad](help:notepad).

## Related

- [To-do & plan window](help:todo)
- [Ask AI window](help:askclaude)
- [Plan](help:plan)
- [Notepad](help:notepad)
- [Conversation window](help:conversation)
- [Windows and docking](help:windows)
