---
id: work-journal
title: Work journal and hand-in packet
kind: feature
feature: work-journal
covers:
  - server/src/features/work-journal/
  - web/src/features/work-journal/
keywords: work journal, journal, hand in, hand-in packet, packet, record, recording, how the work was made, disclose ai use, ai disclosure, student, course, assignment, freelancer, client, prompts, replies, steps, commits, tests, refusals, tokens, fingerprint, hash chain, tamper, check fingerprints, pause journal, turn on journal, record new projects, keep lines, days, delete journal, download, markdown, web page, raw lines, jsonl, education, privacy
stamp: 9c9e60f09aa6
---
# Work journal and hand-in packet

The work journal keeps a record of how the work in a project was made: your prompts, your answers to Claude's question cards, Claude's replies, a one-line note of each step Claude took, the commits it made, test and build runs, refused commands and permission asks, and the tokens each session used. When you need to show how you used Claude (a course that asks you to disclose your use of AI, a client who wants to see how a job was done), you pick what goes in, look at a preview, and download one file: the hand-in packet.

It is part of the **Education** features (Settings › Features). Even with that switch on, **nothing is recorded until you turn the journal on for a project**: each project has its own switch, in its Work journal dialog, and it is off to start with. A journal can't go back in time: anything from before a project was turned on isn't in it.

## How to open it

On [Home](help:home), every project's row has a **Work journal** button that says how that project's journal stands: **recording**, **paused** or **off**. Press and release it to open the project's journal. A button that says **(new)** and is filled in blue means the journal just started recording that project on its own (see "Record new projects" below) and you haven't looked yet.

## Walkthrough

1. On Home, press **Work journal** on the project's row.
2. Turn on the switch at the top (**Off: nothing is kept for this project** becomes **Recording this project**). From then on, everything a session in this project does is kept. Turn it off again to pause: nothing is kept until you turn it back on, and the journal writes a note on each side of the gap, so the packet shows it was paused.
3. Work as usual. The dialog then says how many lines the journal holds, in how many sessions, and from when to when.
4. Under **What is inside**, tick what goes in the packet. Each line shows how many of that kind the journal holds. Everything is ticked to start with.
5. Optionally pick a **From** and **To** day to hand in one stretch of work.
6. The **Preview** shows the start of the packet as it will be downloaded, and follows your choices a moment after you stop changing them. A long journal shows only its first lines here; the download has them all. With nothing ticked it says so and shows no packet (the downloads are off then too).
7. Press **Download (Markdown)** for a text file, **Download (web page)** for a page any browser opens, or **Download raw lines** for the lines with their fingerprints (see below). Nothing leaves this server until you press one of these.
8. **Check fingerprints** works every fingerprint out again and says whether the journal still matches them.
9. **Delete journal…** deletes the project's whole journal, after you confirm. It can't be brought back. The project's switch stays as it was.

## What each part does

- **The notice at the top** (only when "Record new projects" started the journal): says when it started and why. **Got it** hides it for good and takes the **(new)** off the Home button.
- **The switch**: recording, or paused (it recorded before) or off (it never did) for this project. Turning off a project that "Record new projects" showed as recording, before it kept anything, leaves it off.
- **What is inside**: the kinds of line the packet takes, each with how many the journal holds.
- **From** and **To**: the days the packet covers (both optional).
- **Preview**: the start of the packet, as it will be downloaded.
- **Download (Markdown)**, **Download (web page)**, **Download raw lines**: the hand-in packet, as a file.
- **Check fingerprints**: says whether every line still matches its fingerprint.
- **Newest fingerprint**: the last line's fingerprint, to hand to someone at the time if you want the record to be checkable later.
- **Delete journal…**: deletes the project's lines, after you confirm.

In **Settings › Features**, under the Education switch, the Work journal has a card of its own:

- **Record new projects**: off to start with. On, a project starts recording the first time one of its sessions does something, without being turned on in its dialog; its Home button then says **(new)** and its dialog shows the notice above until you press Got it.
- **Keep lines for**: how many days lines are kept (180 to start with, enough for a 15-week term with room to spare; from 7 to 3650, or 0 to keep them until you delete them; an empty box saves nothing). Older lines are removed every hour.

## What is in a line, and what never is

- **Your prompts and Claude's replies** are kept as text, up to about 4,000 characters each. A reply can quote a file or a command's output, and a prompt can hold whatever you pasted in: read the preview before you hand anything in.
- **Who sent a prompt**: a prompt from another Claude session (a helper session it opened) shows as "Prompt from another Claude session", and the messages CodeWorks types itself for Handoff show as "Prompt CodeWorks sent". Everything else shows as yours, including what CodeWorks typed in for you (an Up next message, a picked option).
- **Steps** are kept as the same one-line labels the [Activity window](help:activity) shows ("Editing src/app.ts", "Running: npm test"). A file's contents and a command's output are never kept in a step.
- **Commits** keep their short hash, branch and message; **test and build runs** whether they passed.
- **Tokens**: each reply records how many tokens its session had used so far, and the session's heading in the packet shows the total.
- **Mode**: a line made in a permission mode other than the default (Plan, Accept edits, Bypass) says so.
- **The journal's own notes**: started, paused, turned on again, the monthly step limit, the [Learning dial](help:learning-dial) level a session started with or that you changed it to, and a gap whenever the Work journal was turned off or CodeWorks wasn't running ("Nothing was kept since …"). They show where they happened, under a "Journal note" heading.

