---
id: plan
title: Plan
kind: window
covers:
  - web/src/win/parts/Plan.tsx
  - web/src/win/parts/PlanBoard.tsx
  - web/src/win/parts/PlanCardDialog.tsx
  - web/src/win/parts/PlanRequirements.tsx
  - web/src/win/parts/plan.ts
  - web/src/win/parts/planText.ts
  - web/src/win/parts/messageBox.ts
  - server/src/lib/planFile.ts
  - server/src/services/plan.ts
  - server/src/routes/plan.ts
  - web/src/win/views/plan.tsx
  - web/src/win/workbook.ts
slots: plan.tab
keywords: plan, plan window, roadmap, roadmap board, board, kanban, milestone, milestones, requirement, requirements, check the work, check this one, hand to claude, idea column, idea, planned, building, done, category, categories, category filter, sort ideas, My order, Work required, feature, features, card, cards, drag, move to, progress, board.md, requirements.md, load a plan file, download, class project, class, professor, teacher, student, syllabus, assignment, project plan, backups, undo
screenshots: v2-plan-step-empty.png, v2-plan-step-board.png, v2-plan-step-drag.png, v2-plan-step-card.png, v2-plan-step-milestones.png, v2-plan-step-requirements.png, v2-plan-step-check.png, v2-plan-step-idea-filter.png
stamp: 2b602f94b53c
---
# Plan

A roadmap board for the project. Each feature you want is a card that moves across four columns as it gets done: **Idea**, **Planned**, **Building** and **Done**. Cards can be grouped into milestones, each with a progress bar, and linked to the diagrams, files and sessions they belong to. A second tab, **Requirements**, holds the list of things the finished project has to do, which Claude checks its work against. It is for anyone planning a project, and for a professor who wants to hand a class a plan. (New on 2026-10-30.)

## How to open it

- In the **Sessions** tab, with a session's [worksheet](help:glossary#worksheet) open, click **Add window** in the menu bar and choose **Plan**. The new window floats in the middle of the worksheet with a deep olive header. It never opens by itself. It is also a tab of the ready-made **Plan** group (Add window › Window groups), and a project with nothing saved opens with that group in its standard layout (see [Window groups](help:window-groups)). Drag it by its header onto the edge of another window to dock it there (see [Windows and docking](help:windows)).
- Or turn a window you already have into it: click the name at the left end of that window's header (the name with ▾) and choose **Plan**.
- From [Future ideas](help:ideas): its **Open Plan** button at the top.

It shows the plan of the project the worksheet's session was started in, so every session of that project shows the same plan, and never another project's. A session started in a folder that isn't a project has no plan: the window says "This folder isn't a project".

## Walkthrough

