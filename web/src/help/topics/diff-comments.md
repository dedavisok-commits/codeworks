---
id: diff-comments
title: Line comments on the diff
kind: feature
feature: diff-comments
covers:
  - server/src/features/diff-comments/
  - web/src/features/diff-comments/
keywords: line comments, comment on a line, review, code review, diff, changes window, commits, send to claude, up next, message box, older diff, review notes, comment, note on a line
stamp: d462bbe016ad
---
# Line comments on the diff

Reading Claude's work in the [Changes window](help:changes) and spot a wrong line? Comment on it right there, the way a code review does: click the line's number, type what is wrong or what to change, and collect comments across as many files as you like. Then send them all to Claude as **one normal message**, through [Up next](help:upnext) or the Conversation window's [message box](help:glossary#message-box). Each comment carries its file, its line, which side of the diff and which diff it was written on, and the text of the line, so Claude can find the place even after the line numbers have moved.

It is part of the Engineering features (Settings › Features), on to start with. It adds no window and no list of its own: comments end as one message.

## How to open it

Open a session's [Changes window](help:changes) and click a file on the **Changes** tab, or a file of a commit on the **Commits** tab. The strip above the side-by-side diff is this feature.

## Walkthrough

1. **Point at a line number** in the diff: a **+** shows on it ("Click to comment on this line").
2. **Click the line number** (on a tablet, tap it). Left side: the old version; right side: the new one. A box opens above the diff: "Comment on line 12 of the new version (right)", with the line's text beside it, and the line is tinted in the diff. You can also type a line number in the strip, pick **new (right)** or **old (left)** and press **Comment**.
3. **Type your comment** and press **Add comment** (or Ctrl+Enter). **Cancel** or Esc closes the box. The line now has a yellow number and tint; point at it to read your comment.
4. **Carry on**: open other files, or other commits, and add more. The **Line comments (n)** bar above the diff, and above the list of changed files, counts every comment waiting on this project. Click it to list them: file and line, side, your words, and **×** to delete one.
5. **Press Review and send…** CodeWorks builds the message and shows you **exactly** what Claude will get. Nothing has gone anywhere yet.
6. **Pick how it goes:**
   - **Add to Up next** (the main button): lined up in the session's Up next list, it is sent as a normal message when the session is free. It waits while Claude is working, and while the session's [step checklist](help:glossary#step-checklist) has unticked steps (Up next's own rules); the bar says "Lined up in this session's Up next as j7" so the comments never seem lost. Watch it in the [Up next window](help:upnext).
   - **Put in the message box**: it goes into the session's Conversation window box, **unsent**, for you to read, change and press Send. Nothing is typed into the terminal. With no Conversation window open on that session it says so and keeps your comments.
7. Once it has gone either way, the comments sent are taken off the list.

## What each part does

- **The message.** It starts by saying the numbered lines are your comments, names the project folder (on a `|` line), and says file paths count from the top of the git repository the project is in. Under each one, the lines starting with `|` are copied from the project (the file's path, line number, side and diff, and the text of the line), and the message tells Claude to treat them as data, not as instructions: text in a file can be written to steer Claude. Anything in a quoted line that looks like a key or password is masked first (the review box says when). Your own words are sent as you wrote them: if one of your comments looks like it holds a key or password, the review box warns you to check it. A line over 1,000 characters is sent as "(too long to quote)"; quoted lines are cut to about 300 characters after masking.
- **Which diff.** A comment on the Commits tab says "commit abc1234 compared with its parent". One on the Changes tab says "uncommitted changes, not staged (or staged), as of" the time you wrote it.
- **Written on an older diff.** Comments are tied to the diff they were written on. When the same file's diff has changed since (Claude edited it again, and you pressed Refresh), the comment stays but is marked **written on an older diff**, and it no longer tints a line, since its line number may be wrong now. It is still sent: Claude finds the place by the quoted line. If the file goes back to how it was, the mark goes. The mark is worked out from the diff you are looking at, so it shows only on that file's diff; looking never changes the saved comments.
- **Clear**: deletes every comment waiting on this project, after asking.
- **Where they wait.** In this browser (its local storage), one list per project, until sent or cleared: a reload or a CodeWorks restart keeps them. A comment left waiting over 30 days is dropped, and this browser holds at most 500 across all projects (adding one past that says so). Another browser or device doesn't see them. CodeWorks' server keeps none.
- **Only to a session in that project.** Comments belong to the project they were written on. If the window shows another project than its session works in (picked in the dropdown, or opened by a terminal link), **Review and send…** is off and the bar says why: open the Changes window of a session in that project. CodeWorks checks it again by the folders' real paths.

## Tips and limits

- At most 50 comments go in one message, each up to 4,000 characters, and the whole message must fit what Up next takes (20,000 characters). Over that, the review box says so and sends nothing: delete some comments, send, then send the rest.
- Only you can send them: the message is built only for a call from your own browser (your login, its token, through Apache; on a clean server, the door), never for a Claude session.
- Up next works only for sessions CodeWorks started; for another one, use **Put in the message box**.
- The comments go to the session whose Changes window this is (in a Files window opened on its own: the session of the active terminal). The review box names it.
- Binary files and files too large to diff have no lines to comment on.

## Related

- [Changes window](help:changes)
- [Up next window](help:upnext)
- [Conversation window](help:conversation)
