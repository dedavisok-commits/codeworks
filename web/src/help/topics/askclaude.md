---
id: askclaude
title: Ask AI window
kind: window
covers:
  - web/src/win/parts/AskClaude.tsx
  - web/src/win/parts/askClaude.ts
  - web/src/win/parts/AskClaudeNote.tsx
  - web/src/win/parts/TrackInAskClaude.tsx
  - web/src/win/parts/sentWaiting.ts
  - server/src/services/askClaude.ts
  - server/src/routes/askClaude.ts
  - server/src/lib/askClaudeText.ts
  - mods/codeworks-bridge/hooks/askClaude.ts
  - web/src/win/views/askclaude.tsx
keywords: ask ai, ask claude, ask, question, questions, track in ask ai, track in ask claude, answer, answers, accepted, dig deeper, edit and resubmit, reword, helper, forgotten question, question list, seen, not seen yet, needs you
screenshots: v2-ask-claude.png, v2-askclaude-step-box.png, v2-askclaude-step-open.png, v2-askclaude-step-helper.png, v2-askclaude-step-answer.png, v2-askclaude-step-note.png, v2-askclaude-step-edit.png, v2-askclaude-step-accepted.png
stamp: b696fadb9476
---
# Ask AI window

Your own list of questions for one session's Claude. A question you put here can't be forgotten: CodeWorks hands it to Claude right after Claude's next step, even in the middle of a big job, keeps reminding Claude until it is answered, and won't let Claude finish a turn while it is open. The answer appears under your question.

## How to open it

- On the **Sessions** tab, click **Add window** in the ribbon and pick **Ask AI**. It floats in front; drag it by its purple header to dock it.
- Or switch any window to it: click the window's name in its header and pick **Ask AI**.
- Each session has its own list. The Ask AI window on a session's worksheet shows that session's questions.

## Walkthrough

1. Type your question in the box ("Ask Claude a question… (Enter asks · Shift+Enter new line)") and press Enter or click **Ask**. (A question you already sent in the Conversation window can go on the list too: click **Track in Ask AI** under it. The button shows under a message of yours with a question mark in it that was sent from this browser, in a session CodeWorks started on this server; once the question is on the list it says "In Ask AI as q4" instead. See [Conversation window](help:conversation).)

   ![1: the box with a question typed in it (the Ask button is boxed beside it, with no number)](shot:v2-askclaude-step-box.png)

2. It appears at the top of the list as **q1** (then q2, q3 …) with the badge **Open**, "Asked 10:42 AM", and a line saying where it stands: first "Waiting for Claude's next step", then "Handed to Claude at 10:42 AM".

   ![2: the question on the list as q1, with the badge Open and when it was asked; under it, the line that says where it stands](shot:v2-askclaude-step-open.png)

