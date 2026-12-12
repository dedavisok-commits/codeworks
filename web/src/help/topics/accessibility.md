---
id: accessibility
title: Accessibility
kind: feature
covers:
  - web/src/lib/a11yPrefs.ts
  - web/src/components/Announcer.tsx
  - web/src/panels/Settings/Accessibility.tsx
keywords: accessibility, a11y, screen reader, NVDA, VoiceOver, keyboard, keyboard only, blind, low vision, flashing, reduced motion, calm tabs, high contrast, one-key shortcuts, speech input, dock, swap, float, drag, known gaps, wcag, statement, report a problem
stamp: 9ee97dd73a86
---
# Accessibility

CodeWorks aims to meet the web accessibility rulebook WCAG 2.1 AA, and 2.2 AA where it can. This page says what is done, what you can switch on for yourself, and, honestly, what does not work yet. A green automatic check is never a promise that something is accessible: such checks find only part of the problems, so people have to try it too.

## How to open it

- **Settings › Accessibility** holds the three choices below. They belong to the device you are on, so a screen reader on one laptop does not change your tablet.
- This page is in Help's contents, and the checks are described in [Accessibility checks](help:a11y-checks).

## Walkthrough

1. Open **Settings** and find the **Accessibility** card.
2. Tick **Calm, high-contrast tabs** if the flashing worksheet tabs are hard on you. The tabs stop blinking; a tab whose session needs you gets a bright bar along its bottom. Text on every tab is white on a dark colour at a readable contrast.
3. Tick **Turn off one-key shortcuts** if typing or speaking into CodeWorks sets off keys by accident. The keys **?**, **N**, **T** and **G** then a letter do nothing. Shortcuts that hold Ctrl down, such as Ctrl+K, and **Esc** are not affected.
4. Tick **Follow my computer's reduce-motion for tabs** if your computer is set to reduce motion and you want the tabs to follow it. Then the tabs stop blinking and keep their colours, and a tab that needs you gets the same bar along its bottom. Left off, the tabs blink as they always have, whatever your computer says; the other flashing badges in CodeWorks always follow the computer's setting.

## What each part does

- **Spoken announcements**: a hidden message area tells a screen reader, in plain words, when a session needs you ("lesson needs you."), stops with an error, or finishes. It says each change once and says nothing for what was already true when the page opened. It is silent while you are [presenting](help:projector).
- **Moving windows without dragging**: every window's ▾ menu has **Dock beside** (pick another window, then left, right, above or below it), **Swap with** and **Float**, next to **Join with** and **Split off this tab**. They do what dragging does. The [Plan](help:plan) board already has its own way to move cards without dragging.
- **Labels and roles**: the automatic checks run on every window and every part a feature adds, so a button without a name or a list without a role is caught when it is written.
- **The tab colours stay the default** (black, yellow, blue, neon green). They do not meet the contrast rule, which is why the calm choice exists; it is a choice, not the default.

## Tips and limits

Known gaps, as of this version. Report others to whoever runs your CodeWorks, or in the project's issue list.

- **Not tried with a screen reader yet.** No one has run a whole job (start a session, answer a question, read the result, check the changes) with NVDA or VoiceOver. Until someone has, treat everything here as unverified.
- **The Terminal window** is a drawing of a terminal. It has no screen reader mode switch yet, and Claude Code's own screen reader mode is not used, because it changes the screen CodeWorks reads to know when Claude is working or asking. The [Conversation window](help:conversation) is the route for reading and answering without the Terminal.
- **The Browser window** shows a streamed picture of a page, which a screen reader cannot read. Design boards and flowcharts are drawings; their accessibility is not checked. The Code window's editor is a separate program whose accessibility has not been verified.
- **Some dragging has no menu way yet**: resizing panels by their grips, drawing in the Mark up editor, moving the divider in Before / after. Window docking has one (above).
- **Colour contrast is not checked automatically** (the tests run without a screen). The default tab colours fail it.
- **Drop-down lists and dialogs** come from a standard component library with good keyboard support, but CodeWorks has not tested each one by hand.

## Related

- [Accessibility checks](help:a11y-checks)
- [Settings](help:settings)
- [Keyboard shortcuts](help:shortcuts)
- [Windows in a worksheet](help:windows)
