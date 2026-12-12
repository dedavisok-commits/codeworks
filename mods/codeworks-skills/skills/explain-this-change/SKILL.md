---
name: explain-this-change
description: Explain the current changes in this project in plain words for a beginner. Type /cw:explain-this-change, or select code in the Code window first.
disable-model-invocation: true
argument-hint: (optional) a file or a question
---

# Explain this change

Explain what changed, for someone new to programming. Extra from the person, if any: $ARGUMENTS

1. If the codeworks-bridge tool `editor_state` is available, call it. If the person has code selected, explain that selection first.
2. Otherwise run `git status --short` and `git diff` (add `--stat` first if the diff is long) and read what changed. If there is nothing changed, say so and stop.
3. Write the explanation:
   - One sentence: what the change does for the person using the program.
   - Then each changed file in turn: what it is for, and what changed in it, in everyday words. Explain a word like "function" or "route" the first time you use it.
   - Anything risky or surprising, such as a deleted file, a changed setting, or a change that touches more than the task needed.
4. Do not change any file. Offer to go deeper on any part.
