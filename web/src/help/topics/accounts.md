---
id: accounts
title: Claude accounts
kind: feature
covers:
  - server/src/services/accounts.ts
  - web/src/win/parts/AccountTag.tsx
  - web/src/win/parts/AccountBanner.tsx
  - server/src/services/accountLimits.ts
  - web/src/win/parts/ResumeSplit.tsx
  - server/src/services/accountChoice.ts
  - web/src/panels/Settings/ClaudeAccounts.tsx
  - web/src/panels/Terminal/SigninHelper.tsx
  - server/src/services/signinHelper.ts
keywords: fuel gauge, usage meters, banner, nearly out, used up, resume on claude2, resume on main, account, accounts, claude account, second account, claude2, main, usage, limit, out of usage, switch account, move account, move to claude2, move to main, config folder, claude_config_dir, signed in, login, sign in, two accounts, rename account, account name, name an account, default account, start account, more room left, whichever has more room, sign in button, log in again, login expired, claude accounts card, sign-in helper, open sign-in page, login code, paste code here if prompted, send the code
screenshots: v2-accounts-signin-helper.png, v2-accounts-tab.png, v2-accounts-button.png, v2-accounts-menu.png, v2-accounts-move-dialog.png
stamp: 082b41bced94
---
# Claude accounts

This server has two Claude accounts: **Main** (your first one) and **claude2** (the second one). You can give them other names in **Settings › Claude accounts** (see below); this page uses the starting names, **Main** and **claude2**, but every place in CodeWorks shows whatever you called them. Each has its own usage limits: its own 5-hour and weekly allowance. Everything else is shared: both accounts read the same rules (CLAUDE.md), the same memory, the same settings and hooks, and the same conversation logs. So a conversation started on one account can carry on on the other, where it left off.

Connectors are the exception. The claude.ai ones (Gmail, Google Drive and the like) belong to each Claude account on claude.ai, so add them to claude2 there too. The local ones (tool servers set up on this server for all projects, or for one project just for you) are kept in each account's own list: the Control page's Connectors card adds and removes them on both accounts together, says whether the two lists match, and has **Copy *name* to claude2** / **Copy *name* to Main** buttons for one that only one account has ([Control page](help:control)). Tool servers shared in a project's .mcp.json are the same for both. The Tools window shows the connector settings of the account the session runs on ([Tools & connectors window](help:tools)).

## How to open it
- **The accounts card:** click **Settings** in the menu bar (or press **G** then **,**) and find **Claude accounts**. Renaming, signing in and the default start account are all there.
- **Starting a session:** **Claude account** in **New session**, **Interview me** and **New project** (only with two accounts, and only for sessions on this server).
- **Switching a running session:** the **Account: Main ▾** button in the row above the Conversation window's message box, and **Move to claude2** in its menu.
- **Seeing the usage:** the fuel gauge in the top bar, and the banner above the message box when an account is nearly out.

## Walkthrough
Everything about the accounts themselves is in one card in **Settings** (click **Settings** in the menu bar, or press **G** then **,**). It has a row for each account and, below them, the choice of where new sessions start.

### Giving an account another name
1. In the card, click the account's name box (**First account** or **Second account**) and type the name you want, up to 24 characters.
2. Click **Save** (or press Enter).

The new name shows everywhere at once: the worksheet tabs, the fuel gauge, the banner, the account choices and buttons, the Control page's Connectors card. Leave the box empty and click **Save** to go back to the starting name. The two accounts can't share a name. Renaming only changes what CodeWorks shows: the account, its login and its folder stay exactly as they were.

### Seeing whether an account is signed in
Each row says **Signed in** (with the plan, for example **Max plan**, when Claude says) or **Not signed in**. CodeWorks checks about once a minute by itself; **Check again** under the rows asks right now, which is handy right after you log in.

