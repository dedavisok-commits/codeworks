---
id: course-kit
title: Course kit
kind: feature
feature: course-kit
covers:
  - server/src/features/course-kit/
  - web/src/features/course-kit/
keywords: skill lab, check my skill, held-back cases, skill score, freeze, evals, course skills, course, course kit, assignment, get assignment, hand in, hand-in, teacher, student, class, starter code, tests, course.json, assignment.json, done.md, skills, git bundle, zip, new version, update, classroom, grading, points, due date
stamp: f53b6ca4d41e
---
# Course kit

A course is an ordinary git repository (a folder of files kept under git) that a teacher keeps, with one folder per assignment. **Get an assignment** in [New project](help:new-project) turns one of those folders into a project: the starter code, the tests, the assignment's rules for Claude and its Plan. **Hand in** later runs the tests and packs the finished work into one file for the teacher. Because a course is plain files, it does not depend on any company's classroom service. Nothing is sent anywhere, and no school, student or teacher account is contacted.

Settings › Features has one switch for the whole **Education** group (see [Features and switches](help:features)). Turning it off hides the row and the tab and stops the routes at once; projects already made stay as they are.

## How to open it

- **Get:** Home › **New project** › **Get an assignment from a course** (under the folder fields).
- **Hand in and updates:** the **Assignment** tab of the [Plan window](help:plan), in a project made from a course.

## Walkthrough for a student

1. In **New project**, type the course's address into **Course address** (an `https://` address of a public repository, or a git folder on this server) and press **Show**.
2. Pick the assignment. The box lists what it adds. Read the assignment's **CLAUDE.md** (Claude follows it), its **done.md** (the test command you will be asked to approve) and any **skills** (the teacher's instructions for Claude; they are added only if you tick **Add the teacher's skill files**).
3. Type a folder name and click **Create and start** as usual. The folder gets the starter files and tests, a CLAUDE.md made from the assignment's (a section of your main CLAUDE.md only when you tick it), the Plan board and requirements, and one first commit. A done.md is placed beside the Plan files; nothing in it runs yet.
4. Work with Claude as usual. When you are ready, open the Plan window's **Done** tab and approve the commands there. Only commands you approve are ever run (see [Done gate](help:done-gate)).
5. In the **Assignment** tab, click **Check what goes in**. It lists the files that go into the bundle and refuses to go on if a file looks private. If you have changes that are not saved in git yet, ask Claude to commit them (or tick **Hand in without these changes**).
6. Click **Hand in**. CodeWorks runs your approved test command with the Done gate's runner (in the sandbox, no network) and makes one zip file. If a Done check is already running, it waits for that one to end and then runs the tests again, so the result is always for the work you hand in. Download it from **Your hand-in files** and give it to your teacher the way they asked.
7. **Check for a new version** reads the course again. If the teacher changed the assignment, each changed file is shown in three columns: what you started from, your file now, and the teacher's new version. Nothing in your project is changed; you copy what you want, or ask Claude to.

## What a teacher puts in a course

```
course.json                    { "schema": 1, "name": "...", "version": "...", "assignments": ["hello"] }
hello/assignment.json          { "title": "...", "due": "Friday 5 PM", "points": 10, "level": "explain", "levelFiles": [], "permissionMode": "default", "allowReset": true }
hello/CLAUDE.md                the assignment's rules for Claude
hello/starter/...              starter code, copied to the project's top
hello/tests/...                tests, copied to tests/
hello/plan/board.md            the Plan board        hello/plan/requirements.md   the requirements
hello/done.md                  what "done" means (the test command)
hello/skills/<name>/SKILL.md   skills (markdown only)
```

A sample course is in `docs/samples/course/` (skills can be scored with canned prompts: see Course skills with evals below), and `npx tsx scripts/course-check.ts <folder>` checks a course the way a student's CodeWorks will, so a teacher sees every problem first. The same rules as [Project recipes](help:recipes) apply: a file with a key or a login, a database dump, hooks or settings, an `.env`, a shell line Claude Code would run, or an `@` path leaving the project is refused, and the check says which file and why. Pictures and archives in `starter/` are left out. A CLAUDE.md or skill is refused if it is over 20000 characters or holds invisible characters (zero-width, hidden tag or text-direction controls), because you are shown the whole text before it is applied and must be able to read all of it. A new course project also lists `.codeworks/` in git's local ignore list, so CodeWorks' own notes never reach a hand-in. A permission default can be `default`, `acceptEdits` or `plan`, never bypass. An assignment never starts the two-session coordinator.

