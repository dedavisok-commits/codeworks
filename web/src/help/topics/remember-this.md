---
id: remember-this
title: Said more than once
kind: feature
feature: remember-this
covers:
  - server/src/features/remember-this/
  - web/src/features/remember-this/
keywords: remember this, said more than once, correction, repeated correction, not yet, i keep telling claude, suggest a rule, add to claude.md, not a rule, you've corrected this, feedback memory
stamp: 523a2962457b
---
# Said more than once

A **Said more than once** block in the **Rules & memory** window. If you tell Claude the same correction in session after session ("use tabs, not spaces", "stop asking before every small edit"), the block notices and offers to write it down once, as a rule. Nothing else counts how often you repeat yourself. It only suggests: nothing is written to CLAUDE.md or memory until you press Save yourself.

## How to open it

- In the **Rules & memory** window, click **Said more than once** on the right side. It starts closed and reads nothing until you open it.
- The switch is in Settings › **Features**, under **Engineering** (Remember this). It starts on in both editions.

## Walkthrough

1. Open the block. It lists up to five proposed rules, the most-said first. Each shows the line (you can change it in its box), how many times it was said and in how many sessions ("Said 4 times in 3 sessions. Not yet, 1 time."), and under **Your own words** your actual lines, with their dates.
2. Judge it from the quotes. The finder is rough: it can miss a rewording, and now and then it joins two lines that are not the same point, which is why your own words are shown.
3. Press **Add to CLAUDE.md** to put the line, as it now reads in the box, at the end of the CLAUDE.md editor on the left. It is **not saved**: press **Save** there to keep it. CLAUDE.md may be committed and shared with others, so read the line first. The card shows how many lines CLAUDE.md has now (Claude Code's own advice is to keep a file under 200).
4. Or press **Add to memory** to add a row to the **Add to memory** form (kind **How to work**), then **Save to memory** to keep it.
5. If it is not a rule, press **Not a rule**. CodeWorks remembers the words of that proposal for this project and does not offer it again; the block says how many are hidden and has **Bring them back**. It remembers your last 100 **Not a rule** presses per project: the 101st makes it forget the oldest one, which can then be offered again.
6. **Only if said at least** raises the number of repeats needed (2 to 5). **Look again** reads again.

## What each part does

**What is read.** Only what you typed in the sessions of this one project, from CodeWorks' own record of them (the same records as History): the last 40 sessions of the last 90 days whose folder is this very project (a project of the same name under another root is a different one). Not Claude's replies, not tool output, not other projects. A prompt that Claude itself sent into a helper session counts as typed there, so it can appear if it starts like a correction. A session that has not changed since it was last read is not read again. Two kinds of line count: a message that starts **Not yet:** (what the **Before and after** view sends; the note after the prefix is the line), and a short message whose first line starts like a correction (no, don't, stop, again, always, never, instead, "I said..."). Waiting On You's **Refuse** reasons are not counted yet.

**How lines are matched.** No AI is asked and no usage is spent. Lines are lower-cased, common and short words are dropped, and two lines are the same point when they share at least half of their remaining words. The proposed line is the wording said most often.

**What is left out.** A line that looks like a key or password, holds hidden characters, or is long is dropped before anything is compared or shown. A proposal that CLAUDE.md or a memory note already says (most of its words are in one line) is hidden, and counted.

**Who can see it.** The block, and the quotes in it, come only to your browser; a Claude session cannot ask for them. What you dismiss is kept in CodeWorks' own database, not in the project.


## Tips and limits

- Written down as assumptions: the correction words, the half-the-words match and the five-at-a-time cap are a first design, tuned on made-up lines; it will sometimes say nothing when you did repeat yourself. "Nothing found yet" is the usual answer.
- The finder reads up to 600 candidate lines, so a very busy project may count only the newest.
- Turning the feature off hides the block at once; what you dismissed (the last 100 per project) stays until the project is deleted.

## Related

- [Rules & memory window](help:rules)
- [Rule budget](help:rule-budget)
- [Before and after view](help:before-after)
- [Features and switches](help:features)
