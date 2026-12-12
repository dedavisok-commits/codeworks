---
id: triage-run
title: Triage Run
kind: feature
feature: triage-run
covers:
  - server/src/features/triage-run/
  - web/src/features/triage-run/
keywords: triage, triage run, walk through, everything waiting, needs you, answer in place, permission, approve, longest wait, one key, T key, skip, queue of questions, waiting sessions
stamp: 9c1eae375489
---
# Triage Run

You come back to six sessions and four are stopped on a question. Triage Run walks through everything that is waiting on you, the one that has waited longest first, one card at a time, with the real answer buttons on the card. You answer in place, and the walk moves on. It is a switch in [Settings](help:settings) › Features, in the **Sessions and cost** group, on to start with.

## How to open it

- Press **T** in the main window while you are not typing in a box, a terminal, a design board or a dialog. (**G** then **T** is still the Terminal shortcut; a **T** right after a **G** does not start a walk.)
- Or click the **alert button** in the top bar, next to the search button. A number on it says how many sessions are stopped on you right now (the same ones the walk starts with: running, not hidden, not cleared from Needs you).
- Close it any time with **Esc**, the ✕ or **Close**.

## Walkthrough

1. Press **T**. The box reads what is waiting and shows "1 of 5", the card that has waited longest.
2. Read the card. A **Question** card has a blue frame. A **Permission** card has a heavy red frame and a "Permission" label. Anything CodeWorks cannot clearly tell is a question is drawn as a permission. Every card's answer buttons are locked for a moment when it appears (so a quick click aimed at the card before cannot land on an answer), and a permission's stay locked for three seconds so what it allows gets read. They lock again if the prompt on the card changes, and then for the full three seconds whatever kind of card it is.
3. Click a named button to answer, exactly as on Home's Needs you card. "Answered" shows for a moment and the walk moves to the next one. If the session ended or asked something new without you answering here, it says "Moved on" instead.
4. **Skip** (or the right arrow) moves on without answering; the stop keeps waiting. **Back** (or the left arrow) returns to a skipped one. **Open this session** takes you to that session's own worksheet and closes the walk.
5. The end says "Nothing is waiting on you." when everything was answered or cleared and nothing new came in. If stops were skipped it says how many still wait and offers **Go through them again**. If sessions stopped on you after the walk began it says how many and offers **Start again**; with every stop of the walk done, its headline is then "Everything in this walk was answered or cleared." Only new session stops are counted there: a Waiting On You task, Ask AI answer, error, checklist step or Console job that arrived during the walk is not counted at the end, but **Start again**, **Go through them again** or a new walk brings it in.

## What each part does

- **The order.** Longest wait first. Sessions stopped on you and the other waiting items (an Ask AI answer you have not seen, a checklist step or plan item that waits on you, an error that came back, an open Waiting On You task, a Console job waiting for approval) are in one list, by when each began to wait.
- **Frozen.** The list is fixed when the walk starts, so a card never changes under your cursor. Something that begins waiting later is not slipped in; the end counts the sessions that stopped on you meanwhile (not the other items).
- **Question cards** are the Needs you card's own answer buttons, which show the request. **Permission cards** are the same buttons and request behind the extra frame and the longer pause; nothing is drawn twice.
- **Other items.** A card says what it is, where and how long it has waited, with **Open** (the window it belongs to) and **Clear** (take it off the list; it comes back only if it happens again, and it stays off through "Go through them again"). A Console job is drawn as a permission: its **Approve** and **Decline** stay in its own card in the session's Conversation window, which **Open** takes you to.
- **What is left out.** The same as Home: hidden sessions (until Show them is on), CodeWorks' own test sessions, sessions you cleared from Needs you, and a box that cannot be reached.

## Tips and limits

- The **T** key is one of the one-key shortcuts that Settings › Accessibility can turn off on a device ([Accessibility](help:accessibility)).

- **No key answers.** Enter, a number or a letter never answers a card. Only a click or tap on a named button does, and Esc, the arrows and **T** are the only keys the walk uses. There is no "allow all", and Triage Run adds no auto-approval.
- **A prompt that changes** is handled by the answer buttons themselves: they re-read the prompt before answering and say "The question changed" if it moved. When a session asks something new, its card is done: it shows "Answered" if you pressed an answer on it, and "Moved on" if the session moved on without one. The new question is not added to this walk (the list is frozen); the end counts it, and **Start again** or **Go through them again** brings it in as a stop of its own.
- **The same session can show on Home as well.** The walk's card and Home's Needs you card both answer through the same route, and an answer to a prompt that already changed is refused.
- Assumptions written down for this first version: the key is **T**; the pauses are 0.6 seconds for any card and 3 seconds for a permission (not settings); Home's Needs you card keeps its own order; question cards use the Needs you card's answer buttons rather than the Conversation window's question card, so a typed answer is done through **Open**; the walk is for the main window only, not Screen 2 or Screen 3.

## Related

- [The Home page](help:home): the Needs you card.
- [Keyboard shortcuts](help:shortcuts): the cheat sheet lists **T** while this is on.
- [Settings](help:settings): the switch.