Everything is masked when it is kept, with the same filter the Conversation window uses for steps: text that looks like a key or password is hidden line by line, and so are very long lines. A step that names a file that can hold keys (a `.env` file, the SSH folder, CodeWorks' own key files) is kept only as "A step that touched a file that can hold keys or passwords (hidden)". Web addresses lose their login part, their query (`?…`) and anything after `#`, since those can carry a token. Over-hiding is on purpose. The filter is a safety net against accidents, not a wall, which is why the preview is there.

Left out entirely: sessions in a folder that isn't a project, sessions you hid from CodeWorks' lists, automatic sessions nobody types in (and workflow helpers' own copies of the project).

## The fingerprints, and what they can't prove

Every line carries a fingerprint (a SHA-256 hash) worked out from the line itself and the fingerprint of the line before it. If a line in the middle is changed or taken out afterwards, the lines from there on no longer match, and **Check fingerprints** says which line broke.

What they can't catch:

- Lines taken off the **end** of the journal, or the whole journal deleted and a fresh one started: what is left still checks.
- Lines taken off the **start** of the journal: the check starts at the first line left and says lines before it are
  gone, the same as when the keeping rule removed old lines, so it can't tell the two apart.
- Anyone who controls this server could rewrite the whole journal and work out new fingerprints for all of it.

So the fingerprints only catch careless or accidental changes, unless the newest fingerprint (shown at the bottom of the dialog) is handed to someone else at the time, for example in a course's weekly form; a later journal must then still contain a line with that fingerprint. When lines before the first one kept are gone (the keeping rule removes old lines, or they were deleted another way), the check starts at the first line kept and says so.

To check the raw lines yourself: for each line in order, the fingerprint is the SHA-256 (in hex) of the previous line's fingerprint (empty for the very first line), a newline, and the JSON text of `[ts, session, kind, text, detail, mode]` from that line. A packet with some kinds left out can't be checked on its own, since the left-out lines are part of the chain.

## Only you

Turning a project's journal on or off, **Got it** on the notice, and **Delete journal…** work only from your own browser: they need proof that the call came from it, your signed-in login and its token, through Apache (the program holding the other end of the connection must be Apache's own, which a Claude session's programs are not, whatever headers they add), carrying Apache's stamp for one of your devices. On a clean server the Cloudflare Access pass stands for Apache. Anything else, a Claude session's programs included, is refused and nothing changes, and so is a call it cannot tell. So a session can't pause or erase its own record through CodeWorks. Reading the journal, the preview, the downloads and the fingerprint check are not limited. A session that can use sudo, or run code as www-data (for example a PHP page in a site Apache serves from a folder it can write), can get past it; this closes the way a session could act as you with only its own programs.

## Tips and limits

- It shows only what happened in CodeWorks on this server. Code typed or pasted in from elsewhere, or work done in another account, doesn't show.
- It is a record to support a conversation about how the work was made. It gives no score, and it never says anyone cheated.
- It is yours: you turn it on, you build the packet and choose what goes in. Nothing is sent anywhere, and there is no teacher's view of it in CodeWorks.

## Where it is kept, and for how long

The journal is kept in CodeWorks' own database on this server, not in the project folder, so the project's own edits, git and anything that copies or cleans the project never touch it. It is not out of reach: Claude's sessions run as the same user account as CodeWorks, so a session set on changing it could. Lines are kept for the days set in the Work journal's settings card (180 to start with), and at most 250,000 lines per project (the oldest go first past that). Deleting really deletes: the database is told to overwrite the freed space, and its change log is emptied. CodeWorks' own event log, which the Activity and Timeline windows read, still keeps its raw records for 30 days as it always has.

A busy month can make many lines, so each project keeps at most 20,000 steps a month. Past that, steps are left out until the next month, with one note in the journal saying so; prompts, replies, answers, commits, test runs and refusals are always kept.

## What it was built on

The Education features were built on written assumptions, since no course has used them yet:

- A course that asks students to disclose their use of AI accepts a file the student makes and hands in, rather than a teacher's view of the student's server.
- Students run CodeWorks on a server of their own (or one the course gives them), so whoever controls the server is the student; that is why the fingerprints are described as catching only careless changes.
- Nothing is recorded without the person turning it on, per project or with "Record new projects", and a project that starts on its own says so once.
- Whether a journal is a student record under US law (FERPA) has not been reviewed.

## Related

- [Activity window](help:activity): the live step-by-step log the journal's step lines match.
- [Replay window](help:replay): steps through a session moment by moment; when Claude Code's log of a session is gone, it replays the journal's lines for it.
- [Catching up after time away](help:catch-up): a short summary of what a session did while you were away.
- [Settings](help:settings): the Education switch and the Work journal's card, under Features.
