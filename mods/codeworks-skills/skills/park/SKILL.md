---
name: park
description: Park an idea in this project's Future ideas list (.codeworks/ideas.md) and carry on with the task. Type /cw:park followed by the idea.
disable-model-invocation: true
argument-hint: <the idea, in a sentence or two>
---

# Park an idea

The person typed an idea they want kept for later, not built now: $ARGUMENTS

If that is empty, ask what to park, in one line, and stop.

Do exactly this, then go back to what you were doing:

1. Open `.codeworks/ideas.md` in the project's top folder. If it does not exist, say so and ask before making it; if the person agrees, start it with the two headings `# Future ideas` and `# Claude's suggestions`, each on its own line with a blank line after it, and nothing else.
2. Find the line `# Future ideas`. The new idea goes at the END of that section: just above the next line that starts with `# ` (usually `# Claude's suggestions`), or at the end of the file if there is none. Use the Edit tool with a nearby line as the anchor. Never rewrite the whole file, never reorder, change or delete any other line.
3. Add the idea in this shape, with a blank line before it:

```
## <a short title, plain words>
_Added <today's date as YYYY-MM-DD> by <name> · <size>_

<the person's idea in their own words, tidied only for spelling>
```

- `<name>`: copy the name from the `_Added ... by <name>_` lines already in the file. If none shows a name, leave out ` by <name>`.
- `<size>`: your honest guess as "about N hours" or "about N minutes", or leave out ` · <size>` if you cannot tell.
- Do not add the idea to a plan, a checklist, PLAN.md or a task list. Parked ideas stay in this file only.

4. Show the person the lines you added, in one short message, and continue with the task.
