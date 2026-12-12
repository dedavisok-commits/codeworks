---
name: ready-for-review
description: Before saying "done", check your own work: run the tests, list what changed, read the open Error inbox entries, compare the Requirements, and say what you did not check. Type /cw:ready-for-review.
disable-model-invocation: true
argument-hint: (nothing needed)
---

# Ready for review

The person wants proof before you say the work is done. Work through these in order and report plainly. Say only what you actually ran or read in this check; never "all passing" or "everything works" unless you ran the tests and saw them pass.

1. **Tests.** Find the project's own test command (`package.json` scripts, a Makefile, a README, or `.codeworks/plan/done.md` if the project has one). Run it. Report the command, whether it passed, and the failures word for word. If there is no test command, say "no tests found" and do not claim anything about them.
2. **What changed.** Run `git status --short` and `git diff --stat`. List the files that changed and, in one line each, why. Name any file you changed that the task did not need.
3. **The Error inbox.** If the codeworks-bridge tool `error_inbox_list` is available, call it and list the open entries for this project. If it is not available, say so.
4. **Requirements.** If `.codeworks/plan/requirements.md` exists, read it. For each requirement that touches this work, say met, not met or unclear, and name the file or test that shows it. Do not edit the file.
5. **Not checked.** End with a list headed "Not checked": everything you did not run or read (the page in a browser, other projects' tests, anything that needs a person or a device). If you checked everything, write "Nothing left out" and mean it.

Do not change code in this check. If you find a problem, report it and ask whether to fix it.
