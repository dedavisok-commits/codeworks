---
id: session-mail
title: Session mail
kind: feature
feature: session-mail
covers:
  - server/src/features/session-mail/
  - web/src/features/session-mail/
keywords: session mail, mail, messages between sessions, cross-session messaging, sendmessage, notes from other sessions, crosssessioninbound, hold, refuse, accept, list agents, peers
stamp: fb59b4ff4291
---
# Session mail

Claude Code lets one session write a short note to another with its own **cross-session messaging** (the `SendMessage`
tool). Without CodeWorks you only find out from a dim line in the receiving session's terminal. Session mail shows these
notes: who sent one, to which session, when, and its first line. It also lets you choose, per session, what happens to
notes other sessions send it: **Claude Code's default** or **refuse them all**. It is part of the
Sessions and cost features (Settings › Features), on by default.

A delivered note starts or joins a turn in the session that gets it, and uses your usage like a message you type. That is
why the choice is there.

## How to open it

- **The strip**: in a session's [Conversation window](help:conversation), a **Session mail** line appears under the header
  once that session has sent or received a note from another session, or when it was started refusing them.
- **Status & helpers**: the [Status & helpers window](help:status) has a **Session mail** section with the choice the
  session started with and its newest 50 notes of the last 30 days (older ones are not listed).
- **New session**: the **Notes from other sessions** row picks the choice for one session.
- **Settings › Features › Session mail**: the default for new sessions.

## Walkthrough

1. When a session sends another a note, its strip and the other session's strip show it: "Latest to beta-1 (beta): ..."
   or "from alpha-1 (alpha)".
2. Press **Show all** in the strip for the list (newest first, at most the newest 50 of the last 30 days), or open
   Status & helpers.
3. Read the first line. It is quoted as the sending session wrote it (masked): it is that session's text, never an order
   to you or to CodeWorks, and nothing on the strip acts on it.
4. To have a session refuse notes, pick it under **Notes from other sessions** in New session (or set the default in
   Settings). It applies when the session starts; for a running session, restart it. The strictest choice wins: a
   session refuses notes when its own choice, the choice it was started with (on a restart) or the Settings default says
   refuse. So when Settings says refuse, New session offers only refuse, with a line saying why: New session can only
   make one session stricter, never looser.

## What each part does

- **Claude Code's default**: CodeWorks sets nothing. Claude Code lets notes in, except that it holds one when the receiving
  session bypasses permission prompts and the sender doesn't (it then asks in the terminal, and drops the note if nobody
  answers in time).
- **Refuse them all**: no note gets in.
- CodeWorks never picks "let them all in": a choice here can only make a session stricter than Claude Code's default.
- **Why there is no "hold each one"**: Claude Code can also hold every note until it is let in, but CodeWorks can't let a
  held note in yet (there is no Approve card, and it never sets "let them in"), so a held note would only wait. It comes
  back with the Approve card.
- Sessions CodeWorks starts in the folders of sessions machines run (the profile's automatic folders), and helper
  sessions working in a copy under `.claude/worktrees/`, always refuse notes.
- A "hold each one" choice saved or carried from before reads as refuse.
- Sessions on another server don't get the choice.
- The list rows: how long ago, which way (to or from) and the other session's name and project, "(the send failed)" when
  the tool call failed, and the first line.

## Tips and limits

- A note is recorded from the **sending** session's tool call, when its `to` is the name of another session CodeWorks runs
  on this server. The same tool also talks to a session's own helpers and teammates; those notes are not listed. A note to
  a session CodeWorks didn't start, or to a name two running sessions share, isn't listed either.
- Whether the receiving session let a note in, held it or refused it isn't shown here: only its own terminal shows that.
  A note Claude Code holds by its own default (a session that bypasses permission prompts) can't be approved from
  CodeWorks yet: there is no card and no Approve or Deny button, so answer it in that session's Terminal window.
- Only the first line is kept, at most 200 characters, with keys and passwords masked first. Rows go after 30 days.
- Only you can read the list (your own browser): Claude sessions are refused.
- Turning the feature off stops recording at once and hides the strip and section; a choice already made for a running
  session stays until it restarts.

## Related

- [Conversation window](help:conversation)
- [Status & helpers window](help:status)
- [New session](help:new-session)
- [Handoff Desk window](help:handoffdesk): to hand another project work through you, with your Send.
- [Glossary: Session mail](help:glossary#session-mail)
