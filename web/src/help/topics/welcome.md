---
id: welcome
title: Welcome page (setting up a new CodeWorks server)
kind: feature
covers:
  - web/src/shell/Welcome.tsx
  - web/src/lib/edition.ts
  - server/src/lib/setup.ts
  - server/src/routes/setup.ts
  - server/src/cli/setup.ts
  - server/src/lib/cfAccess.ts
keywords: set-password, codeworks-setup, standalone, welcome, welcome page, setup, set up, first time, temporary password, temporary login, user name, new password, own password, first name, owner name, cloudflare, cloudflare access, sign in with google, google account, google sign-in, expired, locked, ask for a new temporary password, setup not finished, new server, clean edition, starter rules, claude.md
screenshots: v2-welcome-step-temp.png, v2-welcome-step-password.png, v2-welcome-step-claude.png, v2-welcome-step-claude-code.png, v2-welcome-step-claude-done.png, v2-welcome-step-name.png
edition: clean
stamp: a683200bf2ca
---
# Welcome page (setting up a new CodeWorks server)

A new CodeWorks server that someone set up for you opens on the Welcome page the first time. It takes the temporary login you were given and walks you through four short steps: your own password, signing in to Claude, and your first name. Until they are done, nothing else of CodeWorks opens. Afterwards the Welcome page is gone for good and you land on Home.

When your school has given the server a notice (what your teacher can see, the rules for using AI, how long things are kept), there is one more step right after your password: **The notice**, which you read and agree to before Sign in to Claude, and the steps are numbered from there ([Consent step](help:consent)).

This page only exists on a new CodeWorks server (the clean edition); the CodeWorks you may know from elsewhere never shows it.

On a server you installed yourself (see [The door](help:door)) there is no temporary login: your password is set on the server's command line (`sudo codeworks-setup password`), and the Welcome page starts by asking you to sign in with it, then has three steps (your password, done on the server; Sign in to Claude; your first name). Until the password is set, it says so and shows that command.

## How to open it

- Open your CodeWorks server's address in your browser (for example `https://yourname.example.com`).
- First, on a server behind Cloudflare, Cloudflare sends you to Google: click **Sign in with Google** and pick the Google account for the email address the server was set up for. Only that one account gets in; everyone else never reaches the server at all. It remembers this device for 30 days. You don't need a Cloudflare account.
- The Welcome page shows next.

## Walkthrough

1. **Step 1: your temporary login.** Type the user name and the temporary password you were given, then click **Next**. They work once, for 72 hours, and lock after 5 wrong tries.
   ![1: where you are along the top, the user name, the temporary password and Next](shot:v2-welcome-step-temp.png)
2. **Step 2: pick your own password.** Type a password of at least 12 characters twice and click **Save my password**. This is the password you sign in to CodeWorks with from now on. The temporary one stops working the moment you save.
   ![2: your new password twice (dots shown for the picture) and Save my password](shot:v2-welcome-step-password.png)
3. **Step 3: sign in to Claude.** Click **Sign in to Claude**, open the sign-in page it links to (it opens in a new tab), sign in with your own Claude account, copy the code it shows, paste it into the box and click **Confirm**. The page then says **Signed in as** your email; click **Next**. Or click **Do this later**: you can sign in any time in **Settings › Sign in to Claude** ([Sign in to Claude](help:claude-signin)). A step you skipped shows a dash and "skipped" in the list along the top instead of a tick, so a tick always means it is done. A Team or Enterprise seat your school or work gives you counts as your own account: sign in with the email it was given to ([School sign-in path](help:school-signin)).
   ![3: Sign in to Claude, or Do this later](shot:v2-welcome-step-claude.png)
   ![3: the link to the sign-in page, the box for the code and Confirm](shot:v2-welcome-step-claude-code.png)
   ![3: Signed in as your email and plan, then Next](shot:v2-welcome-step-claude-done.png)
4. **Step 4: your first name.** Type it and click **Done**. CodeWorks and Claude use it when they talk to you. You land on Home.
   ![4: your first name and Done](shot:v2-welcome-step-name.png)

The steps along the top of the card show where you are: a tick for each step that is done, and "skipped" for the Claude sign-in if you chose Do this later. If you reload the page partway, it carries on at the same step in the same browser.

## What each part does

- **Cloudflare's Sign in with Google:** comes before CodeWorks itself. Every visit to the server, and every live connection, needs it; CodeWorks checks Cloudflare's signed pass on each one and refuses anything without it.
- **Temporary login:** works once, lasts 72 hours, and locks after 5 wrong tries (wrong user names count too). Only a scrambled copy (a hash) of the temporary password is kept on the server, and even that is deleted when you pick your own password.
- **Your password:** at least 12 characters. After setup, CodeWorks asks for it after a day away, the same as anywhere else (Signing in): 5 wrong tries from one address, or 20 from all addresses together, lock the sign-in for 15 minutes.
- **Your first name:** 1 to 40 letters; spaces, hyphens, apostrophes and dots are fine too.
- **Third-party notices:** the link at the foot of every step opens, in a new tab, the copyright lines and licence texts of the open-source parts CodeWorks is built with ([Third-party notices](help:notices)). It works before you sign in.
- **Starter rules:** at the last step CodeWorks writes a short set of rules for Claude in `~/.claude/CLAUDE.md`, if you don't have one yet: ask before deleting anything; never put secrets, keys or passwords in logs, commits or chat; nothing goes public without your say-so; make a restore point or a commit before a big change; explain things in plain words. You can change them whenever you like.

## Tips and limits

- **"This temporary password has expired", "is locked" or "has already been used":** ask the person who set up your server for a new temporary password. It comes by email. A new one starts setup again at step 1 and signs every browser out.
- **"Sign in to carry on":** your sign-in from step 1 has ended (you signed out, used another browser, or a day went by) after you picked your password. Type the password you picked in step 2 and click **Sign in**: setup carries on at the same step.
- **"The sign-in from step 1 has ended … before you picked your password":** the temporary password is used up by then, so ask for a new temporary password and start again at step 1.
- **"Setup hasn't been started on this server yet":** the server has no temporary login yet; ask for one.
- **"Setup starts on the server itself":** a server you installed yourself; run `sudo codeworks-setup password` on it, then reload the page and sign in with that password.
- **Cloudflare won't let you in after Google:** pick the Google account for the one email address the server was set up for; any other Google account is turned away. Cloudflare asks again after 30 days or on a new device.
- Only CodeWorks' own page can use the sign-in and the Welcome page: a page on another address (a site you preview, another server under the same domain) is refused before anything is tried, so it can't lock you out or use up the temporary password's tries.
- For whoever runs the server: a new temporary password is made on the server itself, as the working user: `echo '<temporary password>' | node server/dist/cli/setup.js new-temp --user <name>` (at least 12 characters); every browser is signed out, and their open windows close within a few seconds. `node server/dist/cli/setup.js status` says how far setup is.

## Related

- [Consent step](help:consent)
- [The door](help:door)
- [Sign in to Claude](help:claude-signin)
- Signing in
- [Settings](help:settings)
- [The Home page](help:home)
