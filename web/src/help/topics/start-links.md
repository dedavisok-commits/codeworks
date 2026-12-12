---
id: start-links
title: Start links
kind: feature
feature: start-links
covers:
  - server/src/features/start-links/
  - web/src/features/start-links/
keywords: start link, link, bookmark, syllabus, readme, assignment, lab, open new session, filled in, banner, copy as start link, hash, address, never started by itself, deep link
stamp: 48729e601043
---
# Start links

A **start link** is a web address that opens CodeWorks on the [New session](help:new-session) dialog with the project, the [permission mode](help:glossary#permission-mode) and the first message already filled in. A teacher can put one in a syllabus, an assignment page or a README ("Open Lab 3 in your CodeWorks"), instead of a paragraph of "click New session, pick the folder, choose Plan only, paste this". It belongs to the Education group: Settings › Features has one switch for the group (on in a new server).

**A link never starts a session.** It only fills in the dialog. The person reads what was filled in and presses **Start session** themselves. A CodeWorks login is still needed, so a link only helps someone who already has one on that server.

## How to open it

- **Following a link:** click it (or paste it into the browser). Signed in, you land on New session with a banner at the top; signed out, you sign in first and the dialog opens after.
- **Making a link:** in New session, the **Copy as start link** button (near the bottom of the dialog).

## Walkthrough

1. A teacher opens New session, picks the project, picks **Plan only** and types the first message (for example "Read the README, then list the tests that fail").
2. They press **Copy as start link**. The button copies an address like `https://<this server>/#start?project=lab3&mode=plan&q=...` and says what it left out.
3. They paste it into the syllabus.
4. A student with a login on the same server clicks it. New session opens with a yellow banner: **This dialog was filled in by a link**. It says nothing has started, shows the link's whole message in a box you can scroll, and its length.
5. The student reads the message and the mode, changes anything they like, and presses **Start session**. Or presses **Clear it**, which removes the banner, the link's message and the link's mode.

## What each part does

- **The project is a name, not a path.** A syllabus cannot know where a student's folders are, so the link carries the project's name and the dialog looks it up in this server's project list. A name nobody has, or two projects share, picks no folder, and the banner says so. A folder that a session may not start in (for example a locked one) is dropped the same way, after the server checks it.
- **Only three modes.** A link can set **Ask me first**, **Plan only** or **Accept file edits**. **Auto** and **Bypass** are never taken from a link. A link with no mode, or any other, opens on **Ask me first**, not on your default, and the banner says so for a mode it refused.
- **The message is data from outside.** It is refused whole (not partly used) when it holds a hidden or direction-changing character, a run of blank-looking characters (wide or no-break spaces) or a long stack of combining marks, or is over 5,000 characters; the banner says why. There is also a limit on the whole address part after `#` as the browser holds it, written in percent codes: 16,000 characters. A plain English letter takes one character there, but an accented letter takes about six and a Chinese or Japanese one nine, so a message in those scripts reaches it far sooner (about 1,700 Chinese characters). A link over that limit is not read at all: the project and mode are dropped along with the message, and the banner says the link was too long to read. **Copy as start link** checks this for you and refuses such a message ("too long once encoded"); a link written by hand gets no such check. Runs of more than two blank lines are cut to two, with a note. The banner always shows the message's length. It adds a line asking you to scroll and read all of it when the message is over 1,000 characters, has more than 8 lines, or does not fit the box. It is shown as plain text.
- **The part after `#` never goes to the server**, so it is not in any server log. It is kept in memory in this browser tab, and the address is tidied as soon as the page loads, so a reload does not open the dialog again. If you are not signed in yet it waits for the sign-in; a link kept for more than two minutes is dropped, and a second link followed while the dialog is open replaces it.
- **Other fields stay yours.** Model, effort, Remote Control and Coordinator keep your own settings.

## Assumptions (what was decided without being asked)

- A link with no mode opens on Ask me first (the idea's recommendation).
- A message with a hidden character is refused whole, rather than cleaned, so what you see is what the link said.
- Whether a sign-in page in front of CodeWorks, such as Cloudflare Access, keeps the part after `#` through its own sign-in has not been tested. If it does not, the dialog simply doesn't open after sign-in; follow the link again.
- GitHub and some documents turn a link into text or strip it; put the address in a code block if it does.

## Tips and limits

- **Never put a secret in a link.** Anyone who sees the link sees its message. A link carries no password or token.
- **A link can still steer Claude.** Its message is text from whoever wrote the link. The banner shows it in full so you can read it, but if you press Start without reading, Claude will follow it.
- The link opens in your own CodeWorks, so it works only for people with a login on the same server.

## Related

- [New session](help:new-session)
- [Session roles](help:session-roles)
- [Features and switches](help:features)
