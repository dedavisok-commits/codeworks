---
id: a11y-checks
title: Accessibility checks
kind: feature
covers:
  - e2e/a11y/baseline.json
keywords: accessibility, a11y, own code, developing codeworks, axe, axe-core, wcag, screen reader, keyboard, baseline, saved list, ratchet, only shrink, new problem, check, automated check, aria, label, name, button without a name, contrast, jsdom
stamp: f820a97f3286
---
# Accessibility checks

When you work on CodeWorks' own code, its tests check every window for accessibility problems, so a new problem is caught the day it is made. This page is for that work; nothing in it changes what you see in the windows. This is the first step of the accessibility programme: the checks, and a saved list of the problems that are there today. The list can only get shorter. It does not make CodeWorks accessible by itself, and a green check is never a claim that it is: an automated checker finds only a part of the problems (about half, by its own makers' count), and the rest need a person using a keyboard and a screen reader.

## How to open it

There is nothing to open: the checks are part of the web tests, which `./scripts/check.sh` runs ("unit tests web"). To run only these, from the CodeWorks folder:

```
cd web && NODE_ENV=test npx vitest run src/test/a11y
```

The saved list is the file `e2e/a11y/baseline.json`. The checks add about ten seconds to the full check, and they run in the clean edition too (for the windows that edition has).

## Walkthrough

1. Make a change to a window, then run the checks (the command above, or the whole `./scripts/check.sh`).
2. If the change adds a problem, the run fails with a message like this, naming the window, the rule and the element:
   ```
   New accessibility problems (1). Fix the new problem in the code. The saved list only shrinks; it is never added to.
     window:errors: button-name | button in "Errors"
   ```
3. Fix it in the window's code (here: give the button a name, a label that says what it does) and run the checks again.
4. If a problem that was in the saved list is gone, the run fails with "Problems that are fixed but still in the saved list" and the command that shrinks it. Run that command, look at the change to `e2e/a11y/baseline.json` (it should only lose lines, or gain the line of a new window), and commit it with your change.

## What each part does

- **Every window** in the window list is drawn in a simulated browser (jsdom) with small fixed data, and the open-source checker axe-core looks for problems against the WCAG 2.0, 2.1 and 2.2 rules at levels A and AA: a button with no name, a picture with no description, a field with no label, a wrong or missing ARIA role (the labels a screen reader reads), and the like. A few windows are drawn twice, empty and with something in them (the conversation, the plan, the error inbox).
- **Every feature** that switches on adds its parts to named spots in the windows. Each part a feature adds is drawn and checked the same way, from the first day, and every such spot is tested to name its area for a screen reader.
- **Not checked here:** colour contrast (the simulated browser has no painting, so the checker can't judge it), anything about a whole page (the page title, landmarks), keyboard order, and anything inside the picture of a real browser, the terminal or the editors. Those are for the later steps and for testing by hand.

## The saved list (the baseline)

`e2e/a11y/baseline.json` lists only problems: one entry per window (or per part a feature adds) that has any, each problem as a rule name and the element, for example `button-name | button "Close"`. A window with no problems has no entry. Elements are told apart by their name and place, never by the generated class names, so a line doesn't change from run to run. The file also holds the version of the checker (axe-core) it was taken with.

- A problem that is **not in the list** fails the check. Fix it in the code; the list is never added to. A new window starts with an empty list, so a new window with no problems needs nothing from you, and removing a window needs nothing either.
- A problem that is **in the list but fixed** fails the check too, until the list is shrunk. This is so that a fix and a new problem can't cancel each other out.
- A window that **can't be drawn** in the test fails, and so does one that wasn't drawn in the run (for example when only some tests were picked). Nothing is ever taken as clean because it didn't run.
- The check can't be got round by editing the file: a second test reads main's copy of the list (`git show main:e2e/a11y/baseline.json`) and fails on any problem line your branch has that main doesn't. It does nothing on main itself.

To shrink the list after a fix, run the checks with `A11Y_BASELINE=update`. It refuses to add a problem, and refuses when any window wasn't drawn. The clean edition never writes the list: it draws fewer windows than the list holds.

```
cd web && A11Y_BASELINE=update NODE_ENV=test npx vitest run src/test/a11y
```

The list is taken again from nothing only when the checker's version changes (a newer axe-core has new rules, so it finds more): `A11Y_BASELINE=retake`, which refuses while the version is the same. The very first list was taken with `A11Y_BASELINE=init`, which works only when there is no file. `./scripts/check.sh` ignores any `A11Y_BASELINE` in the environment.

## Tips and limits

- The checks need React's development build, so they run under `NODE_ENV=test` like the other window tests.
- The windows are drawn with the editors and the drawing board replaced by empty stand-ins; what is checked is the window around them.
- A window that throws while it is drawn, never stops loading (the wait is 20 seconds) or draws nothing fails; it is never recorded as clean.

## Related

- [Windows in a worksheet](help:windows)