3. Claude answers between its steps. A quick question is answered at once. One that needs digging goes to a background helper (a [subagent](help:glossary#subagent)) while the main work carries on; the badge then says **Being looked into by a helper**, with a spinner and "since …".

   ![3: when Claude hands the question to a background helper, the badge says Being looked into by a helper, with a spinner and "since …"](shot:v2-askclaude-step-helper.png)

4. The answer appears under the question with "Answered 10:45 AM" (plus "· found by a helper" when a helper found it) and a **Copy** button, and the badge turns to **Answered**. The Conversation window also gets a one-line note at that moment: "Ask AI · Claude answered q1: "…". The answer is in the Ask AI window." (or "Ask AI · A helper found the answer to q1: "…". The answer is in the Ask AI window." when a helper found it; the quoted part is your question, cut to 80 characters).

   ![4: the answer under the question, with when it came in ("found by a helper" when one found it) and its Copy button; 5: the three buttons, Accepted, Dig deeper and Edit & resubmit](shot:v2-askclaude-step-answer.png)

   ![4: the one-line note that appears in the Conversation window when the answer comes in: "Claude answered q1: …", or, as here, "A helper found the answer to q1: …" when a helper found it](shot:v2-askclaude-step-note.png)

5. Then pick one:
   - **Accepted**: you're satisfied. The question closes and moves down into "Show accepted (n)".
   - **Dig deeper**: the answer didn't explain enough. It goes back to Claude, which is asked for the why, an example, and where it lives in the code or on the system. The line under the question says "You asked for more detail at …".
   - **Edit & resubmit**: Claude misunderstood you. A box opens with your question in it: reword it and click **Resubmit** (or press Enter). Claude answers the new wording, and the old answer moves under "Earlier answers (n)".

   ![5: Edit & resubmit opens a box with your question in it: reword it, then Resubmit (or Cancel)](shot:v2-askclaude-step-edit.png)

   ![5: after Accepted, the question moves down to Show accepted (1); click it to see it again](shot:v2-askclaude-step-accepted.png)

![The Ask AI window: q1 answered, with Accepted, Dig deeper and Edit & resubmit](shot:v2-ask-claude.png)

## What each part does

### The top

- The question box and **Ask**: adds your question. Enter asks; Shift+Enter starts a new line.
- The hint under it: "Questions only: Claude answers between its steps, even mid-task, and won't finish a turn with one open. For a job, use the Conversation window."
- Notices that can appear above the box:
  - "Ask AI works in sessions CodeWorks started. This one was started outside CodeWorks: use Home › Bring into CodeWorks to ask it questions here."
  - "This session isn't running. Questions wait here and go to Claude when it runs again."


  - "Claude hasn't checked in with CodeWorks in the last minute, so new questions may wait until it does."

### Each question

- Its id (**q1**) and a badge: **Open**, **Being looked into by a helper**, **Answered** or **Accepted**. The coloured stripe on its left edge matches: amber, indigo, green, grey.
- "Asked …": when you asked it (hover for the full date and time). Times from earlier days show the date, like "Oct 11, 3:05 PM".
- The status line, while it is open: "Waiting for Claude's next step", "Handed to Claude at …" or "Being looked into by a helper since …", followed by "You asked for more detail at …" or "You reworded it at …" after a Dig deeper or an Edit & resubmit.
- The answer: Claude's text (code blocks get their own Copy buttons), "Answered …", "· found by a helper" when a helper found it, and **Copy** for the whole answer.
- **Accepted**, **Dig deeper** ("It didn't explain enough: Claude gives a fuller explanation") and **Edit & resubmit** ("Claude didn't get what you meant: reword the question and it is answered again"): only on an answered question.
- While rewording: the box, **Resubmit** (greyed out until you change the wording), **Cancel**, and "Enter resubmits · Shift+Enter new line · Esc cancels".
- "Earlier answers (n)": click to unfold the answers from earlier rounds, each headed with its number and time, like "Answer 1 · 3:05 PM", with "To your earlier wording: "…"" when you had worded the question differently then.
- "Accepted …": when you accepted it.
- Red text under a question: why an action didn't work.

### The bottom

- "Show accepted (n)" / "Hide accepted (n)": the accepted questions, newest first.
- "No questions yet." on an empty list.

## Tips and limits


- Questions only. A job you want done goes in the Conversation window as a normal message, or in the [Up next window](help:upnext) to go once the session is free. Claude is told these are questions, not new jobs, and not to drop or restart what it is doing.
- How Claude gets your question:
  - CodeWorks' [bridge mod](help:glossary#bridge-mod) (a small add-on CodeWorks puts in every Claude session it starts) asks CodeWorks for new questions after each of Claude's steps and hands a new one over with that step's result, so Claude reads it right away, even mid-task.
  - An open question Claude hasn't seen for 2 minutes is brought up again at its next step, and every message you send carries new questions in full and a one-line reminder of the others.
  - Claude can't end its turn while a question is open: it is sent back to answer it, at most 3 times a turn.
  - When Claude is idle, the mod checks every 15 seconds, and a new question starts a turn by itself. Nothing is typed into the terminal, so it never gets in the way of your own typing. The Conversation window shows "Ask AI handed your question to Claude." at that point (or "Ask AI reminded Claude of your question."). A question still open 5 minutes after Claude last saw it gets one more such turn while the session is idle.
  - If a question was handed to a helper, but a minute later no helper is running any more, Claude can't end its turn until it records what the helper found or answers it itself.
- Claude records answers with two tools CodeWorks gives every session it starts. They work in every mode, Plan only included, and never ask you for permission.
- The same moments carry what you press in the [Waiting On You window](help:waitingonyou) (Done, Explain more, Ask, Handle it for me, Refuse, Check the list): CodeWorks hands those to the session they are for right after your questions, by the same rules (after Claude's next step, reminded every 2 minutes, a turn sent back while an Explain more, Ask, Handle it for me, Refuse or Check the list still waits on it; a Done is only passed on, and never sends a turn back on its own). The limit of 3 send-backs a turn counts both together.
- The [Dev Console window](help:devconsole)'s jobs ride the same delivery: when you approve or decline a console job, CodeWorks tells that session once, after Claude's next step or, when it is idle, with a turn of its own. It is said only once and never sends a turn back.
- Up to 4,000 characters per question ("That question is too long (over 4,000 characters)."), and up to 20 questions waiting at once ("20 questions are already waiting for Claude. Wait for some answers first."); Dig deeper and Edit & resubmit count as waiting too. Past 200 questions in a session, the oldest accepted ones are cleared; open and answered ones never are. If the list grows too big (over 2 MB): "This session's Ask AI list is full. Accept the answers you're done with, so CodeWorks can clear the oldest ones, then try again."
- An answer longer than 20,000 characters is cut there.
- **After a handoff**: when you start a new session from a session's handoff ([Handoff](help:handoff)), the questions still waiting in the old session's list (**Open**, or being looked into by a helper) move to the new session's list. Each keeps its words, when you asked it and any earlier answers, gets the next number there (q1, q2 …) and starts as **Open**, waiting for the new Claude's next step. Answered and accepted ones stay with the old session. At most 20 can wait at once, so any that don't fit stay behind, and New session says how many. With the Handoff button's default, **Continue here, fresh**, nothing moves: the work carries on in the same session, so its list stays as it is.
- The list is kept beside the session's [step checklist](help:glossary#step-checklist), in `.codeworks/ask-<first 8 characters of the session id>.json` (a folder session keeps it in its own CodeWorks folder). It stays with the session through /clear, resuming the session and the restart with Bypass. Only your own account on the box can open it: each time CodeWorks saves the list, it makes the project's `.codeworks` folder private if it isn't yet.


- Only CodeWorks writes the list. Claude's two tools can only add an answer or say a helper is on it; they can't change or delete your questions, or answer one you already accepted.
- The window updates as soon as something happens to a question, and checks again every 20 seconds.
- Until you have seen an answer here, Home's **Needs you** lists it as an "Ask AI answer" ([Everything waiting on you](help:waiting)). An answer counts as seen once this window has shown it while it was really in front of you: CodeWorks showing on your screen, the Sessions page open on this session's worksheet, and this window showing (a minimized CodeWorks or one in a browser tab you aren't on, the Sessions page while you are on Home or another page, or another worksheet in front doesn't count; on an extra screen only the worksheet and the window matter); a newer answer to the same question (after Dig deeper or Edit & resubmit) is listed again until you see it. Seeing an answer never accepts it: it stays **Answered** until you click **Accepted**. Answers from before CodeWorks kept this mark (2:06 AM on October 16, 2026) count as seen.
- The Activity window shows every step of a question (asked, handed over, helper, answered, accepted, dig deeper, reworded), and the Timeline & notes window marks the questions asked and answered.

## Related

- [Conversation window](help:conversation)
- [To-do & plan window](help:todo)
- [Up next window](help:upnext)
- [Activity window](help:activity)
- [Timeline & notes window](help:timeline)
- [The Home page](help:home)
