---
id: help
title: Help
kind: feature
covers:
  - web/src/win/pages/Help.tsx
  - web/src/help/
  - web/src/win/nav.ts
  - web/src/win/Shell.tsx
  - web/src/win/pages/Workbook.tsx
  - web/src/win/screens/ScreenShell.tsx
  - web/src/win/win.css
  - scripts/check.sh
  - scripts/help-check.ts
keywords: help, help menu, help tab, help page, search help, find, how do i, contents, topics, glossary, index, a to z, words, terms, help for this window, back, back to your windows, close help, start here, links, open in a new tab, pictures, screenshots, full size, out of date, help check, stamp
screenshots: v2-help-step-contents.png, v2-help-step-search.png, v2-help-step-link.png, v2-help-step-back.png, v2-help-step-window.png, v2-help-step-picture.png
stamp: 67e150686af3
---
# Help

Help explains every window and feature of CodeWorks: a walkthrough for each, what each part does, and its tips and limits, plus a Glossary of the words CodeWorks uses and an A to Z Index. You can search all of it, and every window can open Help right at its own topic.

## How to open it

- Click **Help**, the last tab of the menu bar at the top (after **Settings**). It opens at the topic you read last in this browser, or at Start here the first time.
- On the Help tab, the commands beside the menu go straight to **Start here** ("What CodeWorks is and how to get going"), the **Glossary** ("Every CodeWorks word, explained") and the **Index** ("Everything in Help, A to Z").
- From a window: click the window's name at the left of its header (the name with ▾) and pick **Help for this window**, the last item. Help opens at that window's topic.
- **Take the tour** (beside **Start here**, in the main window only) plays the first-run tour again. See [Window groups and the first-run tour](help:window-groups).
- On Screen 2 or 3, which have no menu bar, **Help for this window** opens Help over that screen's windows instead.

## Walkthrough

1. **Open Help.** Click **Help** in the menu bar. The left side lists the topics in three groups, **Start here**, **Windows** and **Features**; the topic shows on the right.

   ![1: the groups of topics; 3: Search help; 6: Glossary; 7: Index](shot:v2-help-step-contents.png)
2. **Pick a topic.** Click one on the left. The one you're reading is highlighted. Each topic starts with what the window or feature is for, then **How to open it**, a step by step **Walkthrough**, **What each part does**, **Tips and limits** and **Related** topics.
3. **Search.** Type in **Search help** at the top left, in your own words: "why is the preview blank", "notes", "restart apache". The list of topics turns into the results, best first, each with its group and a piece of its text; each time you change the words the list starts again at the top, so the best match is the first thing you see. Click one, or press Enter for the first. Press Esc (or empty the box) to get the topics back.

   ![3: a search turns the list into results, best first](shot:v2-help-step-search.png)
4. **Follow a link.** Underlined words lead to another topic, a part of one, or a word in the Glossary. A link to a part of a topic scrolls to it and makes it flash for a moment. Links to websites open in a new browser tab (they end with ↗); they are https addresses only, and the click sends the website nothing about CodeWorks, not even which page you came from. Help has one such section: [Learn Claude Code](help:start), which points to Anthropic's free courses.

   ![4: an underlined word is a link to another topic](shot:v2-help-step-link.png)
5. **Go back.** **Back**, above the topic, returns to the place you were reading before, step by step, however you got away from it: a link, the contents, a search result, or the Start here, Glossary and Index buttons.

   ![5: Back returns to where you were](shot:v2-help-step-back.png)
