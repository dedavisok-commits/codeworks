---
name: fault-first-tests
description: Find the holes in a project's tests by planting a few small bugs in a throwaway copy and writing tests that catch the ones the old tests miss. Type /cw:fault-first-tests and one sentence about what worries you.
disable-model-invocation: true
argument-hint: <what worries you, for example "a wrong total in the cart">
---

# Fault-first tests

The person wants tests that catch real mistakes, not a coverage number. What worries them: $ARGUMENTS

If that is empty, work from the files changed most recently (`git log -5 --stat`, `git status --short`), say which area you picked, and go on.

Hard limits. Say them to the person before you start, and keep to them: one area; at most 5 faults; at most 2 minutes for any single test run (stop a longer one and say so); the faults exist only in a throwaway copy, never in the real project's files; the only thing that comes back to the real project is new test files.

1. **Baseline.** Find the project's fast test command (`package.json` scripts, a Makefile, a README). Before running anything, check whether it reaches a database, the network or another service; if it does, ask the person first and prefer the unit tests only. Then run it in the real project. If it fails, or there are no tests, stop and say so: faults mean nothing against a red baseline. If `git status --short` shows uncommitted changes in the area, tell the person the faults are planted against the last commit, or copy the folder instead of making a worktree.
2. **Hand the job to one helper agent**, so the tests that fail on purpose stay out of the Error inbox (it records failures of the main session only). Give it the worry, the test command and every rule below. For a git project, ask for its own isolated copy with the Agent tool's worktree option; otherwise it copies the folder into the system temp folder. It never copies `.env` files, keys or other secret files.
3. **The copy has to run the tests.** A git worktree holds tracked files only, so a package folder (for example `node_modules` or `vendor`) is missing. Copy it from the real project into the copy without following links, and check it holds no link that points outside the copy, or set the packages up inside the copy the way the project's README says. Keep the copy small: leave out build output and caches. Never make a link from the copy to the real project's package folder: removing the copy could remove the real files. If the tests still do not run in the copy, stop and report that.
4. **Plant the faults, in the copy only.** At most 5, each one small, realistic and in the one area: a flipped comparison, an off-by-one, a dropped condition, a wrong default, a missing check on who may see data. Write each down before you plant it: file, line, what changed, and the mistake a person could really make. No fault that only changes names, comments or formatting.
5. **Run the tests once per fault** (put the fault back before the next). A failing run means the old tests already catch it. A passing run is a survivor.
6. **For each survivor**, write a test in a new file, in the project's own test style, that fails with that fault planted and passes on the real code. Say in one sentence why the fault matters. If the fault changes no behaviour a person could see, drop it and say so; never write a test that only repeats the code.
7. **Bring back only the new test files** to the real project (copy the files; leave every other file as it was). Never overwrite a file that already exists in the real project; if a test belongs in an existing file, show the person the lines and add them only with their say-so. Run the whole test command once in the real project and report the result. If a new test fails there, say so and ask whether to keep it; never change the project's own code to make it pass.
8. **Clean up.** Before removing anything, check that the path is the copy you made (the worktree path the Agent tool gave, or the folder you made in the temp folder), never the project folder. Remove the copy (`git worktree remove --force <that path>` and delete its branch, or delete the temp folder) and say that you did.

Report in this order, and only what you did:

- Area and worry.
- Faults tried: a short table with file, change and result (caught by the old tests, survivor, or dropped and why).
- Tests added: file names and the fault each one catches.
- The full test run in the real project: command and result.
- Not checked: every fault you did not think of, and anything the tests do not reach.

Never call the project "tested", "safe" or "covered" because every planted fault was caught: that says nothing about faults you did not plant.
