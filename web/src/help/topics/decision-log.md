---
id: decision-log
title: Decision log
kind: feature
feature: decision-log
covers:
  - server/src/features/decision-log/
  - web/src/features/decision-log/
keywords: decision log, keep as decision, decisions, adr, docs/decisions, replaces, superseded, settled question, reopen an argument, why did we choose
stamp: af68b9ca7ad7
---
# Decision log

When Claude asks you a question and you answer it, the answer lives only in that conversation, which gets long and then cleared. **Keep as decision** writes the question and your choice as one short file in your project, so the next session (or you, or a teacher reading the project) can see it is settled. You press it yourself, once, on the question you want to keep; nothing is ever kept automatically, and CodeWorks makes no AI call to do it. It is a switch in Settings › **Features** › Engineering, on to begin with ([Features and switches](help:features)).

## How to open it

- In the [Conversation window](help:conversation), under a question you answered: the **Keep as decision** button on the question's **You answered:** row.
- Only after you have answered. The button is not on the question card itself, so it can never get in the way of answering (and no text box opens, so on a tablet the keyboard does not appear).

## Walkthrough

1. Answer a question card as usual.
2. In the Conversation window, find the question's box ("Claude asked …", **You answered: …**) and press **Keep as decision**.
3. If an earlier decision in this project already answers the same question, it asks first: "This replaces: `<file>` (date), “what you chose”. The old file is not changed." If more than one earlier decision still stands for it (for example after a **Keep both**), it adds "and 1 more" (or how many), and **Replace it** replaces every one of them, up to 20: when more stand, it replaces the newest 20, says so, and the others stay standing. Press **Replace it** (the new file names each old one on its own `Replaces:` line), **Keep both**, or **Cancel**.
4. The row now says **Kept as decision:** and the file's path, for example `docs/decisions/2026-11-02-sqlite-or-mariadb.md`. A **Decision kept** line also goes to the Timeline & notes window.

## What each part does

- **Where.** In the project's own folder (`docs/decisions` at the top of the project), even when the session runs in a folder inside it.
- **The file.** `docs/decisions/<date>-<first words of the question>.md`: the question, **Decision** (what you answered), **Options not chosen** (the other options Claude offered, with their descriptions), the date, the session, and a `Replaces:` line for each earlier one it replaces. A second decision with the same date and words gets `-2`.
- **Never edited.** CodeWorks only ever creates a decision file. To change your mind, answer again and keep that: the new file replaces the old one by naming it. (A person or Claude can still edit a file like any other file in the project; git history is what shows that.)
- **The index.** `docs/decisions/README.md` lists what still stands and what was replaced and by which file. CodeWorks rewrites this one file each time, but only when it is the index CodeWorks wrote (it starts with the same heading and first line); a README.md of your own, a link or a folder with that name is left exactly as it is, and the row's file is kept all the same.
- **Telling Claude.** A session that starts in a project that has a `docs/decisions` folder is told, once, in a single line: "This project keeps its settled decisions in docs/decisions/ (README.md there lists them). Look there before you reopen a question that may already be settled." Projects without the folder get nothing. It is one line per session start, not per message.
- **Safety.** A key or a password's value in the question, the options or the answer is hidden (it shows as ••••) before anything is written, and if something that still looks like a secret is left, nothing is written and the row says why. The text is hidden line by line before it is cut, so a key split by the cut leaves no piece. A question or answer that is too long is cut (to 600 and 1000 characters), not refused; a single line of over 1000 characters counts as a blob and is refused (the row says why, and nothing is written), and so is a line that is only a password. A header or an option's text too long to check that way is kept as just "…", and the decision is still saved. A long question is cut the same way when CodeWorks looks for an earlier decision, so the "This replaces" check still finds it. The folders `docs` and `docs/decisions` must be plain folders: a link there refuses the write, and a folder swapped for a link while it is being written to changes nothing outside the project (CodeWorks opens the folder once and writes only through it). A file that is a link, a hard link or a pipe is never read as a decision. A project folder CodeWorks locks (for example a `.git` folder) is refused. CodeWorks does not commit the files; they go into git when you commit.
- **Turning it off.** The button goes and the routes answer "not found". The files stay where they are.

## Tips and limits

- **Only you.** **Keep as decision** works only from your own browser: it needs proof that the call came from it, your signed-in login and its token, through Apache (the program holding the other end of the connection must be Apache's own, which a Claude session's programs are not, whatever headers they add), carrying Apache's stamp for one of your devices. On a clean server the Cloudflare Access pass stands for Apache. Anything else, a Claude session's programs included, is refused and nothing is written, and so is a call it cannot tell. A session that can use sudo, or run code as www-data (for example a PHP page in a site Apache serves from a folder it can write), can get past it; and a session can still write a file in docs/decisions itself, without the timeline's "Decision kept" line.
- **The match is by the question's words** (ignoring case and spacing), and only decisions that still stand are offered. A differently worded question is not matched; you will have two live files with their dates.
- **A memory aid, not a lock.** If Claude reopens a settled question for a good reason, press the button again to replace the record.
- **Assumptions written down:** (1) The write-up put the button on the question card beside Send. This build puts it on the "You answered" row for every card, one-question or many, so the card and the code that sends an answer are untouched. The cost: you keep a decision after you have answered, not before. (2) Of the three ways of telling Claude, this build uses a launch part (one line in the session's launch prompt, only in a project with the folder), not CLAUDE.md or a memory entry. (3) Pressing the button again for the same question and answer in the same browser tab shows "Kept" again from memory; a different tab asks the server, which offers to replace the earlier file.

## Related

- [Question cards](help:question-cards)
- [Conversation window](help:conversation)
- [Features and switches](help:features)
