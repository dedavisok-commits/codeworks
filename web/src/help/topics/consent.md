---
id: consent
title: Consent step (your school's notice on the Welcome page)
kind: feature
feature: consent
covers:
  - server/src/features/consent/
keywords: consent, consent step, notice, privacy notice, privacy office, school, teacher, student, ai rules, retention, how long, agree, i agree, i do not agree, record, consent record, consent-record.json, consent.json, download my record, welcome page, education
edition: clean
stamp: 91fce6ee5ba5
---
# Consent step (your school's notice on the Welcome page)

When a new CodeWorks server comes with a notice from your school (what your teacher can see, the rules for using AI, how long things are kept), the [Welcome page](help:welcome) shows it as one more step, right after your password and before Sign in to Claude. You read it, tick that you have read it and press **I agree**; CodeWorks keeps a small record of that on the server, which you can download and send to your teacher. A server with no notice has no such step.

The notice is your school's, word for word. CodeWorks did not write it, adds nothing to it, and does not say it meets any law. It is part of the Education features (Settings › Features, the Education switch).

## How to open it

There is nothing to open: the Welcome page shows the step by itself when the server has a notice. Afterwards, while you are signed in, the notice and your record stay reachable (see Tips and limits).

## Walkthrough

1. Pick your password (or, on a server you installed yourself, sign in with the password you set on it). The next step is **The notice**.
2. Read the notice. It is shown exactly as your school wrote it, as plain text. Under it, in smaller type, are a few lines from CodeWorks itself (not part of the notice).
3. Tick **I have read this notice**, then press **I agree**. The page says "You agreed to this notice" and offers **Download my record**: a small file to keep, or to send to your teacher.
4. Press **Next** to go on to Sign in to Claude.
5. If you don't agree, press **I do not agree**. Nothing is saved and setup stops at this step; the page names who to ask about the notice. You can come back and agree at any time.

## What each part does

- **The notice:** the school's text, with its version name. The server holds it in a file in CodeWorks' data folder, `consent.json`, put there by whoever set up the server (CodeWorks never writes or edits it): `{"version": "...", "title": "...", "text": "...", "contact": "..."}`. Only `version` and `text` are required; `contact` is who to ask.
- **CodeWorks' own lines** under the notice: that anyone with administrator access to the server can read everything on it; that your agreement is kept in a file on the server, and what it holds; and that CodeWorks did not write the notice and claims no law.
- **The record** (`consent-record.json`, beside the notice, readable by the server's working user only): one entry per agreement, with the notice's version, a fingerprint (sha256) of the exact text you saw, the time, and, on a server reached through Cloudflare Access, the one email address it lets in (none behind a private door). Never a password, a key or a Claude sign-in. **Download my record** gives you a copy, named with the server's local date (`consent-record-<date>.json`).
- **The server checks it too**: until the notice is agreed to, setup can't move on to Sign in to Claude, and only the text you were shown can be agreed to (if the notice changes while you read it, you are asked to read it again).

## Tips and limits

- **It is a record of what you were shown, not proof against anyone.** It lives on the server, and anyone with administrator access to the server (you, on your own server) could change it.
- **A notice that can't be read** (a mistake in its file) keeps setup at this step, with a message saying why, so a school that set up a notice never gets a server that quietly skips it. Ask the person who set up the server to fix the file.
- **A changed notice** (another text) is asked for again at this step while setup is still under way.
- **After setup**, while signed in, the notice can be read again at `/api/consent` and your record downloaded at `/api/consent/record`.
- **Turning the Education switch off** takes the step away at once; nothing already recorded is deleted.
- **Age limits and parental consent** are not checked by CodeWorks: that is for the school to settle.
- The step adds no way to sign in and no way to set a password: it sits behind the same sign-in as the rest of setup.

## Related

- [Welcome page](help:welcome)
- [The door](help:door)
- [Features and switches](help:features)
