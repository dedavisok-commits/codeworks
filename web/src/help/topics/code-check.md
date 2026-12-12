---
id: code-check
title: Free-licence code check: scan a project with Opengrep
kind: feature
feature: code-check
covers:
  - server/src/features/code-check/
  - web/src/features/code-check/
keywords: code check, code scan, opengrep, semgrep, static analysis, scanner, free licence, free license, LGPL, security rules, SQL injection, XSS, eval, innerHTML, error inbox, Security filter, no tokens
stamp: f799192e50ec
---
# Free-licence code check: scan a project with Opengrep

A student ships a first PHP site where a form value goes straight into a database query, or a page prints `$_GET['name']` without escaping, and nothing tells them. The **Code check** button in the [Error inbox](help:errors) scans the project's code for a short list of risky shapes and files each match as a row under **Security**, with the file, the line and one plain sentence. The usual buttons work on it: **Fix with Claude**, **Mark fixed**, **Ignore**.

It costs no tokens: no model is involved until you press **Fix with Claude** on a finding. It uses [Opengrep](help:glossary#opengrep), a free program under the LGPL-2.1 licence (a fork of Semgrep), with rules CodeWorks wrote itself. Semgrep's own rules can't be shipped under their licence, so none of them is used or copied.

It is a Safety feature: on from the start (**Settings › Features**, under Safety, **Free-licence code check**). Turning it off hides the button at once; the findings already in the Error inbox stay. **This is not legal or professional security advice**: it is a quick, repeatable check that gives the same answer for every student.

## How to use it

1. Open the Error inbox. The **Code check** button is in the top row, beside the project menu.
2. Press it. CodeWorks starts a scan of the project of this worksheet's session and the button shows **Checking…**; the window asks for the result every couple of seconds, so a long scan (up to three minutes) never ties up one request. Only one scan runs on the server at a time: pressing for the same project joins it, and another project's button says which scan it is waiting for. Turning the feature off stops a scan that is running, and nothing from it is filed.
3. The line beside the button says what the scan came to, for example "12 rules ran on 40 files; 2 findings". Only a complete scan with nothing found adds "That means none of these rules matched, not that the code is secure." A scan that was not complete is shown in the warning colour, never as a success. Open the **Security** choice in the **Everywhere** menu to see the findings.
4. A finding that a later complete scan no longer makes is marked fixed with the scan; one you fixed by hand disappears from the open list that way.

## What it checks

Twelve rules, written from scratch, for PHP, JavaScript, TypeScript and Python:

- SQL built by joining a visitor's value into the query (PHP), request input printed without `htmlspecialchars` (PHP), a file included by a request value (PHP), `unserialize` of request data (PHP).
- `eval` (PHP, JavaScript, TypeScript), `innerHTML` assigned from a variable, `dangerouslySetInnerHTML`.
- A shell command built from a variable (JavaScript, TypeScript, Python).
- `md5` or `sha1` used on a password, and a password written into the code as a constant (PHP).

The generic rule for `dangerouslySetInnerHTML` looks at plain text, so it can also match a comment or a file in another language. Each finding's sentence says why it matters. The words come from CodeWorks' own table, never from the scanner's output.

## What this does not catch

A scan with no findings says **none of these rules matched**, which is not the same as "secure". Twelve rules find little: a missing login check, a wrong permission, an outdated library or a leaked file is not seen, and a risky call built up over several lines can be missed. Opengrep's free analysis follows values only partly across functions.

- **"Not checked" is never "clean".** When the scan could not run (Opengrep is not installed, the sandbox could not start, it took longer than three minutes, its answer could not be read), the line says "nothing was checked" and the button's result is not a pass. When Opengrep reported errors, or the project has more files than one scan reads (1,500 files, or file names that together would make the command line too long for the system), or some folders are more than 12 levels deep (their files are not read), or a match was outside the project, the scan is **partial** and says what was left out; nothing is marked fixed from a partial scan.
- **Only code files.** `node_modules`, `vendor`, `dist` and similar folders, minified files, files over 1 MB, config-like files (`.env`, `config.*`, `settings.*`, `secrets.*`), links, and anything under `.claude` or `.codeworks` are never handed to the scanner.
- **Only the first 50 matches of a scan are recorded**, and a project holds at most 100 open Security rows (shared with the [Security lane](help:security-lane)); the line says how many more were not recorded.

- **It overlaps with the Security lane.** Both put rows under **Security**, and a few shapes (`eval`, `innerHTML`, a shell command from a variable, SQL joined from a value) are looked for by both, so the same risk can show twice: once from the Security lane's pattern check on an edit (its row says "pattern check"), once from this scan. Mark either fixed; each is marked fixed again by its own next check when the line is gone.

## How it runs, and what it needs

- Opengrep must be on the server. The installer's **Extras** option puts a pinned release in place (checksum checked), and CodeWorks never downloads it while it runs. **Not yet pinned in this build:** no release has been looked at and recorded here, so the installer step installs nothing and the button says Opengrep is not installed until a person fills in the pin.
- The scan runs through CodeWorks' sandboxed command runner: bubblewrap is required (without it nothing runs), there is no network, the project is read-only, the environment holds no keys, and there is a time limit and a cap on output; the scanner's own error messages are dropped so only its findings are read. Nothing the scanner prints reaches a Claude session.
- Only you can start it: the button's call works only from your own browser, signed in, through Apache from one of your devices (on a server, with your Cloudflare Access sign-in); a Claude session's own programs are refused.
- Assumption (written down because no one could be asked): the rules and the way Opengrep is called have not been tried against a real Opengrep yet, because none is installed. If a rule or an option is wrong, the scan ends with Opengrep's error or an unreadable answer and says **nothing was checked**.

## Related

- [Error inbox window](help:errors)
- [Security lane](help:security-lane)
- [Settings](help:settings)