## What each part does

- **Reading the course.** CodeWorks fetches the repository into a scratch folder and reads the files straight out of git. Nothing is checked out, so no hook, filter or link in the repository ever runs. It reads only `course.json` and the assignment's files. The fetch uses no login and only an `https` address of a public site or a folder on this server. CodeWorks looks the name up itself and refuses it unless every address is public (not private, loopback, link-local, 100.64/10 or a `.ts.net` name), pins the fetch to the address it checked, follows no redirects and stops a fetch that writes more than 64 MB.
- **What you are shown is what you get.** The preview is held for 15 minutes in memory and Get applies exactly that, checked again; if it does not match, nothing is made.
- **Where the assignment is kept.** CodeWorks keeps its own record of the course, the assignment and the commit in its database. The project also holds a copy (`.codeworks/assignment.json`) for you to read, but CodeWorks never reads it back, because a session in the project could edit it.
- **Hand in.** The test command is the Done gate's approved copy (not the project's file). The file holds `work.bundle` (the git history: `git clone work.bundle work` opens it), `results.json`, `requirements.md` when there is one, a manifest with each file's fingerprint, and a README. The keys check reads every file that goes into the bundle, in every commit of the history it packs, and the names of all of them. It refuses to go on for a key or password, a private file name (`CLAUDE.local.md` included, under any name the file ever had), a file over 256 KB (too big to check), more text than it can check, or anything under a `.codeworks` or `.claude` folder (the teacher's skills under `.claude/skills` are the one exception). Taking a file out of the project is not enough: take it out of the history too. The branches and tags are read once, before the tests run, and the bundle must hold exactly those: if a commit is made or a branch or tag moves while the tests run, nothing is packed and you press Hand in again. The work you have checked out must be on a branch or tag; a commit on no branch (a detached HEAD) is refused, because the bundle would leave it out.
- **Reset to starter.** When the Education features are on, the project's starting files are pinned as its starter, and `"allowReset": false` in the assignment's `assignment.json` turns resetting off ([Reset to starter](help:reset-starter)). That setting is read from CodeWorks' own record, never from the project's copy.
- **Learning level.** An assignment can set the project's [Learning dial](help:learning-dial) level with `"level"` (just-do-it, explain, pair, coach or off) and, for coach, `"levelFiles"`. It is read from CodeWorks' own record, so a student can't change it by editing a file, and the dial shows it as set by the assignment. A level that isn't one of the five is a problem the course check reports.
- **A score in the hand-in.** With [Autograding](help:autograding) on and a finished run, the zip also holds `score.json` and `score.csv`, taken from CodeWorks' own record of the newest run (never from the copy in the project), with a note whether the run was of the commit handed in. A teacher can ship a `grading.json` in the assignment's `starter/` folder.
- **A mark needs a re-run.** Every result says "Result as run on your server. Your teacher re-runs the work to mark it." Tests run where you control everything, so they are evidence, not a grade.

## Assumptions (until the professor's answers are in)

These are guesses chosen to be careful. Each lives in one place in the code (`server/src/features/course-kit/assumptions.ts`), so an answer can change it in one edit.

- **Assumption: a course is public.** No login or key for a private repository is kept or used.
- **Assumption: the teacher does not see student servers.** Hand in is a file the student gives over; nothing reaches the teacher by itself.
- **Assumption: no two-session coordinator.** An assignment never turns it on.
- **Assumption: the journal is not in a hand-in.** The work journal holds a student's own thoughts, so it is left out.
- **Assumption: a course adds files, not settings.** It never writes settings, hooks or managed settings. Skills are added only after the student reads and ticks them.
- **Assumption: updates are never applied for the student.** They are shown side by side.
- **Assumption: the permission default is a note.** It is shown and written into the project's CLAUDE.md note; the New session options stay the student's to set.

