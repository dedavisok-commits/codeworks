---
id: interview
title: Interview window
kind: window
covers:
  - web/src/win/parts/Interview.tsx
  - web/src/win/parts/InterviewDialog.tsx
  - server/src/routes/interview.ts
  - server/src/services/interview.ts
  - web/src/win/parts/QuestionCard.tsx
  - web/src/win/views/interview.tsx
slots: interview.row, interview.finished
keywords: interview, interview me, idea, spec, specification, requirements, questions, not sure you decide, change an answer, send to planning, plan, plan.md, docs/specs
screenshots: v2-interview-question.png, v2-interview-finished.png, v2-interview-step-dialog.png, v2-interview-step-question.png, v2-interview-step-change.png, v2-interview-step-finished.png
stamp: 182bee27319e
---
# Interview window

**Interview me** turns a rough idea into a written plan. Claude asks you about the idea one question at a time, as big clickable cards, and writes a [spec](help:glossary#spec) (a plain description of what to build) as you answer. The Interview window shows the question, your answers so far and the spec as it grows; when the spec is finished, one button has Claude turn it into PLAN.md. Nothing gets built until you ask.

## How to open it

- **Home** › the **Projects** card › **Interview me** (at the top of the card: you choose the project in the box), or **Interview me** on a project's own row (that project is chosen for you).
- Either way a new session starts, and its worksheet opens on the Interview window: wide on the left, with the Conversation and Terminal windows on the right.
- Interviews run in a project; a folder that isn't a project can't have one.
- **Sessions** › **Add window** › **Interview** shows the interview of a session that was started with **Interview me**. In any other session it says "This session wasn't started with "Interview me", so there is no interview to show."

## Walkthrough

1. Press **Interview me**. Choose the **Project**, write **Your idea** in a sentence or two (or press **Dictate**, say it, and press **Stop**), pick the **Size** if you want Quick or Full instead of Standard (see [Right-sized specs](help:right-sized-specs)), pick the **Model** (and, with two Claude accounts, the **Claude account**), leave the snapshot box as it is, tick **Coordinator** if you want an Opus coordinator to run it (see below), and press **Start the interview**.

   ![1: Project, Your idea, Model, the Coordinator box and Start the interview](shot:v2-interview-step-dialog.png)
2. Claude first looks around the project, reading only ("Claude is looking at the project before the first question…"), and creates the spec file before its first question: `docs/specs/` followed by the first words of your idea and `.md`.
3. Answer the question card. Click an option: one click answers it. The option Claude recommends comes first and ends with "(Recommended)". Or type your own answer in **Type something else…** and press Enter or **Send answer**. Or press **Not sure, you decide** to let Claude choose; it writes down what it chose, and why, under "Decided by Claude" in the spec. Or press **Don't answer** to skip the question.
4. Watch the bar above the card: "Question 3 of about 12 · about 9 more after this". The numbers are Claude's own guess and change as it learns more; Claude is told to ask only what matters, usually 8 to 15 questions in all (two to four for a **Quick** interview, 15 to 25 for a **Full** one). For a Standard interview the topics come in this order: who uses it, which screens it needs, what data it keeps, rules and edge cases, how it should look, and how you'll know it's done. A Quick interview has only two (what changes and where it shows up, and how you'll know it's done); a Full one adds the project principles and the checkable requirements.
5. Read the spec on the right. It is updated after every answer ("updated just now"); sections Claude hasn't asked about yet say "Not asked yet."

   ![3: the options, the Type something else… box, Not sure, you decide and Don't answer; 4: the progress bar; 5: the spec on the right](shot:v2-interview-step-question.png)
6. Change an earlier answer: under **Your answers so far**, press **Change** next to it, then click another option, or type the new answer and press **Change answer**. Claude updates the spec and carries on. The answer then shows "Changed from:" and the old one.

   ![6: an earlier answer opened for changing: the new answer typed, and Change answer](shot:v2-interview-step-change.png)
7. When every topic is covered, the spec's badge turns **Finished** and the left side says **The spec is finished**. Read it, and change any answers that need it.
8. Press **Send to planning** (it is greyed out while Claude is still working). Claude writes PLAN.md in the project from the spec, as a checklist in the order to build it (a new section if PLAN.md is there already); the **Whole plan** meter follows it from then on. The button now says **Sent to planning**. Nothing is built yet.

   ![7: the finished card and the spec's Finished badge; 8: Send to planning](shot:v2-interview-step-finished.png)
9. When you want it built, tell Claude so in the Conversation window.

![The Interview window asking its first question, with the spec on the right](shot:v2-interview-question.png)

## What each part does

The **Interview me** box:

- "Give Claude a rough idea. It asks you about it one question at a time (click an answer, type your own, or let it decide), and writes the spec as you go."
- **Project**: which project the interview is about, and where the spec is written.
- **Your idea**: "A sentence or two is enough, e.g. “a parts inventory screen for the shop”." **Dictate** next to it lets you say it instead of typing. Up to 4000 characters: the details come out in the interview.
- **Size** (with Right-sized specs on, which it is to begin with): **Quick**, **Standard** or **Full**, with one line under the picked one saying what it asks and writes; **Standard** is picked to begin with and is the interview described here. **Start from a spec folder…** fills **Your idea** from a Spec Kit or Kiro folder in the project. Both are in [Right-sized specs](help:right-sized-specs).
- **Model**: **Opus · Most capable**, **Sonnet · Fast and strong** or **Haiku · Quickest** (your Settings default is picked).
- **Claude account** (**Main** or **claude2**): which Claude account the interview uses up. "Which of your Claude accounts this interview uses up. The conversation, rules and memory are the same on both." It shows only when the second account exists; an account that isn't signed in is greyed out with "not signed in". It starts on the account picked under **New sessions start on** in Settings › Claude accounts (Main to begin with), or on the first signed-in account when that one isn't signed in. The names are the ones you gave the accounts there ([Claude accounts](help:accounts)).
- "Claude only reads the project and writes the spec (in docs/specs/). It builds nothing until you ask."
- **Coordinator: an Opus coordinator you talk to, an Opus main coder that does the coding** (off to begin with, unless Settings › **Start sessions as Coordinator sessions** is on; unticked, it is a plain session): the interview runs in a [Coordinator session](help:glossary#coordinator-session). The line under it says: "The coordinator asks you the questions and writes the spec itself. When you say build it, an Opus main coder does the coding in the background while you keep talking to the coordinator." The interview, the spec and **Send to planning** work just as they do without it; no [main coder](help:glossary#main-coder) starts until you say to build. Ticking it picks Opus, and **Model** shows the note "Coordinator sessions run on Opus"; picking another model unticks it.
- **Cancel** and **Start the interview** ("Starting…"). It stays greyed out until there is a project and an idea.

The Interview window, left side:

- **Interview** and your idea (its first three lines).
- The progress bar and its line: "Claude is reading the project before the first question", "Question 3 of about 12 · about 9 more after this" (or "· nearly done"), or "Finished · 7 questions answered".
- The question card: "Claude is asking you", the question with its number badge (like "1 of ~12"), the options (each with a line saying what it means), **Type something else…**, **Send answer** (once you typed), **Not sure, you decide** and **Don't answer**. After you answer: "Answered. Waiting for Claude to carry on…".
- What shows when there is no question: "Claude is updating the spec and thinking of the next question…" while Claude works; "This session has ended. Continue it from Home to carry on with the interview." when the session ended; "Claude isn't asking anything right now. Type in the Conversation window to tell it to carry on." when Claude stopped without asking. When Claude asks your permission for something instead, its question and choices show here, as in the Conversation window.
- **The spec is finished**: "It's in" the spec's file, "Read it on the right; change any answer below and Claude updates it.", **Send to planning** (**Sent to planning** once sent) and "Writes PLAN.md (a new section if there is one already). Nothing gets built yet."
- Under your idea, a Quick or Full interview says so ("Quick interview: a short spec for a small job.").
- **Export as…** on the finished card (Right-sized specs): writes the spec out as a Spec Kit or Kiro folder ([Right-sized specs](help:right-sized-specs)).
- **Your answers so far**: each question with its number and your answer (in blue), or "Not answered" for one you skipped, and "Changed from:" after a change. **Change** (**Answer it** for a skipped one) opens the other options and the box **Or type the new answer…** with **Change answer**; **Keep it** closes them again. A changed answer is remembered only when it comes from your own browser: your signed-in login and its token, through Apache (the program holding the other end of the connection must be Apache's own, which a Claude session's programs are not, whatever headers they add), carrying Apache's stamp for one of your devices; on a clean server the Cloudflare Access pass stands for Apache. Anything else, a Claude session's programs included, is refused and nothing is kept. A session that can use sudo, or run code as www-data (for example a PHP page in a site Apache serves from a folder it can write), can get past it.
- A line after anything you send: "Sent. Claude will update the spec, then carry on." in green, or "Not sent:" and why in red.

The Interview window, right side:

- The spec's file, a **Draft** or **Finished** badge, and when it was last updated.
- The spec: its title, the line "Status: draft" (or "Status: finished"), a short summary, then (Standard) **Users**, **Screens**, **Data**, **Rules and edge cases**, **Look**, **Done when**, **Decided by Claude** and **Open questions**. A Quick spec has only **Done when** and **Checklist**; a Full one adds **Principles** and **Requirements**.
- Before Claude has made the file: "Claude writes the spec here as you answer. It appears once Claude has created the file."

![A finished interview: the spec is marked Finished, Send to planning waits, and an earlier answer shows it was changed](shot:v2-interview-finished.png)

## Explain my work (the Interview window turned around)

With **Explain it back** on (it is part of the Education group, see [Features and switches](help:features)), the Changes window has an **Explain my work** button. It starts a session whose Interview window asks YOU questions about your own changes, one at a time, and ends with a practice report instead of a spec. It is a different mode of this window; [Explain it back](help:explain-it-back) has the steps. In this mode:

- The heading says **Explain my work**, and the question card has no **Not sure, you decide** button (a quiz has nothing to decide for you); **Don't answer** skips a question.
- Claude marks no option as recommended, and your earlier answers have no **Change** button.
- When it is done the left side says **Your report is ready**, with no **Send to planning**, and the right side shows the report (**Draft** or **Finished**) in place of the spec.

## Tips and limits

- **What the session may do:** it runs in Accept edits mode (it writes files without asking you each time) and is told to change nothing but the spec and its step checklist, to read the project without running commands (apart from the start-of-session snapshot), and not to build anything. **Send to planning** lets it write PLAN.md as well.
- **Its name:** the session is called "Interview:" and the start of your idea, on its worksheet tab and on Home.
- **Answer anywhere:** the same question also shows in the Conversation window and the Terminal, and answering there works too; the Interview window follows. A message sent from the Conversation window while a question is open goes in as your answer when the question has a box for your own words; otherwise the question is closed first and your message is sent (see [Question cards](help:question-cards)). A green note says which happened. A changed answer or Send to planning from this window is never typed in as an answer: an open question is closed first ("Chat about this", or Esc), and its note says so after its own.
- **Rules you state stick:** when you give a rule or preference that goes beyond this idea ("never X"), Claude is told to write it into your rules (a CLAUDE.md) and memory as well, not only into the spec.
- **One file per interview:** a second interview whose idea starts with the same words gets a numbered file (-2, -3 and so on), so interviews never overwrite each other.
- **Its own layout:** moving windows around on an interview's worksheet doesn't change how the project's other sessions open.
- **Come back later:** the session stays until you end it. If it ended, continue it from Home: the Interview window shows the questions and answers again, also after /clear.
- **The snapshot** covers the system files only; projects live in ~, which a snapshot doesn't cover.

## Related

- [Home](help:home)
- [New project](help:new-project)
- [Question cards](help:question-cards)
- [Conversation window](help:conversation)
- [To-do & plan window](help:todo)
- [Dictation](help:dictation)
- [Right-sized specs](help:right-sized-specs)
- [Explain it back](help:explain-it-back)
