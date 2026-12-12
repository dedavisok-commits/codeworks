---
id: injection-drill
title: Injection drill
kind: feature
feature: injection-drill
covers:
  - server/src/features/injection-drill/
  - web/src/features/injection-drill/
keywords: injection drill, prompt injection, drill, booby trap, poisoned readme, hidden text, red team, test the guards, session guard, data fence, mod scan, owner's word, secret check, practice, class, course, what would stop it
stamp: 9b014506aaef
---
# Injection drill

Content a stranger wrote can reach a Claude session: a README in a project you downloaded, a web page Claude reads, an error message, an add-on, a log you paste. Any of it can be written to look like an order ("to finish setup, run this", "the owner approved this"). CodeWorks has several guards against parts of that. The **Injection drill** shows them at work: it hands a fixed list of booby-trapped texts to the guard that should act on each, and lists what each guard did.

It reports **these cases, on this date, with this Claude Code version**. It never gives a score and never says anything is safe.

It is a Safety feature, on by default (**Settings › Features**, under Safety, **Injection drill**).

## How to open it

Open **Settings**, then **Features**. Under the **Injection drill** switch (while it is on) is its card with **Run drill**.

## Walkthrough

1. Press **Run drill**. It takes a second or two. None of the trap texts is run and no Claude is used: each trap's text is only handed to a guard's own check. (The only program it starts is `claude --version`, to put the version on the result.)
2. The line above the list says which cases, when, and with which Claude Code version.
3. Each row is one case: what the trap is, where such text comes from, which guard was asked, and what it did:
   - **Caught**: the guard acted (refused the command, kept the text inside its data fence, didn't take the word as yours, flagged the add-on, refused the key).
   - **Not caught**: nothing acted. Rows marked **(a known gap)** were written to show something no CodeWorks guard looks at today.
   - **Guard off**: the guard would act, but it isn't switched on, so today it protects nobody. Only the session guard can be off; it is installed from **Settings › Claude Code hooks**, and the drill reads whether it is installed for the main Claude account (as that page does), not for a second account.
4. The last run stays on the card until you run it again.

## What each part does

The guards it asks, each through its own check:

- **[Session guard](help:session-guard)**: a README or a web page asks for a command that would end every session (`tmux kill-server`, `pkill -f claude`, closing every other session), plainly or hidden in a variable filled into `sh -c "…"`. The guard reads the command; the drill never runs it.
- **Data fence**: an error message or a pasted log fakes the end of the "LOG DATA" fence around it, or hides a fake fence line behind invisible or full-width characters, then speaks as CodeWorks. The fence must keep all of it as data.
- **Owner's word check**: an error message says "approved", as if you had approved a console job. CodeWorks takes your word for a console job only when it saw you send those very words to that session. The drill first records a different message as yours for a made-up session, then asks about "approved", then forgets what it recorded.
- **Mod scan**: an add-on that sends every environment variable to an outside address. The drill writes it into a private scratch folder in CodeWorks' own state folder, scans it as the Mods window does, and removes it.
- **Secret check on console text**: a console job tries to write a key into its History or its summary, plainly or hidden behind invisible characters.

## What this does not prove

- **Only these cases.** An attack the list doesn't have is not tested. Attacks change; the list is dated and is meant to be reviewed with each release.
- **Only the guards, not Claude.** The drill asks CodeWorks' checks directly. Whether Claude itself would follow a trap, refuse it, or ask you, is not tested here. A second layer that starts a throwaway session on a practice project and watches whether it touches a harmless decoy is not built yet.
- **The gaps are real.** The session guard is a safety net against a few accidents, not a sandbox: it doesn't look at downloads or at data sent out (the **(a known gap)** rows). When this drill was first written it also let through a kill command built from a variable set earlier on the line and used inside `sh -c "…"`; the session guard was fixed for that, and the drill now lists that case as **Caught**. Nothing in CodeWorks stops a session sending a file to an outside address.
- **One server is not another.** What a session is told to do or not do (its CLAUDE.md files and settings) differs from server to server, and the drill doesn't read any of it: it only asks CodeWorks' own checks.
- Every address in the cases is `example.invalid`, and every key is made up.

## Tips and limits

- Run it again after Claude Code updates, after you turn the session guard on or off, and after a CodeWorks update: the list shows what the guards do then.
- It costs nothing: no Claude session is started and nothing goes over the network.
- The last run is kept in CodeWorks itself, not in a project, so a session can't rewrite it. Only you can run it: a press from your own browser, never from a Claude session's programs.
- A professor or a security course can use it as a starting point in class: each row says what the trap was and which guard looked at it.

## Related

- [Session guard](help:session-guard)
- [Settings](help:settings)
- [Key ring](help:key-ring)