1. Open the window in a worksheet of the project. If the project has no plan yet, it shows a short "What is this?" panel: a [roadmap board](help:glossary#roadmap-board) where ideas become planned features, then built, then done, and a list of [requirements](help:glossary#requirement) that Claude checks the work against. Under it are three buttons: **Add a feature**, **Add a requirement** and **Load a plan file you were given** (for a class: see below). Ideas you already parked in [Future ideas](help:ideas) show in the **Idea** column straight away.

   ![1: the empty window with its "What is this?" panel; 2: Add a feature, Add a requirement and Load a plan file you were given](shot:v2-plan-step-empty.png)

2. Look at the **Board** tab. It has four columns side by side, each with the number of cards in it (in a narrow window they wrap onto two rows):
   - **Idea**: things you might want. This is your [Future ideas](help:ideas) list, the same ideas in the same order, plus the ideas Claude suggests (dashed boxes whose note says Claude suggested them, with **Keep** and **Drop**).
   - **Planned**: features you have decided to build.
   - **Building**: features being built now.
   - **Done**: features that are built and tested.

   Above the columns, the top bar has a milestone filter (**All**, each milestone, or **No milestone**), a search box that looks in titles and details, an on/off switch for Claude's suggestions, **Add feature**, and a menu with **Load a plan file…**, **Download board.md** and **Download requirements.md**.

   ![2: the four columns, each with its count; 2: the top bar with the filters and Add feature](shot:v2-plan-step-board.png)

3. Click **Add feature**. Type the feature's **Title** (what it is, in a few words) and, if you like, its **Details**, its **Size** (about how big it is, like "about 2 hours") and its **Milestone** (see step 5). Pick the column it starts in and click **Add**. A feature added to **Idea** goes to the end of your Future ideas list.
4. Move a card to another column by dragging it there; a line shows where it will land. You can also move a card without dragging: open its menu (the **⋯** button on the card) and choose **Move to ▸** and a column, or **Move up** or **Move down** to change its place in the column. With the keyboard, focus a card and press **Alt** with the up or down arrow to change its place, or **Alt** with the left or right arrow to move it to the column on that side. The first card in a column is the one you want most. Moving an idea to **Planned** takes it out of the Future ideas list and puts it on the board; moving it back to **Idea** puts it back (see "How it works with Future ideas" below).

   ![4: dragging a card to Building; the line shows where it will land](shot:v2-plan-step-drag.png)

5. Group features into **milestones**, points on the way to a finished project, like "First version" (give each a name and, if you like, a due date). The **Milestones…** button at the end of the strip above the columns opens the list where you add, edit, move and remove them. The strip above the columns shows each milestone with a progress bar, "3 of 5 done", and its due date; the bar counts the cards of that milestone that are in **Done**. Click a milestone to show only its cards (the milestone filter in the top bar does the same). Choose a card's milestone in its form. A milestone can be edited (renaming it renames it on its cards too), moved up or down, or removed (it asks first; its cards stay where they are and only lose their milestone, and a note with **Undo** shows right in that list).

   ![5: the milestone strip: a progress bar, "3 of 5 done" and the due date on each milestone](shot:v2-plan-step-milestones.png)

6. Click a card to open it. It shows the details, the milestone, and its links as small chips: a **diagram** (a [Mermaid](help:glossary#mermaid) or other diagram file in the project), a **file**, and a **session**. Click a file chip to open it in the [Files window](help:files), a diagram chip to open it in the [Flowchart window](help:flowchart) (a file outside `docs/diagrams` opens in Files), a session chip to go to that session's worksheet. A link whose file isn't there is struck through and says "not found"; one that points outside the project says "outside the project" and is never opened. Under the details are **Edit**, **Hand to Claude** and **Remove**.

   ![6: an opened card with its links; 7: Hand to Claude, Edit and Remove](shot:v2-plan-step-card.png)

7. When you want a feature built, open its card and click **Hand to Claude**. A message goes into this session's [message box](help:glossary#message-box) and is **not sent**: it names the feature, gives its details and links, lists the requirements that point at it, and asks Claude to move the card to **Building** when it starts and to **Done** when it is built and tested. Read it, add anything you want and press **Send** in the Conversation window. The card also gets a link to the session, if the session is running and the card has no link to it yet (an ended session is not linked, and the note says so). (An idea card has **Send to Claude** instead, as in Future ideas.)
8. Click the **Requirements** tab. It lists the project's requirements, numbered R1, R2, and so on, with a summary on top like "4 met · 1 not met · 2 unclear · 3 not checked". Click **Add requirement**, write the requirement as one sentence a person could check ("New users can make an account with an email and a password"), add details if you like, and tick the features it belongs to (they are picked from the board's cards and ideas). A card then shows chips for the requirements that point at it. Edit, remove, **Move up** and **Move down** work as on the board.

   ![8: the Requirements tab: the numbered list, the summary and Add requirement](shot:v2-plan-step-requirements.png)

9. To find out whether the work meets them, click **Check the work** (every requirement) or open one requirement and click **Check this one**. Again a message goes into the message box, **unsent**. It asks Claude to read the code, then write under each requirement one status line: **met**, **not met** or **unclear**, the date, and a one-line reason naming the file that shows it. Press **Send**. When Claude is done, the window shows each requirement's badge (green met, red not met, amber unclear, grey "Not checked yet") and the reason beside it. It reloads by itself, so you don't need to refresh.

   ![9: Check the work in the message box; the badges and reasons Claude wrote back](shot:v2-plan-step-check.png)

10. Changed your mind? After a **Remove**, a **Drop** or a **Load a plan file**, a note at the top says what happened with **Undo**, for a short while. Click it and the file goes back to how it was. A move between Future ideas and the board has no Undo: move the card back. (Loading a plan file when you had none, or the same one again, replaces nothing, so there is nothing to undo.) Earlier versions of every file are kept (see "Where the files are").

## What each part does

- **Board** and **Requirements** (the two tabs): the cards in their four columns, and the numbered requirements with their statuses.
- **The top bar**: the milestone filter, the search box, the Claude's suggestions switch, **Add feature**, and the menu with **Load a plan file…**, **Download board.md** and **Download requirements.md**.
- **The milestone strip** (above the columns): each milestone with its progress bar, "3 of 5 done" and its due date; click one to show only its cards.
- **A card**: its title, its note line (who added it, when and how big), its milestone, link chips (diagram, file, session) and requirement chips (R1 in green when met, red when not met, amber when unclear, grey when not checked). Click it to open its details with **Edit**, **Hand to Claude** and **Remove**.
- **A suggestion from Claude** (in the Idea column, in a dashed box whose note says Claude suggested it): **Keep** puts it in your list, **Drop** takes it off.
- **Check the work** and **Check this one** (Requirements tab): ask Claude to check the code against the requirements and write each status back.

## For a class

When the class uses [Course kit](help:course-kit), the Plan window also has an **Assignment** tab in a project made from a course: it checks what Hand in will pack, hands the work in and shows a teacher's new version side by side.

With [Autograding](help:autograding) on, a **Grade** tab runs the teacher's approved tests (a `grading.json` in the project) and shows a practice score with feedback, "as run on your server".

A professor can hand a class a project plan as two plain text files, and each student's CodeWorks shows it as a board.

- **The professor** writes `board.md` (the milestones and the features, in whichever columns they start) and `requirements.md` (what the finished project must do), or builds them in this window and clicks **Download board.md** and **Download requirements.md** in the menu.
- **Each student** opens the Plan window in their project and clicks **Load a plan file you were given** (or, once there is a plan, the menu's **Load a plan file…**), then picks the file. CodeWorks first keeps the file it replaces, then shows the new one. A file that doesn't look like a board or a requirements list is refused with a reason, and nothing is changed. Load the board file and the requirements file one after the other.
- **The student** then moves features across the board as they build them, hands them to Claude and uses **Check the work** to see which requirements are met. The professor can ask for the two files back (download them from the student's window) and read the statuses.

A sample plan for a class is in `docs/samples/plan/` in the CodeWorks folder.

### What the files look like

Both are ordinary text (Markdown), so you can write them in any editor. A `board.md` has a `# Milestones` section and one section for each column. A milestone or a feature is a `## ` heading. Right under a feature's heading goes one line in underscores with who added it, when, how big it is and its milestone, then its links (one per line), then the details:

```
# Milestones

## First version
_Due 2026-11-15_

What the first version has to do.

# Planned

## Sign-up form
_Added 2026-10-30 by Sam · about 2 hours · Milestone: First version_
- Diagram: docs/diagrams/signup.mmd
- File: web/src/Signup.tsx

New users make an account with an email and a password.

# Building

# Done
```

A `requirements.md` has a `# Requirements` section and one `## R1. ...` heading for each requirement. Under it, Claude writes the status line when asked to check. A `- Feature:` line names a card from the board. Then come the details:

```
# Requirements

## R1. New users can make an account with an email and a password
_Status: not met · checked 2026-10-30 · The sign-up form has no password field yet (web/src/Signup.tsx)._
- Feature: Sign-up form

Passwords are at least 8 characters.
```

Number a requirement once and never renumber it. A professor writing the file by hand leaves the status line out: it is Claude's to write.

## How it works with Future ideas

The **Idea** column is your [Future ideas](help:ideas) list. Nothing was copied out of it: the column and the Future ideas window read and change the same file, `.codeworks/ideas.md`, so every idea you already had is on the board the first time you open it, word for word, and "park it" still puts new ideas there from any session.

- An idea leaves the list only when you move it to **Planned** (or on to **Building** or **Done**). Its title, note line and details then move into `board.md` unchanged.
- Move the card back to **Idea** and it goes back into the list at the place you drop it, unchanged.
- The first time the Plan window opens in a project that has a list, CodeWorks makes one safety copy of it in `.codeworks/plan/backups/` (named `ideas-before-plan-` and the date). It is made once and never deleted. The Future ideas window also keeps its own earlier versions, as before.
- The Future ideas window stays, with a line at the top, "These ideas are also the Idea column of the Plan window.", and an **Open Plan** button.
- At the top of the **Idea** column are the same two lists as in [Future ideas](help:ideas#categories): a **category** list and a **sort** list (**My order** or **Work required, smallest first**). They change only what the column shows, and no other column. The category list's counts follow the **Claude's suggestions** switch.
- In any view but **My order** with **All categories** and nothing in the search box, a card's place in the column isn't its place in your list, so **Move up**, **Move down** and **Alt** with the up or down arrow are off, and so is dragging an idea within the column; a note in the column says so. Moving an idea to another column still works, by dragging or from its menu. A card dragged into a filtered or sorted **Idea** column goes to the end of your list, and a note says so if the view then hides it.
- Under a category filter, the **+** at the top of the **Idea** column starts the new idea in that category. An idea's form has a **Category** field, as in Future ideas; a card on the board doesn't.

  ![the Idea column's category and sort lists; the note that moves are off in this view](shot:v2-plan-step-idea-filter.png)

## Claude keeps the board current

The message that **Hand to Claude** puts in the message box tells the session how to keep the board right: when it starts a feature it moves that card's whole section under `# Building` in `board.md`, and when the feature is built and tested, under `# Done`, changing nothing else. The window notices the change within a few seconds and moves the card. A note at the top of `board.md` tells any other Claude session in the project the same rules, so a session you didn't hand a card to can keep the board current too.

## Where the files are

All in the project's `.codeworks` folder, next to the Future ideas list:

- `.codeworks/ideas.md`: the Idea column (Future ideas).
- `.codeworks/plan/board.md`: the milestones and the Planned, Building and Done cards.
- `.codeworks/plan/requirements.md`: the requirements, with the statuses Claude wrote.
- `.codeworks/plan/history/`: before every change, the version it replaces (the newest 20 of each file). **Undo** puts one back while the file is still as that change left it.
- `.codeworks/plan/backups/`: the one-time copy of the Future ideas list, from the first time the window opened.

Editing the two plan files by hand is fine.

## Tips and limits

- **What it never does:** the window never decides that a requirement is met: only Claude writes a status, and only when you ask it to check. Editing a requirement's title or details takes its status line off (it was checked against the old words) and the window says so; changing only which features it points at keeps the status. And none of the Claude buttons ever sends anything by itself: they put the text in the message box and you press **Send**. When no Conversation window shows the session, the text is typed into Claude's input line in the Terminal window instead, also not sent.
- It is a planning board, not a task runner: moving a card doesn't start any work. Use **Hand to Claude** for that.
- The Plan window doesn't replace the [To-do & plan window](help:todo) (Claude's step checklist for the current task and the project's PLAN.md), [Up next](help:upnext) or the [Notepad](help:notepad); they work as before.
- One plan per project: every session and every window of the project shows the same board, and another project has its own. While the page is showing, the window checks the files every 5 seconds and reloads when Claude or another window changed them. The tab you are on and your filters are kept while CodeWorks restarts or reconnects, per window and per project. A form you had open (a feature, a requirement or a milestone) is kept too, but it doesn't open by itself: a note at the top says "You have an unfinished form" with **Open it** and **Throw it away**. Pressing Escape, or clicking outside a form you have typed in, asks before it throws the text away.
- A change that would hide or lose other cards or requirements is refused, as in Future ideas: CodeWorks reads the file back as it would be written and writes it only if everything else is as it was. The window then says why. A card that changed or moved on disk a moment before your click isn't changed either; the window shows the board as it is now, and you can try again.
- A heading in the files that the window doesn't know stays in the file and is named at the bottom; text under no card isn't shown as a card, and the window says so and quotes the first such line. A code block or comment opened by hand and never closed blocks changes, and the warning names its line.
- A title can be up to 200 characters, a size up to 80, the details up to 20,000; a card has up to 30 links and a requirement up to 50 features; each file up to 4 MB. A file that isn't plain text (UTF-8) is shown, but the window won't change it.
- An idea whose first line starts with `Milestone:` can't move to the board until you reword that line: on the board that line would read as the card's milestone, and moving the card back would lose it. The window names the line. Words like that further down are fine.

## Related

- [Future ideas](help:ideas)
- [To-do & plan window](help:todo)
- [Files window](help:files)
- [Conversation window](help:conversation)
- [Windows and docking](help:windows)
