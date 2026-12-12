---
id: security-scan
title: Security scan: Anthropic's Claude Security plugin, on demand
kind: feature
feature: security-scan
covers:
  - server/src/features/security-scan/
  - web/src/features/security-scan/
keywords: security scan, claude security, claude-security, plugin, security, vulnerability, vulnerabilities, scan the branch, scan the repository, whole repository, report, CLAUDE-SECURITY, findings, patch, patch draft, fuel stop, usage, Up next, Security filter, error inbox
stamp: a2425daf11a0
---
# Security scan: Anthropic's Claude Security plugin, on demand

Before you hand someone a finished site, you want more than a short list of risky lines. Anthropic's Claude Security plugin does a deeper scan: it maps the code, hunts for weak spots and has a second agent check each finding. **Security scan** is a button on each project's row on [Home](help:home) that starts that scan for you, reads the report the plugin writes, and turns the findings you pick into patch drafts. CodeWorks makes no model call of its own and installs nothing; the scan is the plugin's, run in a session on your own Claude account.

It is a Safety feature: on from the start (**Settings › Features**, under Safety, **Security scan**). It needs the plugin, which you add yourself first.

## Before the first scan: turn the plugin on for the project

The plugin comes through the [Mods window](help:mods) like any other mod: **Find more**, search for `claude-security`, **Install**. CodeWorks downloads one exact version, checks it and has it reviewed; you then turn it on for the project. It needs Python 3.9 or later on the server and, to scan the changes on a branch, git. Until it is on for the project the dialog says so and **Start the scan** stays greyed.

Not verified: this has not been tried with the real plugin yet. Whether the plugin passes CodeWorks' check, whether its `/claude-security` command works when the plugin is loaded this way, and what it prints in an empty project are open until someone runs it. If the check refuses it, it stays off: there is no way round the check.

## How to use it

1. On **Home**, press **Security scan** on the project's row.
2. Choose **what to scan**: the changes on this branch (the cheaper choice and the default) or the whole repository. A scan of the changes reads committed code only and needs commits the base branch does not have; when there are none, the dialog says so and offers the whole repository. When there is no base branch at all (no origin default branch, no `main` or `master`), it says there is nothing to compare with and offers the whole repository too. Work you have not committed is not scanned.
3. Choose an **effort**: low (the default and cheapest), medium or high.
4. Read the usage line and the cost warning, then press **Start the scan**. CodeWorks starts a new session in the project, in manual mode (every command asks you; you can pick auto instead, and the dialog warns in one line that commands then run without asking, over code the scan treats as untrusted), and lines one job up in its Up next: `/claude-security scan my branch at low`, or the whole-repository wording. The plugin asks which option to use and shows each option's cost; that question is yours to answer in that session, and CodeWorks never answers it.
5. When the scan has finished, come back to the dialog, pick the report and press **Read the results**. The findings are listed and filed in the [Error inbox](help:errors) under **Security**, with the file and line when the report names one inside the project. If the Security list is full, new findings are not filed, and the dialog says how many were not; it names the Error inbox only when some were filed. That is the one list of findings; use **Fix with Claude**, **Mark fixed** and **Ignore** there as for any error.
6. To ask for patches, tick findings in the dialog (up to ten at a time), pick the session to send them to and press **Ask the plugin for patches**. Each tick becomes one job in that session's [Up next](help:upnext): `/claude-security suggest a patch for finding F3 in CLAUDE-SECURITY-...`. The plugin writes each patch as a file; you read it and apply it yourself. Nothing is applied for you.

## What it costs

The plugin's own page says a scan may take a while, may use a significant number of tokens and needs the session left open. It gives no figure, so none is quoted here. The dialog shows your account's 5-hour usage before you start. If you have set a ceiling with the [fuel stop](help:fuel-stop), a start is refused while the ceiling is reached, and the jobs wait in Up next under the fuel stop's hold. Otherwise the button warns and never blocks.

## What this does not catch

**No findings does not mean the code is safe.** Scans are not exact: they can miss real problems, and they can report things that are not problems.

- A scan of the changes sees only committed changes since the branch left its base. Uncommitted work, and code outside the changes, is not looked at.
- The report is only as good as the plugin's run. A scan that was stopped early, or at low effort, looks at less.
- A report is for the version of the code it was made at. When the project has moved on, the dialog says the report is for an older version.
- Everything in a report is written by a program that read your code, so a finding's words are treated as data: they are shown as plain text, secrets in them are hidden, and they are never copied into a job. A job holds only a finding's number and the report folder's name, both checked against fixed patterns.

## What each part does

- **Security scan button:** on each project's row on Home, while the feature is on. It opens the dialog; nothing is started until you press **Start the scan**.
- **Start the scan:** only you can press it (a Claude session's own programs are refused), so a session cannot start a costly scan for itself. A session can still run the plugin's command by hand.
- **Read the results:** lists the report's findings and files them under Security. When the findings file can't be read (it is missing, could not be opened, or none of its lines could be read), the report is shown as plain text instead. A findings file that reads fine but holds no finding (a clean scan) says **The report lists no findings** and shows the report's text below it.
- **Ask the plugin for patches:** one Up next job per ticked finding, in the session you pick, which must be running in this project. A finding whose patch job is already waiting there is not added twice; if that job did not send, the dialog says so: press **Try again** on it in Up next.
- **Last scan:** CodeWorks keeps, per project, when the last scan started, how far it went, and which report was last read. It keeps no finding text. The reports stay in the project folder, in `CLAUDE-SECURITY-...` folders that carry their own `.gitignore`.

## Tips and limits

- At most 20 report folders are listed, and a report is read up to 2 MB, 5000 lines and 500 findings. A findings file bigger than 2 MB is read up to its first 2 MB (the last whole line), and the dialog says there are more than are listed. The plain-text report shown when no finding is listed is read only when it is 512 KB or less, and shows its first 6000 characters.
- Findings share the Security list's cap of 100 open rows per project; past it nothing more is filed and the dialog says how many were not.
- The branch is compared with `origin`'s default branch when there is one, otherwise `main` or `master`.
- Assumption (written down because no one could be asked): the plugin's findings file has one JSON object per line, and a finding's number looks like `F3`. Field names are read defensively (several likely names for each), and a finding without a usable number can be listed but not picked.
- Assumption: the plugin is the mod named `claude-security` that came from Anthropic's official plugins repository (`anthropics/claude-plugins-official`, folder `plugins/claude-security`; the real place is not confirmed, and it is one constant to change). A mod of that name from anywhere else, or one that is refused, does not count.
- A second Start while the last scan's session is still running with its scan job not yet sent is refused, and the dialog offers **Start another anyway**.
- **Fix with Claude** on a row the scan filed types the same fixed patch request as the dialog's pick (the finding's number and report folder), never the finding's own words. A row without a number keeps the ordinary Fix with Claude, which quotes the words as data.

## Related

- [Security lane](help:security-lane)
- [Error inbox window](help:errors)
- [Mods window](help:mods)
- [Up next window](help:upnext)
- [Hard fuel stop](help:fuel-stop)
