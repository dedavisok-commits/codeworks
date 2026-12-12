---
id: school-signin
title: School sign-in path
kind: feature
feature: school-signin
covers:
  - server/src/features/school-signin/
  - web/src/features/school-signin/
keywords: school sign-in, school account, university account, college, student, team seat, enterprise seat, team plan, enterprise plan, single sign-on, sso, saml, okta, microsoft, entra, anthropic console, console account, api usage, account kind, claude auth login --console, education
stamp: d008abd5ed52
---
# School sign-in path

Your school or your department gives you Claude, and you have no Claude plan of your own? You don't need to buy one. This page says how to sign Claude Code on your CodeWorks server in with the account the school gave you. It is part of the **Education** features (Settings › Features).

It adds one thing to **Settings › Sign in to Claude**: a choice of account kind, so an Anthropic Console account can sign in too.

CodeWorks still never holds your login. You always sign in on Anthropic's own page, in your own browser, and paste the code it shows; CodeWorks hands that code straight to Claude Code and keeps nothing.

## How to open it

- Click **Settings** in the menu bar and find the **Sign in to Claude** card near the top. While this feature is on, the card shows **Account kind** above its button.
- On the Welcome page's step 3 there is no choice: it signs in with a Claude account, which is right for a school seat. For an Anthropic Console account, press **Do this later** there and use Settings.

## Walkthrough

### A Team or Enterprise seat from your school

1. In **Settings › Sign in to Claude**, leave **Account kind** on **Claude account** (it is picked first).
2. Click **Sign in to Claude**, then **Open the Claude sign-in page ↗**. It opens in a new tab.
3. On Anthropic's page, type the **school email** the seat was given to (the one in the invitation your school sent), not a personal one.
4. If your school has turned on single sign-on, Anthropic's page sends you on to the school's own sign-in page (a Microsoft, Google or Okta page, say). Sign in there as you always do for school.
5. Anthropic's page shows a code. Copy it, paste it into the box in CodeWorks and click **Confirm**.
6. The card says **Signed in as** your school email. What plan name a seat shows after it is not checked yet.

### An Anthropic Console account

1. In **Settings › Sign in to Claude**, pick **Anthropic Console account** under **Account kind**.
2. Click **Sign in to Claude**, then **Open the Anthropic Console sign-in page ↗**.
3. Sign in with your Console account, copy the code, paste it in CodeWorks and click **Confirm**.
4. A Console account is billed by how much you use (API usage), not by a monthly plan, so the card may show no plan name.

## What each part does

- **Account kind:** which of Claude Code's own two sign-ins the button starts: **Claude account** runs `claude auth login --claudeai` (the same as with this feature off), **Anthropic Console account** runs `claude auth login --console`. Nothing you type is added to either.
- **How to sign in with a school account:** opens this page.
- With this feature off, the choice is gone and the server refuses the Console sign-in; the Claude account sign-in works as before.

## Assumptions

Written down because the questions for the school and Anthropic's written answer are not in yet. Each one is a single line in the code (`server/src/features/school-signin/assumptions.ts`), so an answer changes it in one place.

- **A seat signs in like a personal account.** Anthropic's documents say a Team or Enterprise member signs in with the Claude account their admin invited, and the school's single sign-on comes after the email is typed. This has not been tried with a real seat.
- **The Console sign-in works like the Claude one** (an address to open, then a code to paste), by Claude Code's own help text. Not tried with a real Console account; if it behaves differently, the card says the sign-in didn't start or failed.
- **No forced single sign-on and no filled-in email.** CodeWorks doesn't add Claude Code's `--sso` or `--email` options.
- **CodeWorks writes no setting that limits sign-ins.** It never sets Claude Code's `forceLoginMethod` or `forceLoginOrgUUID`; whether Anthropic counts those as restricting a sign-in method is one of the questions still open.
- **Who may reach the server is unchanged.** The door in front of the server works exactly as before; this feature adds no school sign-in there.

## Tips and limits

- **What a school admin can see** of your Claude use and conversations depends on the school's plan and settings at Anthropic. It is not something CodeWorks controls or has checked; ask your school.
- **Wrong email:** a seat belongs to the email it was given to. Signed in with another one, Claude Code has a different account (maybe one without a plan). Click **Switch account** and sign in again with the school email.
- **Needs a person:** trying this with a real school seat or Console account, and the screenshots for this page, wait on a test seat from a school.

## Related

- [Sign in to Claude](help:claude-signin)
- [Welcome page](help:welcome)
- [Single sign-on (SSO)](help:glossary#single-sign-on-sso)
- [Anthropic Console account](help:glossary#anthropic-console-account)