6. **Look up a word.** Click **Glossary** (top left, or on the Help tab's commands). Every term is there, A to Z, each ending with the topics that use it. Click a letter at the top to jump to it; the letters stay at the top while you scroll.
7. **Find where something is explained.** Click **Index**: every topic's title and keywords and every glossary term, A to Z, each with links to where it is explained.
8. **Help for one window.** In a worksheet, open a window's name ▾ menu and pick **Help for this window**. Help opens at that window's topic, with **Back to your windows** above it to return to the worksheet. On Screen 2 or 3 it opens over the screen and takes the keyboard (Tab stays inside it): read, then press **Close help** or Esc, and the keyboard is back on that window's name.

   ![8: Help for this window, the last item of a window's name ▾ menu](shot:v2-help-step-window.png)
9. **Look at a picture.** Many topics show screenshots. Click one to see it full size; close it with ✕ or Esc.

   ![9: a picture shown full size; ✕ (or Esc) closes it](shot:v2-help-step-picture.png)

## What each part does

**Left side**

- **Search help**: searches every topic's title, keywords and text, and the glossary's terms and definitions. Over the results it says how many there are (as in "3 results for “notes”"), or "Nothing has every word of “…”; these have some of them." when no result has all your words, or "Nothing found for “…”. Try other or fewer words."
- **Glossary** and **Index**: open those two pages (the one showing is highlighted).
- The contents: every topic in its group, **Start here**, **Windows** or **Features**.

**Right side**

- **Back** (greyed when there is nowhere to go back to), **Back to your windows** (only when Help was opened from a window), and **Close help** (only over Screen 2 or 3).
- The topic: its group's name in small capital letters above the title, then its text. Screenshots a topic lists but doesn't show in its text are under **Pictures** at the end.
- **What plugs in here**: after the text of the topic of a window or screen that features can add to (the top bar, Home, Changes and others), CodeWorks lists what each feature adds there: the name of the thing it adds, then the feature, which is a link to the feature's own topic when it has one. A feature that is switched off is listed too, marked "(off)", and shows nothing there until you turn it on in Settings › Features ([Features and switches](help:features)). Nothing is listed when no feature adds to that screen. The list is made from the features themselves, so it is always current.
- "No help for this yet" shows when a link or address names a topic this version of CodeWorks doesn't have.

**The Glossary**: the terms A to Z, with a row of letters (greyed when no term starts with that letter) that stays at the top as you scroll.

**The Index**: "Every topic's title and keywords, and every glossary term, A to Z. Each one leads to where it is explained." Where several places explain the same words, their links sit side by side, separated by ·; a topic whose title it is comes first, the Glossary last.

**Help for this window** (in every window's name ▾ menu): opens the topic of that kind of window. A window that only says "This window needs a newer CodeWorks" (its kind came with a newer version) opens the part of [Windows in a worksheet](help:windows#a-window-that-needs-a-newer-codeworks) about such windows.

## Tips and limits

- **How search reads your words:** a word counts where a word starts ("log" finds Logcat but not "dialog"), and other forms count too ("showing" finds "shows", "notes" finds Notepad). The small words of a question (how, do, I, why, is, the and the like) needn't be found. Results with all your other words come first, then those with some of them; a match in a title counts most, then in the keywords, then in the text.
- **Open a Help link in a new tab** (middle-click it, or right-click › Open link in new tab): CodeWorks opens there at that place in Help. A Help address looks like https://192.168.x.x:7443/#help/preview.
- **Help comes with each version of CodeWorks.** Its text is part of the CodeWorks code, so it describes the version you're running; after **New version available · Reload**, the new version's Help comes with it.
- **Help is kept up to date with the code.** Each topic records which parts of CodeWorks' code it describes. When any of them changes, the topic counts as out of date until someone has read it against the change and marked it checked again (`npm run help:stamp`); the check also names the Glossary terms that link to that topic, since they may say the same thing. A feature's own topic records only that feature's own folders, so changing one feature never makes another's topic out of date. CodeWorks' own check (`./scripts/check.sh`) fails while any topic is out of date or any code file belongs to no topic (only plumbing that decides nothing you see is left out, each file with its reason), and an update warns about it loudly.
- Help shows text and pictures only: nothing in a topic can run or change anything. Its links lead to other Help topics, to web pages (they open in a new tab), or to one file CodeWorks itself serves: the full [Third-party notices](help:notices), which open in a new tab as plain text.
- **The check also covers the third-party notices:** it fails while the list of open-source parts in Help and the full notices don't match what CodeWorks ships.
- **Ask Help from a session.** In a project session, `/cw-guide:ask` and a question answers from this same Help (see [CodeWorks Guide](help:guide-skill)). The files it reads are made from Help when CodeWorks is packed, not written by hand, and the full check makes them in memory too and fails if a topic is missing from them or a picture or Help link is left in them.
- Which topic you read last is remembered by this browser; each device has its own.

## Related

- [Start here](help:start)
- [Glossary](help:glossary)
- [Index](help:index)
- [The top bar](help:top-bar)
- [Windows in a worksheet](help:windows)
- [Extra screens](help:screens)
