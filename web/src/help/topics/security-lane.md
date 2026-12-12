---
id: security-lane
title: Security lane: findings about the code Claude writes
kind: feature
feature: security-lane
covers:
  - server/src/features/security-lane/
  - web/src/features/security-lane/
keywords: security, security lane, security check, security review, /security-review, vulnerability, vulnerabilities, injection, SQL injection, cross-site scripting, XSS, eval, innerHTML, pattern check, risky code, first site, student, findings, Security filter, error inbox
stamp: 80a3c2dca1da
---
# Security lane: findings about the code Claude writes

A student ships a first PHP site where a form value goes straight into a database query, and nothing tells them. The Security lane puts a security check where the rest of a project's errors already are: the [Error inbox](help:errors). A finding is a row under the **Security** filter, with the file and line, and the usual buttons: **Fix with Claude**, **Mark fixed**, **Ignore**.

It is a Safety feature: on from the start (**Settings › Features**, under Safety, **Security lane**). Turning it on reaches sessions started after that; turning it off hides the button at once and stops both checks. A weekly pass you turned on is kept but does not run while the lane is off: each Sunday is recorded as skipped in the Repeating jobs window, and it runs again once the lane is back on (delete it there to remove it). The findings already in the Error inbox stay.

## How to use it

There are two checks. Both are free to run; only the second spends any of your Claude allowance, and only when you press its button.

1. **The pattern check** runs by itself. Each time Claude edits or writes a code file in a project (PHP, JavaScript, TypeScript, Python, HTML, Vue or Svelte), CodeWorks reads the whole file from disk and looks for a short list of risky shapes, so a row's line number is the line in the file. A hit becomes a row under **Security**, saying in one plain sentence what the shape is and why it matters. No model is involved and nothing is downloaded; the session is not told, and waits at most one second for CodeWorks. When a risky line is fixed, its row is marked fixed by the next edit of that file. A scan reports at most three hits of one rule, and 20 in all, per file; a row on a line the scan did not reach (because of that cap) stays open, it is never marked fixed by a scan that did not look there.
2. **The Security check button** is in the Error inbox's top row, beside the project menu. Press it and CodeWorks lines a request up in this session's **Up next**: the request starts with `/security-review`, so Claude is asked to run its built-in review on the changes in the project's git branch, then to record each thing it found with the `security_finding_add` tool (a title, a sentence on why, the file and line). The rows appear under **Security**. Not verified: whether a session runs `/security-review` when it arrives typed in from Up next has not been tried in a real session yet; if it does not, the request's words still ask Claude to do the review by hand. The request asks Claude not to change any code; you press **Fix with Claude** on the findings you want fixed.

Next to the buttons a line says what is and isn't running for the project: **Last security check: never** (or when, and how many findings that review recorded in all, across every call it made), **Not a git repository, so branch checks can't run**, and when the pattern check last looked at an edit. A quiet Security list means nothing until you have read that line.

## The weekly deep pass

The **Weekly pass** button in the Error inbox's top row (it shows **off**, **on** or **paused**) sets up a [repeating job](help:repeats) for the project: once a week, on Sunday at 3am, CodeWorks opens a session of its own on the cheaper Sonnet model in plan mode, which runs `/security-review` on the branch and records what it finds under **Security**, as the Security check button does. It is off until you turn it on.

1. Press **Weekly pass**. The dialog shows the exact message a run sends, the schedule, the model, the mode (**Runs in plan mode: it cannot edit files**), the token limit of each run (about 5,000,000 tokens, an estimate), the next three run times and the guards that will not act (for example the fuel stop being off).
2. Press **Turn on weekly pass**. This needs Repeating jobs on (**Settings › Features**) and a git project (a linked worktree or a submodule checkout, whose `.git` is a file, counts as one, as it does for the Security check). Only you can do it, from your browser.
3. To stop it, press **Turn off** in the same dialog, or delete or pause the job in the Repeating jobs window. While the Security lane itself is off, the job is skipped each week (it could not record what it finds).

The button and the dialog are read again each time you open the dialog and whenever the Error inbox changes, so a job that paused itself, ran, or was changed in the Repeating jobs window shows as it is now (Last run, Next runs, and **Resume weekly pass** when it is paused).

It uses your Claude allowance each week, so it carries a smaller token limit (5,000,000) than a repeating job's usual one, and the usual repeating-job guards apply: no more than one run at a time, skipped while the fuel stop is over its ceiling or the account's usage is at or above the job's level, and it never runs in Bypass mode. Because nobody watches a run and it reads code that may be hostile, it runs in plan mode, where Claude cannot edit files; the recording tool works there. The job's message says the `/security-review` command is not on its first line (CodeWorks adds a line before it), so a run does the review by hand when it cannot run the command. A run that is stuck (for example on a question nobody is there to answer) is given up on after three hours and the job pauses itself. Not verified: whether a plan-mode run can read the branch's changes (it may need to ask to run `git diff`) or call the recording tool without a question has not been tried in a real session; if it cannot, the run says so and the job pauses after failed runs.

