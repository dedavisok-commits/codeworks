---
id: claude-signin
title: Sign in to Claude
kind: feature
covers:
  - web/src/panels/Settings/ClaudeSignIn.tsx
  - server/src/services/claudeLogin.ts
keywords: text style, dark mode, theme, school account, team seat, enterprise seat, sign in to claude, claude login, claude account, log in to claude, switch account, change claude account, sign out of claude, code, paste the code, sign-in page, signed in as, not signed in, plan, max plan, pro plan, claude auth login, claude auth status
screenshots: v2-claude-signin-step-start.png, v2-claude-signin-step-code.png, v2-claude-signin-step-done.png
edition: clean
stamp: c1bff13897c3
---
# Sign in to Claude

CodeWorks runs Claude Code, which works with your own Claude account. On a new CodeWorks server you sign in to it from the page: on the Welcome page's third step ([Welcome page](help:welcome)), or later in **Settings › Sign in to Claude**, which is also where you switch to another account.

This card only exists on a new CodeWorks server (the clean edition).

## How to open it

- On the Welcome page: step 3, **Sign in to Claude**.
- Later: click **Settings** in the menu bar and find the **Sign in to Claude** card near the top.

## Walkthrough

1. Click **Sign in to Claude** (or **Switch account** when you're already signed in).
   ![1: the card in Settings before signing in: who is signed in, and the Sign in to Claude button](shot:v2-claude-signin-step-start.png)
2. Click **Open the Claude sign-in page ↗**. It opens in a new tab. Sign in there with your Claude account.
3. The sign-in page shows a code. Copy it.
4. Back in CodeWorks, paste the code into the box and click **Confirm**.
   ![2 and 4: the link to the sign-in page, and the box for the pasted code with Confirm](shot:v2-claude-signin-step-code.png)
5. The card says **Signed in as** your email, with your plan.
   ![5: Signed in as your email and plan; 1: Switch account is the same button when you are signed in](shot:v2-claude-signin-step-done.png)

## What each part does

- **Signed in as … / Not signed in:** who Claude Code on this server is signed in as, read from Claude Code itself (`claude auth status`). Only the email and the plan are shown.
- **Sign in to Claude:** starts Claude Code's own sign-in (`claude auth login`) on the server and shows the address of Anthropic's sign-in page.
- **Switch account:** signs out first, then starts a new sign-in, for another Claude account.
- **Confirm:** hands the code you pasted to the waiting sign-in.

## If your school or work gives you Claude

A Team or Enterprise seat from your school or work counts as your own Claude account: you don't need a plan of your own. Sign in the same way with the email the seat was given to; if the school uses single sign-on, Anthropic's page sends you on to the school's own sign-in. With the **School sign-in path** on (an Education feature), the card also has an **Account kind** choice, for an Anthropic Console account. The steps and what is not checked yet: [School sign-in path](help:school-signin).

## Tips and limits

- **"That code wasn't accepted":** codes are used once and expire quickly. Click **Sign in to Claude** again and paste the new code.
- **"The sign-in has ended":** a sign-in left waiting ends after 10 minutes. Start again.
- One sign-in runs at a time; clicking **Sign in to Claude** again while one waits shows the same sign-in page address.
- The code and the sign-in address are never written to CodeWorks' logs.
- **The first time you start a session,** Claude Code opens with a screen asking for a text style. CodeWorks picks **Dark mode** for you, so the screen goes by in a couple of seconds. To use another style, type `/theme` in Claude. If you press a key on that screen first, or your Terminal window is too narrow or too short to show the whole screen, CodeWorks leaves it to you: press Enter there to carry on. Everything else Claude Code asks still shows as usual: its sign-in if you haven't done it here, its security notes, and whether to trust the folder.

## Related

- [Welcome page](help:welcome)
- [Settings](help:settings)
