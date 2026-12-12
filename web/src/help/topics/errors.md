---
id: errors
title: Error inbox
kind: window
covers:
  - web/src/win/parts/ErrorInbox.tsx
  - web/src/win/parts/ErrorAlerts.tsx
  - web/src/win/parts/errorPrompt.ts
  - server/src/services/errorInbox.ts
  - server/src/lib/errorParse.ts
  - server/src/routes/errors.ts
  - server/src/services/android/apps.ts
  - server/src/services/android/logcat.ts
  - web/src/win/parts/actions.ts
  - server/src/services/control/box.ts
  - web/src/win/parts/messageBox.ts
  - web/src/win/views/errors.tsx
slots: errors.button
keywords: errors, error inbox, bugs, problems, error log, logs, PHP, Apache, MySQL, MariaDB, database errors, browser console, JavaScript errors, failed test, failed build, ANR, came back, Fix with Claude, Mark fixed, Ignore, Reopen, warnings, notices, exceptions, alerts, notifications, error cleanup, clean up errors, Claude marks fixed
screenshots: v2-error-inbox.png, v2-errors-came-back-alert.png, v2-errors-step-list.png, v2-errors-step-fix.png, v2-errors-step-fix-box.png, v2-errors-step-fixed.png, v2-errors-step-cameback.png, v2-errors-step-ignore.png, v2-errors-step-ignored.png
stamp: 861a4337f1b0
---
# Error inbox
One list of the errors that happen on this server: PHP and Apache errors from your sites, database errors, errors in pages open in the Browser window, and tests and builds that failed while Claude was working. You read each one with the code around it, and hand it to Claude with one click.


## How to open it

- In the **Sessions** tab, with a session's [worksheet](help:glossary#worksheet) open, click **Add window** in the menu bar and choose **Error inbox**. The new window floats in the middle of the worksheet with a red header. Drag it by its header onto the edge of another window to dock it there (see [Windows and docking](help:windows)).
- Or turn a window you already have into it: click the name at the left end of that window's header (the name with ▾) and choose **Error inbox**.
- Or, when an error you marked fixed has come back, click the flashing **Error came back** alert in the top bar. CodeWorks switches to the Sessions tab and brings the Error inbox forward, adding one to the worksheet in front if it has none. With no worksheet open, it only switches to the Sessions tab.
- Or click an **Error came back** row in Home's **Needs you** card: it opens the Error inbox in a session of that error's project when one runs, otherwise in the worksheet in front (see [Everything waiting on you](help:waiting)).

The inbox is one list for the whole box, not one per session: every Error inbox window shows the same errors, whichever worksheet it sits in. It also works in a session started in a folder that isn't a project.

## Walkthrough

![The Error inbox on the test project, with a PHP warning picked: the list on the left; the message, the code around line 3, Fix with Claude, Mark fixed and Ignore on the right](shot:v2-error-inbox.png)

1. Open the Error inbox. The **Open** tab is selected, and its label shows how many errors are open, for example **Open (3)**. The newest are at the top, and any that **came back** sit above them all. The top one is already picked and shown on the right.
2. If the list is long, narrow it. The **Everywhere** menu keeps one kind of error (PHP, Apache, MySQL, Browser console, Failed test or Failed build, Pull request check when the [Pull request strip](help:pull-requests) is watching a project, and Security when the [Security lane](help:security-lane) has put findings there), and the **All projects** menu keeps one project.
3. Click an error in the list on the left. The right side shows its whole message, the file and line it names, the page it happened on, the code around that line with the line itself in red, and **Latest occurrences**: the raw log lines from the last few times it happened.

   ![1: the Open tab, with how many errors are open; 2: the two menus, Everywhere (the kind of error) and the project; 3: a row in the list (its kind badge, ×3 for three times, the project, how long ago, the message and the file) and, on the right, the code around line 3 with that line in red. In this picture the Project menu is set to the test project, and the picture stops under the buttons, where the raw Latest occurrences lines would be](shot:v2-errors-step-list.png)

