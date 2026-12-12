---
id: autograding
title: Autograding
kind: feature
feature: autograding
covers:
  - server/src/features/autograding/
  - web/src/features/autograding/
keywords: autograding, grading, grade, score, points, practice score, grading.json, tests, teacher tests, feedback, scores.csv, csv, as run on your server, timer, approve tests, plan window, grade tab, assignment, hand in, classroom, mark, clean run
stamp: e08eca1c7626
---
# Autograding

Your teacher can put a list of tests with an assignment: for each one, a command to run, how long it may take and how many points it is worth. **Autograding** runs those tests in your project when you ask (or by itself, if you turn on its timer), and writes down a score and feedback in plain words, such as "2 of 3 tests pass (7 of 10 points): the sort test fails; expected "1 2 3", got "3 2 1"". It is for the evening before a deadline, when you have finished the exercise and cannot tell whether it works.

It gives a **practice score**, not a grade. Every result says "As run on your server", because you control everything on your server. Your teacher re-runs your work to mark it. Nothing is sent anywhere, and no school, teacher or student account is contacted.

Settings › Features has one switch for the whole **Education** group (see [Features and switches](help:features)). Turning it off hides the tab and stops its routes and timer at once; the files already in your project stay.

## How to open it

The **Grade** tab of the [Plan window](help:plan), beside Board, Requirements and the other tabs.

## Walkthrough for a student

