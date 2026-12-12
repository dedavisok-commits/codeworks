---
id: rewrite
title: Rewrite a message
kind: feature
covers:
  - web/src/win/parts/RewriteButton.tsx
  - web/src/win/parts/rewrite.ts
  - server/src/services/promptRewrite.ts
  - server/src/routes/promptRewrite.ts
keywords: rewrite, revert, rewrite my prompt, clearer prompt, reword, improve prompt, fix wording, sparkle, undo rewrite, my own words
screenshots: v2-conv-rewrite.png, v2-rewrite-working.png
stamp: 4b4487ab9de0
---
# Rewrite a message

**Rewrite** turns what you typed in a session's message box into a clearer message for Claude, and puts it back in the box. It is never sent: you read it, edit it if you like, and then press **Send** yourself, put your own words back with **Revert**, or press **Rewrite** again.

## How to open it

- In the Conversation window, the **Rewrite** button (sparkle icon) sits right above **Dictate**, beside the message box.
- In a short window (a tablet with its on-screen keyboard up) it is an icon-only button to the left of **Dictate** and **Send**.

## Walkthrough

1. Type (or dictate) your message in the box.
2. Press **Rewrite**. The button says "Rewriting…" while Claude works on it, usually a few seconds. The box stays yours meanwhile.

   ![Rewriting…: the message box stays yours while Claude rewrites it](shot:v2-rewrite-working.png)
3. The rewrite replaces your text in the box. Nothing has been sent.

   ![The message box after a rewrite: 1, Rewrite and 2, Revert, above Dictate and Send](shot:v2-conv-rewrite.png)
4. Now any of these:
   - edit the rewrite, then press **Send**;
   - press **Send** as it is;
   - press **Revert** to put back your own words;
   - press **Rewrite** again: it rewrites what is in the box now, your edits included.

## What each part does

- **Rewrite**: sends only the text in the box to Claude, with a short fixed instruction: make it clear and complete, keep your meaning, intent, names, file paths, commands and code exactly, add nothing new, and never answer it or carry it out. The answer replaces the text in the box. Greyed out while the box is empty.
- **Revert** (appears beside Rewrite after a rewrite): puts back your own words from before your first **Rewrite**, however many rewrites since. Edits you made to a rewrite are dropped too. It goes once you send, empty the box or press it.
- Notes in red at the end of the toolbar (or beside **Tools** in a short window) say what went wrong, and your text stays exactly as it was:
  - "No answer from Claude within a minute, so your text was left as it was. Press Rewrite to try again."
  - the session's Claude account is out of usage for now, or needs signing in again;
  - "Your text changed while it was being rewritten, so it was left as is. Press Rewrite again.": you typed, dictated or dropped a file before the rewrite came back, so it was thrown away rather than written over your changes.
  - "Other sessions are being rewritten right now. Press Rewrite again in a few seconds.": up to 3 rewrites run at once across all sessions.
  - "Claude found nothing to change: your text is already clear.": the rewrite came back the same as your text, so your words stay as they were (and still count as your own).

## Tips and limits

- What Claude sees: only the text in the box. Not the conversation, not the project's files, nothing else. It runs as Claude Sonnet on this session's own Claude account (a session on another box uses the Main account), with no tools at all, so it can only write text, and nothing of it is saved. Each press counts a little against that account's usage.
- Your own rules for Claude (your CLAUDE.md) may still be read by it. If a rewrite ever adds something you didn't write, press **Revert**.
- Claude can still get it wrong now and then, for example answer the message instead of rewriting it. That is why a rewrite is never sent on its own: you always see it first.
- **Revert** brings back your own words even after you picked something from **History** or **Commands**, which replace the box: what is in the box then goes.
- If you press **Send** while it is rewriting, your text goes as it is and the rewrite is dropped quietly.
- A rewrite counts as text CodeWorks put in the box (like **Fix with Claude**), so sending it is never your own go-ahead on a console job ([Say approved in the chat](help:console-word)). **Revert** gives your own words back their standing.
- Your words and the rewrite are kept like the rest of the draft: a reload or a CodeWorks restart keeps both, and **Revert** still works. A rewrite still under way when CodeWorks restarts, or when you reload the page or close the window, is stopped and dropped; press **Rewrite** again.
- Pressing **Rewrite** or **Revert** leaves the cursor in the box, so a tablet's on-screen keyboard stays up.
- One rewrite at a time per session. The box takes up to 20,000 characters (about 5,000 words) for a rewrite.
- While an exam is on ([Exam mode](help:exam-mode)) **Rewrite** is hidden, since it is one more way to ask Claude something. **Revert** still works, as it only puts your own words back.

## Related

- [Conversation window](help:conversation)
- [Dictate and Read aloud](help:dictation)
- [Exam mode](help:exam-mode)
