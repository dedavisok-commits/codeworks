---
id: console-word
title: Say approved in the chat
kind: feature
covers:
  - server/src/lib/consoleWord.ts
  - server/src/services/ownerWord.ts
keywords: order, not ask twice, ask me twice, approved by your message, approves itself, no card, stop console job, say approved, approve in the chat, approve by message, my word, my word is rule, go ahead, do it, go, yes, approved, decline in the chat, no, console job, console card, approve button, typed approval
screenshots: v2-devconsole-step-card.png
stamp: 427e0c8783d1
---
# Say approved in the chat

When a session asks to do a job on a developer console website, a card with **Approve** and **Decline** shows at the bottom of its [Conversation window](help:conversation) ([Dev Console window](help:devconsole) explains the jobs). You don't have to click the card: your answer typed in that session's message box counts the same. (New on 2026-10-27.) And when the job comes from something you told the session to do, you aren't asked at all: it approves itself (new on 2026-11-22, see "When you already gave the order" below).

![The console job card waiting for your answer: the plan, then Approve and Decline (marked 3 in the Dev Console walkthrough). The message box is right under it](shot:v2-devconsole-step-card.png)

## Walkthrough

1. While the card waits, click in that session's message box (under the card) and type your answer.
2. Press **Send**, as you would any message.
3. What happens depends on what you said:
   - **A go-ahead approves the job**, exactly as **Approve** would: **approved**, **yes**, **ok**, **go**, **do it**, **go ahead**, **run it**, **go do the console job**, or a longer message with one of those in it. The job's page opens in CodeWorks' browser, the session gets its plan and starts, and the card turns to **Working**.
   - **A clear no declines it**, as **Decline** would: **no**, **nope**, **decline**, **don't**, **don't do it**, **cancel it**. The card goes and the session is told not to do it.
   - **The card stays waiting** for **wait**, **not yet**, **hold on** or **stop**, for a question ("should I approve it?"), for a message that says go and no at once ("no, go fix the bug instead"), and for anything with no go-ahead in it ("fix the header").
4. To name the job, give its number from the Dev Console's History: **approve k3**. A message naming another job leaves this one alone.

The job's **Every step** list in the Dev Console History says **Approved by your message in the chat** (or **Declined by …**) with the words you sent, so you can always see which jobs a message answered.

## When you already gave the order

If you type a message that tells the session to do something ("Start a console job and turn on the Maps API", "the sign-in page is broken, fix it", "can you set up the Maps key?", or a go-ahead such as **yes** or **go**) and, while it works on that, the session asks for a console job, the job **approves itself**: you said it once, so you aren't asked again. No card with **Approve** waits; the card shows the job working at once, with the line **Approved by your message: "…"** (your words) and a **Stop** button. The session's answer from the console helper tells it the job is approved and to carry on, so it doesn't stop and wait. The job's **Every step** list in the Dev Console History says it was **approved by your own message that asked for this work**, with your words.

- It covers the work your message started: the session's turn, and what its background helpers still do for it after the turn ends, for up to 2 hours.
- It ends when that turn ends with no helper still working, when the session ends, with the next message the session gets that isn't yours (an Up next job, a ready-made CodeWorks message, a timer's or the bridge mod's own prompt), and when you press **Decline** or **Stop** on one of its jobs: the next job then waits for **Approve** again.
- A job asked for with no typed message of yours behind it (a helper session's, a timer's, an Up next job's) still waits for **Approve**.
- A message that only asks (every sentence a question, like "why is the sign-in page broken?"), one that only says thanks or "got it", a plain statement ("the header is wrong"), one that says no, wait, stop or not yet, and one that tells it to leave something alone or not to touch it is no order: a job then still waits for the card.
- A prompt CodeWorks writes for you from a design board's buttons is no order either.
- The same rules as below decide what counts as yours: only a message you typed and sent with **Send** in that session's Conversation window, never text CodeWorks put in the box or wrote itself, and nothing typed straight into the Terminal window.
- **Stop** on the card ends the job at once: its page closes, the session is told to stop and to say in one line what was done, and its console tools refuse that job from then on.

## Tips and limits

- **Only your own message counts:** one you typed and sent that session with **Send** in its Conversation window while its card was showing there (for at least 3 seconds, so you had time to read it), and each message only once. CodeWorks checks that the words the session got are the words you sent it, and it decides only the job whose card you were looking at: if the session swapped in a different job just before you sent, the new one stays waiting.
- So nothing else can approve a job: not text CodeWorks put in the message box for you (a Pick, **Fix with Claude**, a question card's answers, dropped files: send your go-ahead in a message of its own), not a ready-made message (Handoff, Error cleanup), not the [Interview](help:interview) window's change and planning messages, not an Up next job, not a message to another session, not keys typed straight into the Terminal window, not a message that stayed unsent in Claude's input line, and never anything the session's Claude writes or types itself.
- Lines that only quote something are skipped when CodeWorks reads your message: a Pick's **|** lines, lines starting with **>**, and code.
- **While Claude is asking you a question** (a question card is up), a message you send answers or closes that question instead, so it doesn't count for the job. Send your go-ahead again once the question is gone, or click **Approve**.
- **If the job's page can't open** (the browser refuses the address, say), the card stays waiting and the session tells you why in its reply, the same as when the Approve button can't open it.
- It needs the session's bridge mod (every session CodeWorks starts has it) and a CodeWorks running this version: until then the card's buttons are the only way, and your message just goes to Claude as usual.