## Course skills with evals (for teachers)

A few short **skills** (small instruction files Claude loads when a request fits them) can ride in a course assignment, for example "how this course writes a spec". This page is for the **teacher**. Before you give a course to a class you can **Score** the skills: CodeWorks has Claude Code run your own canned prompts with the skills and again without them, and shows both scores. It also shows what the skills add to every turn, and it will not freeze a version whose score dropped unless you say so. It is part of Course kit, so the same Education switch turns it on.

### How to open it

**Scoring is held for now** (the same hold as the Mods window's behaviour tests: a tested plugin could read this account's Claude login). While it is held the card shows the reason in place of **Score**; **Estimate** and the saved results still work. **Freeze this version** (and **Freeze anyway**) sit under the last saved score, so an assignment that was never scored before the hold has no Freeze button until scoring is allowed again.

- **Home**, the card **Score a course's skills**, below the project list.
- The cases live in the course: `<assignment>/evals/cases.json`. A student never receives that file.

### Walkthrough

1. Write the cases in `evals/cases.json`, an array of up to five: `id`, `prompt`, and 1 to 4 checks. The checks that cost nothing to score are offered: `regex` (text the reply must or must not contain) and `tool_used` (that the skill fires). A case can let Claude do nothing but use skills. `npx tsx scripts/course-check.ts <course folder>` checks the file with the rest of the course.
2. On the card, type the course address (or the folder) and the assignment's folder name, then press **Estimate**. It shows how many agent runs a Score would make (cases times runs times two: with the skills and without), what the skills add to every turn, and the last score of this course. A cap of `$5` list price is passed to Claude Code. That cap is list price, not your plan's usage, and runs already started can pass it.
3. Tick **I wrote these skills** and press **Score**. That tick is only your word: CodeWorks can't tell whose files they are, so tick it only for skills you wrote or have read. The run goes on in the background; **Stop** ends it, and the whole process group with it.
4. Read the result: the score with the skills, how many points better (or worse) it is than without, and each case. Runs vary, so never trust one score; the card says so.
5. Press **Freeze this version**. It pins one exact commit of the course. Give your students that version id: in New project, **Exact version** takes it, and they get exactly those skills. If this version has no finished score, was scored on other cases, or the score fell by more than 5 points from the last frozen one, the freeze is refused until you press **Freeze anyway** (it is recorded as by your say-so).

### What each part does

- **The run.** The skills are packed as a small plugin in a scratch folder and tested by Claude Code's own `plugin eval`, in the sandbox, with only your Claude login visible read-only. CodeWorks makes no model call of its own, and nothing is published or sent anywhere. Reports stay on this server.
- **The cost figure.** It is Claude Code's own estimate of what the skills' names and descriptions add to every turn. If it can't be read, the card says so and shows a rough count (four characters a token). Two thousand tokens or more gets a warning.
- **The record.** CodeWorks keeps the newest ten scores and freezes of each course and assignment in its own data folder: the commit, the cases' fingerprint, the summary and Claude Code's version. It does not keep the prompts' text.

### Assumptions (until the professor's answers are in)

- **Assumption: the author runs the test on their own login.** Never a student's, and never one CodeWorks holds. Each number is in `server/src/features/course-kit/assumptions.ts`.
- **Assumption: a drop of more than 5 points is not noise.** Below that, a freeze goes through.
- **Assumption: the zero-cost checks are enough.** The checks that call a judge model are left out, because each adds model calls nobody was shown.

### Skill lab (a unit where the assignment is writing a skill)

An assignment whose `assignment.json` says `"kind": "skill-lab"` is a unit where the student writes a skill and proves it helps. The starter brings a template skill and a few **practice cases**; the student writes the skill and presses **Check my skill**. A sample unit is in `docs/samples/course/write-a-skill/`.

**Checking and handing in is held** with every real behaviour test (see the hold under Course skills with evals): for now, **Check my skill** and the teacher's **Run held-back cases** show the reason instead of running. Estimates, the files check, taking packets in and reading them all still work.

### For a student