1. Get the assignment with [Course kit](help:course-kit). If your teacher included a `grading.json`, it is already at the top of your project. (Otherwise the tab says there is none.)
2. Open the Plan window's **Grade** tab. It lists every test exactly as it will run: its command, the time it may take and its points. Read them. Each test runs in the sandbox: no network, your project read-only, no keyboard input.
3. Click **Approve these tests**. Only tests you approved ever run. CodeWorks keeps its own copy of what you approved, so an edit to `grading.json` (by you, or by Claude) changes nothing until you approve the new version. After such an edit the list is headed **The tests in grading.json now (not approved)**, and a line under it gives the approved copy's number of tests and points: those are the tests that run. The tab lists the files the approval covers, each with its fingerprint and a **View** button. If one of them changes (a test script, a package's scripts, a test runner's settings), the run stops until you approve again, and the tab says which file changed. When `grading.json` has a `files` list, those are your teacher's files and folders only, so editing your own work never stops grading. When it has no list, the files the commands name are covered, and the tab warns that your own work (such as `main.py`) may be one of them.
4. Click **Run now**. CodeWorks first copies your project (the files git tracks, and files git does not ignore) into a temporary folder and runs the tests on that copy, read-only, then takes the copy away (if CodeWorks stops in the middle of a run, it waits for the cancelled run to remove its copy, and a copy still left over from a run that began on this version of CodeWorks or a later one is swept from the temporary folder once it is six hours old). So the result describes exactly the bytes that ran, even if a file changed while the tests were going. The copy leaves out what git ignores (`node_modules`, virtual environments, build output) and `.git`, and a project over 3000 files or 30 MB is refused with a reason. The newest run appears with its score. Open **Show the tests** to see which passed and why a failing one failed. Times on the tab are in your own time zone (your browser's). [Delete project](help:retention) stops a run that is still going (from Run now or the timer) before it removes the project's grading record, so nothing is written back afterwards.
5. Optional: tick **Run them by themselves when my files change**. The timer starts a run only when your files changed since the last run, at most once every 15 minutes (the gap the checkbox's line shows; the tab has no way to change it), never while another run is going, and not when the server is short of memory. It needs a git project. It is off until you turn it on. If a file the approval covers changed, the timer does not run and does not use up one of the five kept runs; the tab shows why instead.
6. Type your name (optional) and click **Download scores.csv** to get a one-row file for your teacher: name, assignment, score, out of, commit, tests hash, date and "as run on". If you hand in with [Course kit](help:course-kit), the newest score goes into the zip too (`score.json` and `score.csv`), with a note whether it was of the work you handed in.

## What a teacher puts in `grading.json`

```
{ "schema": 1, "title": "Sorting",
  "files": ["tests/"],
  "tests": [
    { "title": "the program runs", "command": ["python3", "main.py"], "timeout": 10, "points": 2 },
    { "title": "sorts 3 2 1", "kind": "output", "command": ["python3", "main.py", "3", "2", "1"],
      "expect": "1 2 3", "match": "exact", "points": 3 } ] }
```

- `files` (recommended) lists the teacher's files and folders the approval covers. A folder is fingerprinted whole, links are refused, at most 50 entries, 500 files and 5 MB. Put the tests there, and leave the student's own work out.
- **A command is a list of words, not a shell line.** Each word is passed on as plain text, so a pipe, a redirect or `$(...)` in a word does nothing. A teacher who needs one puts it in a small script and names the script (`["sh", "tests/run.sh"]`).
- `kind` is `"command"` (the default: exit code 0 passes) or `"output"` (exit code 0 and the output has to match `expect`: `"included"` is the default, `"exact"` ignores line ends and trailing space, `"regex"` is a pattern, looked for in the first 16,384 characters of the output and, when the output is longer, in its last 16,384, where a test runner prints its summary; a pattern with `^` or `$` is tried only on the whole lines in those parts, so it never matches a line cut in two, and can't match inside one line longer than 16,384 characters). A pattern that visibly repeats a part that repeats (like `(a+)+`) is refused up front; any other pattern runs in a separate thread with a one-second limit, and a test whose pattern takes longer fails with "the pattern took too long".
- `timeout` is 1 to 120 seconds (30 if left out), `points` 0 to 100, at most 40 tests, at most 20 minutes of time limits in all. A test cannot read input.
- A test that runs past its time limit is stopped and counts as failed. A test that could not be started at all (the sandbox could not start) did not run: then the run has no score, and says so, rather than showing a low one.
- Pytest and other test runners are just commands that return 0 or not. The language has to be installed on the server.

## What the score proves, and what it does not

**It shows** that CodeWorks ran the approved commands in the sandbox, on a copy of your project, on this server, at that time, on that commit, and read each exit code (and the output, for an output test). No page, file or setting in CodeWorks takes a score from anyone: the score is the result of a run. The record is kept in CodeWorks' own state, outside your project. The files `.codeworks/grade/result.json` and `feedback.md` in your project are copies for you and Claude to read, and the scores file is made from CodeWorks' record, never from those copies. **Check the copy in my project** says whether a copy was edited (its fingerprint, `resultHash`, shows the copy is intact; it is not a proof of anything).

**It does not protect against anything running as your user.** CodeWorks' own files belong to the same user as your Claude sessions and your programs, so anything of yours, a Claude session included, can change them. That is why this is a practice score and nothing more:

- You approve the tests yourself, so you could approve changed ones. The score file shows the fingerprint of `grading.json` and of the covered files, so a teacher can compare them with the real tests.
- Student code that the tests import or run can always make a test pass (it can print the expected text, or skip the work). Claude can also read the tests and write code that passes them without solving the task. Hidden tests only help on the teacher's side.
- A score on work that was not saved in git is marked so: the commit does not describe the files that ran.

**So a mark needs a clean run on the teacher's side**: the teacher takes your hand-in, runs the same tests on a machine they control, and marks that. That teacher-side run is not built in CodeWorks yet (it needs the sandbox for running a stranger's code, and a way to collect many hand-ins). Never call a score from this tab a grade.

## Assumptions (until the professor's answers are in)

Chosen to be careful. Each lives in one place in the code (`server/src/features/autograding/assumptions.ts`), so an answer can change it in one edit.

- **Assumption: a student's score is a practice score.** The words "As run on your server. This is a practice score, not a grade" go on every result.
- **Assumption: the timer is off** until a student turns it on. Its gap is 15 minutes; the server would take one down to 5 minutes, but the tab has no setting for it.
- **Assumption: points only.** No letters, percentages, late rules or curve; the teacher decides those.
- **Assumption: the name in the scores file is whatever the student types**, or nothing. There is no roster and no account, and nothing here claims to meet a school's privacy rules.
- **Assumption: no hidden tests on the student's server.** A test the student cannot read would have to be kept on the server where the student has full control.
- **Assumption: only the newest five runs are kept.** It is not a gradebook: no marks across students and no history.

## Tips and limits

- The approval is fingerprinted from the same files the copy holds, so files git ignores (such as `tests/__pycache__`) and empty folders never stop a run. A listed file or folder the copy can't hold (one git ignores, an empty folder, or outside git a folder holding only `node_modules`) is covered as missing, both when you approve and when the tests run, so it never blocks a run either; the tests can't use it, since it is not in the copy. A file with more than one hard link is refused.
- Files git ignores are not in the copy the tests run on, so a test that needs `node_modules` or a virtual environment must be run by a command that installs or finds it itself (there is no network, so that is limited).
- Needs the sandbox (bubblewrap) on the server. Without it nothing is approved or run, so a score never comes from an unconfined command.
- A failing test is your score, not an error. Only a test that could not be started, or a program that is not installed, goes to the [Error inbox](help:errors).
- Not part of this: a gradebook, collecting a class's results, the teacher-side clean run, and sending grades to a school's course site. They need the professor's answers first.

## Related

- [Course kit](help:course-kit)
- [Plan window](help:plan)
- [Done gate](help:done-gate)
- [Features and switches](help:features)
