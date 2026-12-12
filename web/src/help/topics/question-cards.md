---
id: question-cards
title: Question cards
kind: feature
covers:
  - web/src/win/parts/QuestionCard.tsx
  - web/src/win/parts/ConsoleCard.tsx
  - web/src/win/parts/consoleJobs.ts
  - web/src/win/parts/options.ts
  - web/src/win/parts/messageBox.ts
  - server/src/routes/v2.ts
  - server/src/services/submit.ts
  - server/src/services/pickerReply.ts
  - server/src/lib/prompt.ts
  - web/src/win/parts/Approval.tsx
  - server/src/services/openAsk.ts
  - server/src/services/cardLog.ts
keywords: question, questions, multiple choice, choices, options, pick, answer, AskUserQuestion, type something else, own answer, don't answer, decline, sketches, previews, notes, cancel the question, scrolled, part-answered, stuck, needs you, reload, came back, forgot, short terminal, tablet, keyboard, touch keys, step, review, submit answers, still needs an answer, failed, log
screenshots: v2-question-tablet-keyboard.png, v2-question-long-conversation.png, v2-question-message-instead.png, v2-question-step-read.png, v2-question-step-pick.png, v2-question-step-decline.png, v2-question-step-sketch.png
stamp: 0c6d497eb820
---
# Question cards

When Claude asks you a multiple-choice question, CodeWorks shows it as a card of clickable buttons at the bottom of the Conversation window, so you answer with a click (or your own words) instead of working the terminal's picker with the keyboard.

## How to open it

It opens by itself. When Claude uses its question tool (called AskUserQuestion in Claude Code), the card appears at the bottom of the session's Conversation window and is scrolled into view. At the same time:

- the session's worksheet tab at the bottom flashes (yellow on a tab you are not on, neon green on the one you are on);
- the title bar shows a flashing button with the session's name and "needs you" (for example "myapp-1 needs you", or "2 sessions need you" when there are more); click it to jump to that session (the first of them, when there are several);
- with **Browser notifications** turned on in [Settings](help:settings) (and the browser's notification permission granted there), your computer also shows a notification with the session's name and "needs you".

You need a Conversation window on the session's worksheet (on the main screen, or on Screen 2 or 3) to see the card; in an interview, the Interview window shows it too. Without one, answer in the Terminal window.

### It comes back

A card never forgets its question. If you reload the page, close the window and open it again, or leave a question waiting for a long time, the card comes back while the question is still open. CodeWorks finds the question again from three places, in this order: the events it stored for the session, Claude's own log of the session, and last of all what the terminal shows on its screen. The first two have the whole question with its descriptions and sketches. From the screen it can read only the option names, and one question at a time. It checks the screen every few seconds, so it also finds a question that CodeWorks was never told about.

## Walkthrough

1. Read the card. Its title says "Claude is asking you" for one question, or "Claude has 3 questions for you". Each question can have a short coloured label (Claude's heading for it, like "Colour"), the question in bold, and "(pick any)" when you may pick more than one option.

   ![1: the title (how many questions), a question's coloured label, the question, and "(pick any)" on a question where you may pick several](shot:v2-question-step-read.png)
2. Pick your answer:
   - One question where you pick one option: a single click on the option sends it, like answering a permission prompt.
   - Several questions, or a question where you may pick several: click your options (round marks pick one, square marks tick on and off), then click **Send answers** (or **Send answer**). If a question still has no answer, it says which, like "Question 2 still needs an answer.", and sends nothing.
3. None of the options fit? Type your own answer in the **Type something else…** box under that question, then press Enter or click **Send answer** / **Send answers**. On a pick-one question, typing replaces the option you had clicked.

   ![2: the rings are on a round mark, which picks one option (Red), and a square mark, which ticks (Stripes); Send answers goes once every question has an answer; 3: Type something else… for your own words](shot:v2-question-step-pick.png)
4. The card says "Answered. Waiting for Claude to carry on…" and steps aside once the picker in the terminal has closed. Claude carries on with your answers. If the same question is still open after about 15 seconds, the card lets go of "Answered", puts its buttons back and says "CodeWorks sent your answer, but Claude's question is still open. Look at it again and answer once more, or cancel it."
   - Pushing **Send answers** (or pressing Return in a box) before every question has an answer sends nothing. The card says which one is missing, for example "Question 2 still needs an answer." (with one question: "Pick an answer first, or type one.").
5. Rather not answer? Click **Don't answer**: Claude is told you declined, the same as pressing Esc in the terminal. Or just type in the message box below and click **Send**. Your message is never left unsent:
   - one question with a box for your own words ("Type something." in the terminal): your message goes in that box as your answer, and Claude reads it as your answer to the question;
   - several questions at once, a question with sketches, a list scrolled out of sight, or a box that already has words in it: CodeWorks picks **Chat about this** (Claude is told you'd rather talk it over) and then sends your message as a normal message. When it can't reach **Chat about this** (in a scrolled list the rows below can be out of sight), it closes that question with Esc instead (Claude is told you declined) and then sends your message;
   - the "Review your answers" screen: CodeWorks closes it with Esc (Claude is told you declined) and then sends your message;
   - a question CodeWorks can't read at all: it presses Esc once to close it (Claude is told you declined), makes sure Claude's input line is back, then sends your message. If the question doesn't close, nothing is typed and your message stays in the box.

   If Claude asks a new question in the moment between, CodeWorks never presses Esc on that one: nothing is typed, your message stays in the box, and the red note says to answer the new question first.

   A green note under the box says which of these happened, for example "Claude's question was open, so your message went in as your answer to it (typed into its "Type something" box)." A slash command (/…), a message to an agent, ready-made messages (Handoff, Error cleanup) and the Interview window's own messages (a changed answer, Send to planning) are never typed in as an answer: the question is closed first and they go as they are. While a question is open, the amber note above the box reminds you: "Claude is asking you something. Sending a message answers it with your words when it has a box for them; otherwise it closes the question and sends your message. You're told which."

   ![5: Don't answer, and the amber note over the message box (this picture shows its earlier wording, "Sending a message cancels that question and sends yours instead.")](shot:v2-question-step-decline.png)

![The Conversation window with a question card at the bottom: Red, Blue and Don't answer](shot:v2-question-long-conversation.png)

![Sending a message instead of answering, as it worked before 2026-10-27: the question was cancelled with Esc and Claude answered the message. Now a lone question with a box for your words takes the message as its answer, and others are closed with Chat about this first](shot:v2-question-message-instead.png)

## What each part does

- Title: "Claude is asking you" or "Claude has N questions for you", with an amber question mark and an amber stripe down the left edge.
- Coloured label: Claude's short heading for the question.
- "(pick any)": you may pick several options.
- Option buttons: the option's name in bold, with Claude's description of it underneath. A picked option is filled blue.
- **Type something else…**: your own words for that question. It is one line (line breaks don't go in), and anything past 2,000 characters is cut off.
- **Send answer** / **Send answers**: sends what you picked and typed. With one pick-one question it only appears after you type something, because a click on an option already sends.
- **Notes (optional)…**: on a question with sketches only, in place of the box for your own words: your words about the option you picked. See Sketches below.
- **Don't answer**: "Press Esc in the picker: Claude is told you declined".
- **Cancel the question**: the same Esc, shown when the card is stuck (see below).
- "Checking the terminal…": the card makes sure the terminal really shows this question before it lets you click.
- "The terminal is part-way through this, so this card shows the step it is on now.": someone started answering the question in the terminal, or an earlier try stopped half way. The card does not give up on it. It shows the question the terminal is on now, and you answer that one here, one step at a time. **Cancel the question** is next to it too: that presses Esc in the picker (Claude is told you declined) and works however far the picker got, even with words typed into it.
- "The terminal is too short to show all of this. Answer here anyway: CodeWorks makes the terminal bigger for a moment, then puts it back.": when the terminal is very short, Claude Code scrolls its list of options and hides some. The buttons stay live. When you answer, CodeWorks makes the terminal bigger, answers, and gives the size back. Only if even the bigger size can't show every option does the card say so ("CodeWorks made the terminal bigger and still can't read every option. Cancel the question here, or type your answer in the message box and press Send.").
- **Check your answers** and **Submit answers**: with several questions, Claude Code ends with its own "Review your answers" screen. If you answered the last step in the Terminal window, the card shows that review (each question with its answer, and "Some questions have no answer yet." when one has none) and a **Submit answers** button. One push on it sends them.
- "Answered. Waiting for Claude to carry on…": your answers went in.
- Red text: what went wrong and where your answers were kept. When it stopped part way it names the question ("Question 2 of 3 (...)"), what it could not do, and what the terminal showed instead; a **Cancel the question** button appears with it. **Cancel the question** also works when the picker is so cut off that CodeWorks can't read it at all.
- The **Send answers** bar at the bottom of a card stays stuck to the bottom of the list while you scroll a tall card, so the button is always in reach.

![A question card on the tablet with the keyboard up: 1, the question stays in view; 2, Send stays on screen.](shot:v2-question-tablet-keyboard.png)

### Claude Code's diff panel

In a wide Terminal window (144 columns or more) Claude Code can show a diff panel to the right of the conversation: "8 files changed" at its top with an ✕, the files Claude changed, and their changes ("New file not yet staged."). It opens by itself once Claude has changed files, or with /diff, and it shares the terminal's rows with the conversation. CodeWorks reads the screen without it, so question cards, permission buttons and Send work the same while it is open. (Before 2026-10-27 a question asked beside the panel showed as "Claude is asking something that isn't a simple choice", and Send said it couldn't find Claude's input line.)

### Sketches

Claude can attach a sketch to each option of a question: a small drawing made of text, for example of a page layout. Claude Code draws those sketches in the Terminal window, beside the list of options. The card shows only the options' names and descriptions. So, for a question with sketches:

- look at the sketches in the Terminal window, then click your choice on the card. With one such question alone, a click only chooses; press **Send answer** to send it (so you can add notes first);
- instead of **Type something else…** the card has a **Notes (optional)…** box under the question. Claude Code takes your own words on such a question only as notes on the option you pick (its "n to add notes"), never as an answer of their own. Type your notes there and they are sent with your pick, and Claude reads them with your answer. Words typed without picking an option are not sent.

![The card of a question with sketches: pick an option (1), add optional notes (2), then Send answer (3)](shot:v2-question-step-sketch.png)

Behind the scenes, on such a question a number key in Claude Code only moves the highlight and Enter chooses, so CodeWorks moves the highlight, checks it is on your option (and not on "Chat about this", just below the list), and only then presses Enter. Claude Code's "Review your answers" screen does not show notes; they still reach Claude.

## Tips and limits

- Your answers go in through the terminal's own picker, one step at a time (option numbers and arrow keys, and your own words pasted into its typing row), and CodeWorks re-reads the screen before every key. If the question on screen has changed or gone, nothing more is pressed and the card says so.
- A short terminal never refuses an answer. While it answers, CodeWorks makes sure the session's terminal is at least 100 columns wide and 40 rows tall (it only ever grows it), because in a narrower terminal Claude Code wraps its hint line onto two lines and in a shorter one it scrolls the list of options, which hides what has to be read. If the list is still too tall, it tries a bigger size still. Afterwards the terminal goes back to the size the Terminal window in charge wants, or to the size it had.
- The on-screen keyboard opening while a question is open does not shrink the session. A short session would scroll Claude's list of options out of reach just when you are answering it. The Terminal window goes on asking for the size the session had, draws it scaled to fit meanwhile, and asks for what fits once the keyboard is down or the question is gone.
- With several questions (or one where you may pick several), Claude Code ends with a "Review your answers" screen. CodeWorks checks it shows exactly what you picked before it presses Submit answers. When you may pick several, newer Claude Code puts a choice that has a comma in it in quotes on that screen (for example `Fries, "Salad, with dressing"`); that still counts as what you picked. If it doesn't match, nothing is submitted: "Claude's review doesn't match what you picked, so it was NOT submitted. This card now shows the review: submit it or cancel it here."
- If your answers couldn't be put into the picker, they are not lost: CodeWorks puts them in the message box as "My answers to your questions:" with one line per question (not sent), or, when the session has no Conversation window, in Claude's input line in the terminal. Cancel the question here (or finish it in the Terminal window, or press Esc there), then send them. Notes you typed on a question with sketches are kept the same way. With a single question answered only by clicking options (no words typed), nothing is kept that way; just click again.
- You can always answer in the Terminal window with the keyboard instead. The card steps aside once the picker is gone. On a touch screen the Terminal window has a strip of keys for this, so you do not need the on-screen keyboard (see [Terminal window](help:terminal)).
- The **Allow** button in the Sessions ribbon doesn't answer a question card; it is only for permission prompts (on a question it just says "Open the Conversation window to see what Claude is asking, then answer there."). **Deny** declines a question, the same as **Don't answer**.
- Jobs lined up in the [Up next window](help:upnext) never answer a question: while one is on screen the next job waits, and answering a card counts as typing in the session, so the next job also waits a minute after you answer.
- While you have picked or typed something on the card but not sent it, moving the window to another screen asks first ("This window has unsaved changes. Moving it to another screen loses them. Move it anyway?"), because the card would come back empty.


- **The console job card** sits in the same place: when a session asks to set something up on a developer console website, the card lists the site, the job's title and its numbered steps with **Approve** and **Decline**. It is not a question: approve once and the session does the whole job; decline and it is told no. A job the session asks for while working on something you typed it to do approves itself, with no Approve to click: the card says "Approved by your message" ([Say approved in the chat](help:console-word)). While it works the card says "Working · Step 3 of 4" with the newest change and a **Stop** button; when the job ends the card goes, and what it set up is in the Dev Console window. See [Dev Console window](help:devconsole).
- The Interview window uses the same cards, larger, with a **Not sure, you decide** button. See [Interview window](help:interview).
- **A question CodeWorks can't turn into buttons** (something that is not a simple choice) still gets a card. It says "Claude is asking something CodeWorks can't turn into buttons. This is what the terminal shows:", shows the last lines of the terminal's screen, and has a **Cancel the question** button. You can also type your answer in the message box and press **Send**. There is never a card with nothing to push.
- **A short window** (the tablet with its keyboard up, or a window in a small spot): the card uses less padding, so more of the question shows, and the Conversation window gives the room to the list. The meters and the catch-up card hide, the tools above the message box fold behind one **Tools** button, and the message box is one line. If a question is open and there is very little room, even that line steps aside behind a **Show the message box** button. Push it to bring the box back. It never steps aside from under your fingers while you are typing in it. While the on-screen keyboard is up, the page's top bar and the session tabs step aside too and come back when it closes. More in [Conversation window](help:conversation).
- **What is kept about cards.** CodeWorks writes down which state each card went into (for example "ready", "step", "sent", "stuck-sent" or "cancelled"), in a file called question-cards.log in its state folder. It records the state name and where the question was found (events, log or screen), never the question, your answer or anything else from the screen. It is there so that a report like "the card locked up" can say which dead end it was.
- After you answer, the question stays in the conversation with what you did: it shows in the [Conversation window](help:conversation) as "You answered: …" or "You didn't answer it". The **Keep as decision** button is on that row, never on the card itself ([Decision log](help:decision-log)).

## Related

- [Conversation window](help:conversation)
- [Permission prompts, Mode, Effort and Bypass](help:permissions)
- [Interview window](help:interview)
- [Dev Console window](help:devconsole)
- [Up next window](help:upnext)
- [Terminal window](help:terminal)
- [Sessions and worksheet tabs](help:sessions)
- [The top bar](help:top-bar)