### Signing in again with the Sign in button
Logins expire. When one has, click **Sign in** on that account's row. CodeWorks opens a new session on that account, named **sign in · *the account's name***, in the ~ folder, and shows it in its own tab with the **Terminal** window open.
- If the account is signed out, Claude shows its own login screen at once. Follow it in the Terminal window.
- If the account still counts as signed in, CodeWorks types **/login** into the session for you as soon as Claude is ready, so you can log in again.

Finish the login in the Terminal window. Claude Code shows a web address to open and then waits at **Paste code here if prompted >** for the code the sign-in page gives you. While it waits, a yellow bar over the terminal helps with both:
1. **Open sign-in page** opens that web address in a new browser tab. CodeWorks reads it off Claude Code's screen and puts its lines back together (the address is too long for one line), and only ever opens Claude's own sign-in pages (on claude.com, claude.ai or platform.claude.com). If the address isn't on the screen, the bar says "The sign-in address isn't on the screen." instead.
2. Sign in there with that account. The page then shows a code: copy it. Back in CodeWorks, click **Paste** beside the **Login code** box (or click in the box and press Ctrl+V).
3. Click **Send** (or press Enter in the box). CodeWorks types the code into Claude Code's waiting prompt and presses Enter for you, then checks the account a few times over the next half minute. The bar goes and says "Login code sent. Claude Code checks it now; Settings › Claude accounts shows the new login within a few seconds."

![The yellow bar over the sign-in session's terminal: 1, Open sign-in page; 2, the Login code box and Paste; 3, Send](shot:v2-accounts-signin-helper.png)

You can still do it all in the terminal itself: Ctrl+V pastes there too ([Terminal window](help:terminal)). The bar shows only in the sessions the **Sign in** button opens, and only while Claude Code waits for a code. Once the account is signed in and the login prompt has gone, the bar is done with that session: if you go on using it as an ordinary session, the bar never comes back there, even if those words show on its screen again (a wrong code leaves the account signed out, so the bar stays for another try). If something is typed at the prompt already, Send refuses ("Something is already typed at the login prompt. Clear it in the Terminal window (Backspace), then press Send again."), so a code is never added to the end of another. The code is used once and kept nowhere: CodeWorks never writes it to a log, the Timeline, its database or the browser.

While the sign-in session is open CodeWorks looks at the account every 10 seconds, so the row, the start pages and the gauge show the new login without waiting. When you are done, close the sign-in session's tab like any other. Clicking **Sign in** again while one is open just takes you to it.

### Choosing where new sessions start
Under the rows, **New sessions start on** has three choices (it only shows when you have two accounts):
- **Main** (or whatever you called it), the starting choice.
- **claude2** (or its new name).
- **Whichever has more room left.** CodeWorks compares the two accounts' usage: for each it takes the higher of the 5-hour and weekly percentages (just the weekly one when the plan has no 5-hour limit), and picks the account where that number is lower. A tie, or an account with no reading yet, goes to the first account. An account that isn't signed in is never picked.

Under the choices the card says which account that means right now. It sets where a new session begins: **New session**, **Interview me** and **New project** start with that account already ticked, and a session started without naming an account runs on it. You can still pick the other account each time. A session you resume, or move with the Account button, stays on the account it had.

![1: New sessions start on, in Settings › Claude accounts (the names, Sign in and Check again are above it)](shot:v2-accounts-card.png)

### Starting a session on an account
1. Open **New session** (Home › **New session**).
2. Under **Claude account**, pick **Main** or **claude2** (or the names you gave them). An account that isn't signed in is greyed out with "not signed in".
3. Start it as usual.

The same **Claude account** choice is in **Interview me** (under the model) and in **New project** (in "Then start a session in it", after the first message). In all three, the choice starts on the account picked under **New sessions start on** in Settings › Claude accounts (Main to begin with; if the account it points to isn't signed in, the first signed-in one), and it shows only for sessions on this server with two accounts. A session started from a handoff starts on the account the session before it used.

### Resuming on an account
Resuming a session (Resume, Continue last, History) keeps the account it last ran on in CodeWorks, unless you pick one. With two accounts the buttons that bring a conversation back are split buttons:
- Home's **Resume** (on an ended session's row) and each project's **Continue last**: click the button to resume on the account it last ran on, or click the small arrow at its right and pick **Resume on Main** or **Resume on claude2** (greyed out with "not signed in" when that account isn't).
- The **Continue last** in the top bar's Home ribbon is a plain button with a small arrow beside it: the button continues on the account the last conversation you typed in last ran on, the arrow offers **Continue on Main** and **Continue on claude2**.
A session that is already running in CodeWorks is simply opened: there is no account to pick, and the buttons stay plain.

