---
name: plan-from-requirements
description: Turn the unmet items in the Requirements list into cards on the Plan board (.codeworks/plan/board.md). Type /cw:plan-from-requirements.
disable-model-invocation: true
argument-hint: (nothing needed)
---

# Plan from the requirements

1. Read `.codeworks/plan/requirements.md`. If it does not exist, say so and stop. A requirement is a `## R<n>. <title>` heading; its status line, if any, reads `_Status: met | not met | unclear · ..._`.
2. Read `.codeworks/plan/board.md`. If it does not exist, say so and ask before making it; if the person agrees, start it with these four headings, each on its own line with a blank line after it, and nothing else: `# Milestones`, `# Planned`, `# Building`, `# Done`. Note every card title already in it, in any column.
3. Choose the requirements whose status is `not met`, `unclear` or missing, and that have no card yet (no `- Feature:` line naming an existing card, and no card with the same title). Skip the rest and say how many you skipped.
4. Show the person the cards you plan to add, as a short list, before writing anything. Then add each one at the END of the `# Planned` section of `board.md`, in this shape:

```
## <the requirement's title>
_Added <today's date as YYYY-MM-DD> · <size>_

<one or two lines: what building it takes. Name the requirement as R<n>.>
```

5. Use the Edit tool with a nearby line as the anchor. Only add: never rewrite the file, and never move, change or delete a card, a milestone or any other line. Do not edit `requirements.md`.
6. Tell the person which cards you added. They can open the Plan window to see them; a line the window cannot place is shown there with a notice.