## What the pattern check looks for

Ten rules, each tested on good and bad samples:

- SQL built by joining a value into the query text, from a request value or any variable (PHP).
- A request value printed without `htmlspecialchars` (PHP).
- `eval` (PHP, JavaScript, Python).
- `unserialize` of request data, and `include` or `require` of a request value (PHP).
- `md5` or `sha1` used on a password.
- `innerHTML` assigned, and `dangerouslySetInnerHTML`.
- A shell command with a variable inside (`shell_exec`, `exec`, `os.system`, and the like).
- A password written into the code as a constant.

It reads the whole of each file Claude edits or writes, one line at a time, so lines you or another tool wrote in that file are checked too. A row names the rule's sentence, the file and the line; it never copies the code into the row. The code around the line is shown only by the Error inbox's own detail view, which hides secrets and shows nothing from config-like files.

## What this does not catch

A clean Security list does not mean the project is secure. It means none of these rules matched in the edits CodeWorks saw, or that Claude's review found nothing it chose to record.

- **Only ten shapes.** A flaw that is not one of them (a missing login check, a wrong permission, a weak reset link, a leaked file, an outdated library) is not seen.
- **One line at a time.** A risky call split over several lines, or built up in steps through other variables, can be missed; a safe use can be flagged (a rule's usual safe wrapper on the same line lets it through, but not every safe way).
- **Only files Claude edits or writes, in a session CodeWorks started after the feature was on.** A file Claude never touches, or one only a session started before edited, is not looked at (when Claude edits a file, the whole file is read, lines you or another tool wrote included); code in `node_modules`, `vendor`, `dist` and similar folders inside the project, minified files and config-like files are skipped on purpose. Helper copies of a project under a `.claude` folder (such as `.claude/worktrees/...`) are not scanned.
- **The review is Claude's.** `/security-review` is a model check on the changes in the git branch; it needs a git repository with changes, can miss things, and its findings are only as good as what Claude chooses to record.
- **The weekly pass is off until you turn it on, and is as limited as the check it runs.** It runs the same `/security-review` once a week; see below.

## What each part does

- **Security filter:** the Error inbox's **Everywhere** menu always has a **Security** choice that shows these rows alone, even while the feature is off (rows already filed stay).
- **Rows:** the same as any other error: the count, **came back** when a fixed finding appears again, and the fixed and ignored tabs.
- **The request in Up next:** fixed words. It tells Claude to give no code, passwords or keys in a finding; CodeWorks refuses a finding whose words look like a key or a password, and records nothing from that call.
- **Only you press the button.** Its call works only from your own browser, signed in, through Apache from one of your devices (on a server, with your Cloudflare Access sign-in); a Claude session's own programs are refused.

## Tips and limits

- Files must be inside the project folder. A finding that names a file outside it, a link, a folder CodeWorks keeps out of the inbox, or a config-like file (`.env`, `config.*`, `settings.*`, `secrets.*`, `credentials.*`, `wp-config.php`, where passwords live) is refused; Claude can record it without the file.
- A request already waiting in Up next is not added twice. If the one there did not send (CodeWorks restarted while typing it, say), the button says so instead: open Up next and press **Try again** on it, since a job that did not send holds the list. A session that is a desk, a test session, has handed off, or whose Claude has stopped is refused with the reason.
- One project holds at most 100 open Security rows. Past that nothing more is recorded (the reply to Claude says how many were not), and the line beside the button says the list is full (it counts the same rows the cap counts, findings without a file included), so one session can't crowd other projects' errors out of the shared inbox. Fix or ignore some to make room.
- Claude may call the recording tool at most 5 times a minute per session.
- The project's check times are kept in CodeWorks' own database, per project, with no finding text. The findings themselves are Error inbox rows and are cleared the way other fixed and ignored errors are, after 30 days.
- Assumption (written down because no one could be asked): the pattern list is kept short on purpose so it does not teach people to ignore the inbox; it grows only when a rule is shown to be right on real projects.

## Related

- [Error inbox window](help:errors)
- [Up next window](help:upnext)
- [Repeating jobs](help:repeats)
- [Security scan](help:security-scan) (the deeper scan with Anthropic's plugin; its findings land under the same Security filter)
- [Settings](help:settings)