### Moving a session to the other account
When one account is running low on usage, move the session to the other one. It's the same conversation, in the same tab.
1. In the session's **Conversation** window, click or tap **Account: Main ▾** (or **Account: claude2 ▾**) in the row of buttons above the message box, beside **Mode** and **Effort**. It works on a tablet too: everything it has to say is in its menu, not in a hover tip.

   ![1: the Account button, in the row above the message box](shot:v2-accounts-button.png)

2. In the menu that opens, click **Move to claude2** (or **Move to Main**). If it is greyed out, the line under it says why, and you open the menu again once that has passed:
   - "Claude is working: you can move it once Claude is idle."
   - "A helper is running: you can move it once it has finished."
   - "Another change to this session is under way: try again in a moment." (CodeWorks is changing the Mode or Effort, say)
   - "claude2 isn't signed in: sign it in from Settings › Claude accounts first."

   ![2: the menu; the pink box marks Move to claude2](shot:v2-accounts-menu.png)

3. Read the box that opens, then click **Move to claude2** (or **Move to Main**).

   ![3: the question that opens; the pink box marks the Move button](shot:v2-accounts-move-dialog.png)


CodeWorks closes the session and opens the same conversation again on the other account, with the same model, mode, effort, name, Remote Control and [launch parts](help:glossary#launch-part) (a [Coordinator session](help:glossary#coordinator-session) stays one: the box says "It is a Coordinator session: it comes back as one, with the same Opus coordinator you talk to."). It won't move a session while Claude has background work running (a helper, a dev server, a /loop), because that work would stop. It also refuses, without closing anything, if the other account isn't signed in. A session with Remote Control on shows up in the other account's Claude app after the move.

A job in the session's [Up next](help:upnext) window set to go "after the 5-hour limit resets" follows the account the session is on now: it stops waiting for the old account's reset and goes as soon as the session is free, unless the new account has used up its 5-hour limit, and then it waits for that account's reset.

### Carrying on a session that has ended on the other account
When a session has ended or failed (for example because it hit a limit and stopped), its pane shows **Remove tab** and, beside it, **Resume on claude2** (or **Resume on Main** for a session that ran on claude2). It starts the same conversation again on the other account, from the folder it was started in, with the model, mode, effort, Remote Control and launch part values it had (and as a Coordinator session, if it was one). If other sessions are running in that folder, CodeWorks asks first, the same as **Resume** on Home does. The button only shows when you have two accounts and the other one is signed in.

## What each part does

### Where you see which account a session uses
- **Worksheet tabs:** a tab of a session on claude2 ends in **· claude2**, in the tab's own text colour. A tab without it runs on Main. Hovering over the tab also says so.

  ![The pink box marks "· claude2" at the end of a tab of a session running on claude2](shot:v2-accounts-tab.png)
- **Home:** sessions on claude2 have a small **claude2** label beside their project, in Running now and in the sessions list.
- **Conversation window:** the **Account:** button in the row above the message box shows the account this session runs on, and a banner above the box warns when that account is nearly out of usage (see below).

### Seeing how much each account has left
With two accounts the **fuel gauge** in the top bar (the 5-hour and weekly meters) becomes one small block with a row per account, **Main** first and **claude2** under it. Each row has the account's name, a **5h** bar with its percentage and a **Week** bar with its percentage, in the same colours as before: green, amber from 70%, red from 90%. Hover a bar to read when it resets. An account whose plan has no 5-hour limit shows just its **Week** bar. If an account has no numbers yet, its row says **waiting for a reading**, or **not signed in** when it isn't signed in. With only one account the gauge is exactly as it always was.


Where the numbers come from: each account's numbers come from the replies of its own sessions. When an account has had no reading for 10 minutes (for example, because no session is running on it), CodeWorks asks Claude for that account's usage report by itself, which costs nothing. So the numbers arrive within about 15 minutes even if no session is running on that account.

Click the block for the usage report. It shows one column per account, with that account's windows and reset times, and **Refresh** reads both again. **Last 24 h on this machine** and **What drives your usage** appear once, underneath, because they count the whole machine, not one account.

If an account runs past a limit and Claude carries on with your purchased usage credits, the top bar shows a flashing pill for that account, for example **⚠ Main on usage credits · back in 2 h** (and the same for claude2). With two accounts the pill doesn't count tokens, because the usage can't be split by account.

### The warning above the message box
When the account a session runs on is close to a limit, the **Conversation** window shows a banner just above the message box. It only shows for sessions on this server, and only when you have two accounts.
- **Nearly out.** From 90% on, a quiet orange line: "Main is nearly out: 5-hour 93%".
- **Used up.** At 100% a red one: "Main has used up its 5-hour limit (back at 6:20pm). Claude keeps going only on paid usage credits, if you have them turned on." (For the weekly limit it says "weekly limit" and the day too.) Under it is a **Move to claude2** button, which asks the same question as the Account button, and a line showing how much room claude2 has: "claude2: 5-hour 0% · week 0%". The button is greyed out while Claude is working or a helper is running (the Account button's menu says the same in words).
- **Both out.** If the other account is used up too, the banner says so, and when the first of the two is back.
- **Other account not signed in.** The banner says there is nothing to move to yet.

The banner goes away by itself when the limit resets.

### The rows in Settings › Claude accounts
- **Name box** (**First account** / **Second account**): what CodeWorks calls the account, up to 24 characters; **Save** applies it, an empty box with **Save** goes back to the starting name.
- **Signed in** / **Not signed in**: whether the account's login works now, with the plan when Claude says it. **Check again** asks right now.
- **Sign in**: opens a session on that account for logging in again (see above).
- **The sign-in bar** (over the Terminal window of a sign-in session, only while Claude Code waits for a login code): **Open sign-in page**, the **Login code** box with **Paste**, and **Send** (see above).
- **New sessions start on**: **Main**, **claude2** (or the names you gave them) or **Whichever has more room left**, with a line saying which account that means right now.

## Tips and limits
- Click **Sign in** on its row in **Settings › Claude accounts** and finish the login in the Terminal window that opens, with the bar's **Open sign-in page** and **Login code** (see above). CodeWorks checks each account's sign-in at least once a minute, and every 10 seconds while a sign-in session is open. A start on a signed-out claude2 is refused with a message saying so, and nothing is started; the **Sign in** session is the one start allowed on a signed-out account.
- Renaming an account only changes what CodeWorks shows. Its login and its folder stay as they were, and the two accounts can't share a name.
- Both accounts share the rules, memory, settings, hooks and conversation logs. Only the usage limits (and the claude.ai connectors) are separate.
- The nearly-out banner, the account choice and the Account button only appear for sessions on this server, and only when the second account exists.
- A session you resume, or move with the Account button, stays on the account it had; only brand-new sessions follow the default start account.
- Moving a session is refused, without closing anything, while Claude has background work running, or when the other account isn't signed in.

## Related
- [Settings](help:settings)
- [New session](help:new-session)
- [The Home page](help:home)
- [Conversation](help:conversation)
- [The top bar](help:top-bar)
- [Control page](help:control)
- [Up next](help:upnext)
- [Claude account (glossary)](help:glossary#claude-account)