1. In the project, write your skill as `skill-lab/skills/<a name>/SKILL.md`. Only markdown goes there: a script or any other file stops every check and the hand-in, and so does a skill that fails the same check a course's skills do.
2. Edit `skill-lab/cases.json` if you like (prompts and checks you practise on).
3. In the Plan window's **Assignment** tab, press **Estimate a quick check** or **Estimate a full check**. **Quick** runs your skill alone, one run of each case: cheap, to iterate, and it does not show the skill beats no skill. **Full** runs each case three times with your skill and three times without it, and shows the difference: the check worth handing in. Each uses your own Claude login and usage; the count and a cost cap are shown first.
4. Press **Check my skill**. Runs vary, so a score can move on a rerun: never trust one.
5. **Hand in** needs no test command for a skill lab: the button works without one, and the Assignment tab shows no warning about it. It carries your newest full check (and says if the skill changed after it, or if only a quick check was made) as `lab-report.json`, with your git history.

### For a teacher

- **Mark skill-lab hand-ins** is a card on Home. Take a student's zip in: it is read strictly (names, sizes, checksums, and each file's header must match the zip's index), its git history is checked object by object and read without checking anything out, under a memory and time limit, and only the skill is looked at. A packet with a script, a link, a sub-repository, a hidden character, a skill header that changes what a session may run, or anything but markdown under `skill-lab/skills` is shown as not accepted and is never run.
- **You pick what a packet is marked against.** Open a packet and choose one of your saved sets in **Mark against**, or type the **Course** and **Assignment** yourself. The card shows what the packet says beside your pick, but the packet comes from the student's server, so it never chooses the cases. When your pick is not what the packet says, **Run held-back cases** is refused until you tick **Mark against my pick anyway**. Your pick stays as you open the next packet.
- Save your **held-back cases** for your pick on the card (the same shape as practice cases). They live on your server only, never in the public course repository and never on a student's server.
- **Run held-back cases** runs them (three times with the skill, three without) on your own login. The run has no MCP tools: none of your own MCP servers and none of your claude.ai connectors (mail, drive, chat) can be reached by a student's skill. The card shows how many cases beat the no-skill run and whether that is in the pass band (three quarters of the cases), never one mark (a run you stopped shows as unfinished, with no band; in the CSV it keeps the cases it ran, leaves the band blank and says unfinished in the problem column, and a run that failed leaves the case counts blank): runs vary, so allow a rerun and keep your own judgment above the number. **Download CSV** lists every packet with what it claimed and what you marked it against, side by side; numbers stay numbers, and a text cell that starts like a formula is quoted so a spreadsheet won't run it.
- Re-running every student's skill costs you usage: four cases is 24 agent runs a packet.

**Assumptions:** the pass band (`MARK.passBand`) and the inbox size are in `server/src/features/course-kit/assumptions.ts`. A student's own score is shown beside yours but never trusted, because the student's server controls everything on it.

## Tips and limits

- Needs the Education group on, the sandbox (bubblewrap), Claude Code 2.1.269 or later and a signed-in account on the server. No real Score has been run while this was built; the first one on your login is the first real test of the layout CodeWorks reads.
- Only one Score runs at a time. A skill that downloads code or runs scripts is not accepted into a course (see What a teacher puts in a course above).

## Tips and limits

- Needs: a git program on the server, and for Hand in the sandbox (bubblewrap) and the Done gate turned on.
- A course reads at most 5000 files, 256 KB per file and 4 MB of text per assignment; a hand-in holds a history of at most 50 MB.
- Only the newest three hand-in files per project are kept. They are CodeWorks' records of that project: [Delete project](help:retention) removes them ([Take everything with me](help:backups) carries them in its archive; a hand-in being made at that moment keeps nothing), and a new project made at the same folder path starts with none.
- Private courses, a teacher's view of student work, grades going to a school's course site and student sign-in are not part of this; they need the professor's answers first.

## Related

- [New project](help:new-project)
- [Plan window](help:plan)
- [Done gate](help:done-gate)
- [Autograding](help:autograding)
- [Project recipes](help:recipes)
- [Features and switches](help:features)