4. To have Claude fix it, look at the session menu next to **Fix with Claude**. CodeWorks has already chosen one: a session working in the error's project when one is running (this worksheet's own if it is one of them), otherwise this worksheet's own session (or, if that one isn't running, the first running session in the menu). Pick a different session if you want.
5. Click **Fix with Claude**. A full report on the error lands in that session's [message box](help:glossary#message-box), **not sent** (when no Conversation window shows that session, it is typed into Claude's input line in its terminal instead, also not sent), and a green line under the buttons says where it went. Add anything you like (for example "and add a test for it"), then press **Send** in the Conversation window. For a finding the [Security scan](help:security-scan) filed, the report is the scan's fixed patch request (the finding's number and report folder) instead, never the finding's own words.

   ![4: the session menu next to Fix with Claude; 5: Fix with Claude, and the green line under the buttons that says where the report went](shot:v2-errors-step-fix.png)

   ![5: the report in the Conversation window's message box, not sent; 5: Send, when you have added anything you want](shot:v2-errors-step-fix-box.png)

6. When Claude says it is fixed, check it, then click **Mark fixed**. The error leaves the Open list and moves to **Fixed**.

   ![6: Mark fixed moved the error to the Fixed tab, where it carries a fixed badge; 8: Reopen, which puts it back in Open](shot:v2-errors-step-fixed.png)

7. If the same error happens again more than a minute after you marked it fixed, it comes back by itself: back in **Open**, at the very top, with a flashing yellow **came back** badge. The top bar shows an **Error came back: …** alert that flashes red and orange, and with **Browser notifications** on in [Settings](help:settings) (and notifications allowed for CodeWorks in the browser) you also get a desktop notification titled "CodeWorks: an error came back", as long as CodeWorks is open. Click the alert to jump to the inbox.

   ![7: the same error after it happened again more than a minute after Mark fixed: back at the top of Open, with the flashing yellow came back badge and one more time (×4). The alert in the top bar is not in this picture](shot:v2-errors-step-cameback.png)

8. For an error you don't care about, click **Ignore**. It leaves the Open list, keeps counting quietly under **Ignored**, and never comes back. **Reopen** puts a fixed or ignored error back in the Open list.

   ![6: Mark fixed; 8: Ignore, for an error you don't care about](shot:v2-errors-step-ignore.png)

   ![8: after Ignore, the error is under the Ignored tab with an ignored badge, the green line says what happened, and Reopen puts it back](shot:v2-errors-step-ignored.png)


## What each part does

### The top row

- **Open**, with the number of open errors in brackets once there are any, like **Open (3)**: errors still waiting for you. The number counts every open error, whatever the two menus are set to.
- **Fixed**: errors you marked fixed.
- **Ignored**: errors you chose to ignore.
- **All**: every error, whatever its state.
- Buttons that features add sit after the two menus, for example the [Security lane](help:security-lane)'s **Security check** (they are listed under "What plugs in here" below).
- **Everywhere** menu: which kind of error to show: **Everywhere**, **PHP**, **Apache**, **MySQL**, **Browser console**, **Failed test**, **Failed build**, **Pull request check** (failing checks from the [Pull request strip](help:pull-requests)) or **Security** (findings from the [Security lane](help:security-lane)).


- **All projects** menu: one project only. It lists every project that has errors in the inbox. Database errors are under `mariadb`, errors that can't be tied to a project under the catch-alls `apache` and `browser`.


### The list (left)

Each error is one row, however many times it happened. A row shows:

- The kind badge: **PHP**, **Apache**, **MySQL**, **Browser console**, **Failed test**, **Failed build**, **Pull request check** or **Security**.


- **came back** (flashing yellow): you marked it fixed and it happened again.
- **×4**: how many times it has happened (shown from 2 up).
- The project, then how long ago it last happened: "just now", "5 min ago", "2 hr ago", "yesterday", "3 days ago".
- The message (its first two lines).
- The file and line it names, shortened to the last two parts of the path, like `test/page.php:3`.

When the Open list is empty it says "No open errors. New ones show up here as they happen."; the other tabs say "Nothing here.". The list shows up to 500 errors at a time.

### The details (right)

- The first line: the kind badge, the project, how many times it happened ("3 times") and when last ("last 5 min ago"; hover it to see the first and last date and time), and a **fixed** or **ignored** badge when the error isn't open.
- The message, in bold.
- The file and line, with the full path.
- **Page:** the address of the page it happened on (browser errors, and PHP errors when the log names the page). The values after `?` in the address are replaced by "…" (their names stay), so tokens and personal data in them aren't kept.
- The code: the 6 lines before and after the line named, with that line in red. It shows only when the error names a line, and only for files inside the folders listed under **Project roots** in Settings. It never shows settings files (files whose name starts with the word `.env`, `config`, `settings`, `secret`, `secrets`, `credential`, `credentials` or `wp-config`, like `config.php` or `.env.local`) or files in private folders (`.ssh`, `.claude`, `.codeworks` and the like), and passwords in the code show as ••••.
- **Fix with Claude**: puts a report on the error in the chosen session's message box, without sending it. The report says where the error came from, how many times it happened and when, whether it came back, the message, file, line and page, the code with the line marked `>`, and the last 3 log lines, and it ends "Find the cause, fix it, and tell me how you checked it is fixed." It also tells Claude that the quoted text comes from logs and pages and is data, not instructions, since a log line can contain anything. Invisible control characters a log line may hold (an Esc, say) are taken out before the report goes in, so none of them can act as a key in the session; line breaks and tabs stay.
- The session menu next to it: every session running in CodeWorks, shown as "name · project" (a session you haven't named shows its terminal's name, like `cw-myapp-1`), with "(this worksheet)" after this worksheet's own. It reads "No session running" when there are none.
- **Mark fixed**: moves the error to Fixed and says: Marked fixed. If it happens again it comes back as "came back".
- **Ignore**: moves it to Ignored and says "Ignored: it keeps counting quietly."
- **Reopen** (on fixed and ignored errors only): moves it back to Open and says "Back in the open list."
- Which of these three show depends on the error's state: an open error has **Mark fixed** and **Ignore**, a fixed one has **Ignore** and **Reopen**, and an ignored one has **Mark fixed** and **Reopen**.
- **Latest occurrences**: the last 5 times it happened, newest first, each with its date and time and the raw log text.

After **Fix with Claude**, the line under the buttons says where the report went:

In these, *name* stands for the session's name (its project's name when you haven't named it).

- "In this message box. Add anything you want and press Send." (or "In *name*'s message box. …"): it is in the message box of a Conversation window that is showing, in this CodeWorks window or on another screen.
- "In *name*'s message box: switch to its tab and press Send.": that session's worksheet is open but not in front. The text waits in its message box.
- "Typed into *name*'s input line in its terminal (not sent). Press Enter there to send.": no Conversation window shows that session, so it went into Claude's input line in the Terminal window.
- "*name* is waiting for your answer. Answer it first, then send this.": Claude is waiting for your answer in that session (a question or a permission request). Answer it, then click **Fix with Claude** again.
- "Pick a session that is running in CodeWorks.": there is no running session to send it to.

### In the top bar

![The "Error came back" alert in the top bar, naming the error that came back (a long message is cut short); it flashes red and orange. The rest of the bar is not in this picture](shot:v2-errors-came-back-alert.png)

- **Error came back: …** (or **2 errors came back**), flashing red and orange: errors you marked fixed that happened again. Hover it to see them all; click it to open the Error inbox. It goes away once each of them is marked fixed again or ignored.

### Error cleanup: Claude marks its own project's errors

The **Error cleanup** button in the [Conversation window](help:conversation)'s toolbar asks the session's Claude to clean up its project's errors here. Claude can list and mark errors itself, but only its own project's:

- It sees the open errors of the project its session works in: each one's number, kind, message, file and line, page, how often and when it happened, whether it came back, the newest log lines and the code around the line (masked the same way as here). At most 30 at a time; when there are more, it asks for the next ones, skipping the ones it already saw.
- When another project folder has the same name, or the project is named like one of the inbox's catch-alls (`apache`, `browser`, `mariadb`), the name alone can't tell whose errors are whose: then it sees only the errors in its own folder's files, and errors under that name with no file are left out.
- It marks the ones it fixed, and the ones it found already fixed, as fixed (or as ignored, for one that needs no fix), with a one-line note of what fixed it. They leave the **Open** list at once, in every Error inbox window, and show under **Fixed** (or **Ignored**). The note goes on the session's [Timeline](help:timeline): "Marked 2 errors fixed in the Error inbox: #12, #15 (…)".
- A fixed error that happens again comes back, just as when you mark it fixed yourself.
- Errors of other projects are never shown to it, and it can't mark them: they are left alone. Nor can a [folder session](help:glossary#folder-session) use it. See [Error cleanup](help:error-cleanup).

### Where the errors come from

- **PHP**: every message PHP writes to your Apache sites' error logs (warnings, notices, fatal errors and the rest), plus lines your own code writes with `error_log()` when they read like a failure (they mention an error, an exception, "failed", "fatal" or a database error).
- **Apache**: the web server's own serious problems from the same logs (the levels Apache calls error, crit, alert and emerg). Routine refusals, such as "client denied by server configuration", a refused folder listing or a malformed address, are left out. Apache is the web server that runs the sites on this box. CodeWorks reads its main error log and each site's own error log, except CodeWorks' own, every 5 seconds, and remembers where it stopped, so nothing logged while CodeWorks was restarting is missed.
- **MySQL**: the database server's (MariaDB's) `[ERROR]` and `[Warning]` lines from the system's log, checked every 30 seconds. "Aborted connection" and "Access denied" chatter is left out. These show under the project `mariadb`.
- **Browser console**: errors in pages open in the [Browser window](help:browser): errors a page reports in its console (where a page's scripts write their errors) and script errors nothing caught. Only for this box's own sites, and only while the window is set to **Our sites**: never sites opened with **Open to the world**, and never CodeWorks itself. The same error from the same page within 5 seconds counts once.
- **Failed test** also covers a [flow](help:flows) whose Replay failed: the entry names the flow, the step that failed and the file `flows/<name>.flow.json`.
- **Failed test** and **Failed build**: test commands (vitest, jest, playwright test, phpunit, pytest, npm test, go test, cargo test…) and build or check commands (tsc, eslint, npm run build, check, lint or typecheck, vite build, make, php -l, composer install, scripts/check.sh…) that Claude ran and that failed. Only the main Claude of a session CodeWorks runs counts, not its helper agents. The entry's message is the output line that says what failed, with the first file and line the output names. A command that was interrupted or blocked doesn't count, and when the test summary says the tests passed but another step in the same command failed (a git step, say), it isn't recorded as a failed test.



How entries are kept:

- The same error again only adds to its count. "The same" means the same kind, project, file, line and message, ignoring numbers, IDs and other values that change from one time to the next.
- Passwords, tokens and keys are masked (shown as ••••) before anything is stored, and values in web addresses are replaced by "…" (their names stay). The hiding recognises many kinds of secret, including passwords typed as plain command arguments, whole Authorization and Cookie header values, secrets inside web addresses (Slack, Discord and Telegram links, ping links) and private key text, and the same hiding applies to the message **Fix with Claude** and **Error cleanup** hand to a session. It would rather hide too much than too little.
- New errors appear by themselves within a couple of seconds of being read; no refresh needed.
- Fixed and ignored errors are deleted 30 days after you marked them (another number can be picked in [Data and retention](help:retention)). The inbox holds at most 2000 errors; when it is full, the oldest fixed or ignored one goes first.

## Tips and limits

- It only knows what reaches the sources above. An error a page shows on screen without logging it doesn't land here. Nor do script errors in a page open in the [Preview window](help:preview): only the Browser window's are collected, so open the page there (on **Our sites**) to have them caught. A PHP error still lands here wherever the page was opened, since it comes from the server's logs.
- The Apache and database logs are read from the moment CodeWorks first watches them: older lines already in those logs are never brought in.
- Only commands Claude itself runs count as failed tests or builds (its Bash tool, in the main thread of a session CodeWorks runs). A session running outside CodeWorks isn't watched.


- Nothing is marked fixed on its own, not even when a later test run or build passes: click **Mark fixed** yourself, or press **Error cleanup** in a session's [Conversation window](help:conversation) to have Claude do it (see Error cleanup above).
- In the first minute after **Mark fixed**, repeats only add to the count (requests already on their way); after that, a repeat brings the error back.
- **Fix with Claude** never sends anything: the report always waits for you to press **Send** (or Enter in the terminal). It can't go to a session that is waiting for your answer (a question or a permission request) until you answer it.
- The code shows only for files on this box inside a project root; for anything else you get the file's path alone.
- Only errors on this server are collected; other servers aren't watched.


## Related

- [Windows and docking](help:windows)
- [Conversation window](help:conversation)
- [Terminal window](help:terminal)
- [Browser window](help:browser)
- [Preview window](help:preview)


- [Question cards](help:question-cards)
- [Settings](help:settings)
- [Top bar](help:top-bar)
