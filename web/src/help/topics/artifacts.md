---
id: artifacts
title: Artifacts window
kind: window
covers:
  - web/src/win/parts/Artifacts.tsx
  - web/src/win/parts/artifacts.ts
  - web/src/win/parts/SealedFrame.tsx
  - web/src/win/parts/sealedPage.ts
  - server/src/services/artifacts.ts
  - server/src/services/artifactBackfill.ts
  - server/src/lib/artifactAssemble.ts
  - server/src/lib/htmlScan.ts
  - server/src/routes/artifacts.ts
  - mods/codeworks-bridge/hooks/artifacts.ts
  - web/src/win/views/artifacts.tsx
keywords: artifacts, artifact, claude.ai, published page, publish, web page, report page, shared page, versions, earlier versions, every version, saved copy, open on claude.ai, copy link, link, sealed frame, sandbox, new, live page, shared data, connectors, comments, downloads, cdnjs, jsdelivr, unpkg, tailwind, google fonts
screenshots: v2-artifacts-step-window.png, v2-artifacts-step-earlier.png, v2-artifacts-step-linkonly.png
stamp: 67c68ca30b24
---
# Artifacts window

Every web page this project's sessions publish on claude.ai (an [artifact](help:glossary#artifact): a report, a page to share, a small app), each with every version. Each time a CodeWorks session publishes one, CodeWorks keeps a copy of that version's page and its link right away, so you can look at any version later without signing in anywhere and without using any of your Claude usage. **Open on claude.ai** opens the live page. (New on 2026-10-30.)

## How to open it

- In the **Sessions** tab, with a session's [worksheet](help:glossary#worksheet) open, click **Add window** in the menu bar and choose **Artifacts**. The new window floats in the middle of the worksheet with a warm grey header. It never opens by itself.
- Or turn a window you already have into it: click the name at the left end of that window's header (the name with ▾) and choose **Artifacts**.

It shows the artifacts of the project the worksheet's session was started in, so every session of that project shows the same list, and never another project's. A session started in a folder that isn't a project has no list: the window says "This folder isn't a project".

## Walkthrough

1. Open the window in a worksheet of the project. Until a session of the project publishes something it says "No artifacts yet." The first time it opens in a project it also looks through that project's earlier sessions for artifacts they published before CodeWorks kept copies ("Looking through earlier sessions for artifacts…"); it finds their links only, and does this once.
2. The list on the left has one row per artifact, newest first: its title, then **v***n* (how many versions), the session that published the newest one, and when. A row marked **new** was published since you last opened it; nothing flashes and the worksheet tab doesn't change. A row that ends in **link only** has no saved page.
   ![2: the Report helper's artifacts, newest first, with the new mark on a row; the Team handbook row, selected, ends in link only, and its page says only the link was kept, with Open on claude.ai under it; 6: Open on claude.ai](shot:v2-artifacts-step-linkonly.png)
3. Type in the search box to find an artifact by its title, session or link, and pick the order with the sort menu: **Newest first**, **Oldest first**, **Title A–Z** or **Most versions**.
4. Click a row to see it on the right: its title, **Version N of M** with the date and session, and the saved page under them, working as it did (its buttons, tabs and charts run). Opening it clears its **new** mark.
5. **Earlier versions** lists every version, newest first; click one to see that version. Click the newest again to go back to following the latest one, which the window then switches to by itself when a session publishes another.
   ![5: Earlier versions open, version 1 picked, so the page below shows that version; 4: Version 1 of 2 above it](shot:v2-artifacts-step-earlier.png)
6. **Open on claude.ai** opens the live page in a new tab of your own browser, where you're signed in to claude.ai. **Copy link** copies its claude.ai link.
   ![2: the list, with new on a row; 3: the search box and the sort menu; 4: the saved page, under the saved-copy note; 5: Earlier versions; 6: Open on claude.ai and Copy link](shot:v2-artifacts-step-window.png)

## What each part does

- **The list** (left): the search box ("Search title, session or link"), the sort menu, and one row per artifact. **new** marks one published since you last opened it; **link only** one with no saved page. "Looking through earlier sessions for artifacts…" shows while the one-time look through earlier sessions runs.
- **The bar between them**: drag it left or right to size the list against the page. The window remembers it.
- **The page** (right): the title, **Version N of M** with the date, the session and the version's label when it has one, then **Open on claude.ai**, **Copy link** and **Earlier versions**, the note that it is a saved copy, and the saved page in its [sealed frame](help:glossary#sealed-frame). With nothing picked it says "Pick an artifact on the left to see it here."
- What you picked, the version, the search, the sort, whether Earlier versions is open and where the bar is are kept while CodeWorks restarts or reconnects, so the window comes back as you left it.

## Tips and limits

It is a copy, shown in a [sealed frame](help:glossary#sealed-frame), so the window says above it: "A saved copy: claude.ai's live features (shared data, connectors, comments, downloads) don't run here. Open on claude.ai for the live page." In the sealed frame:

- The page's own scripts run, and it may load the usual script and font libraries artifact pages use (cdnjs, jsDelivr, unpkg, Tailwind, jQuery and Google Fonts), the same short list claude.ai allows. Pictures and files the session published with the page are saved with it and shown.
- It can't reach CodeWorks, your sign-in or the rest of the page around it, and it can't keep anything in the browser. Its ordinary ways of sending things out (requests from its scripts, forms, pictures or files from other sites) are blocked, and forms, pop-up windows, dialogs and downloads don't work in it.
- If a page moves its frame to another web address, CodeWorks takes it away and says "This page tried to open another address, so CodeWorks stopped showing it." The one request that move made has still gone out, so a page made to leak could send a little of what it holds that way (a few other tricks of that kind can't be blocked either); it never holds anything of CodeWorks.
- A page gets your typing only after you click in it (or Tab into it). One that keeps taking the keyboard away from CodeWorks is taken away: "This page kept taking the keyboard away from CodeWorks, so CodeWorks stopped showing it."
- The page can't put anything on your clipboard, or into something you drag out of it, so what you paste into a terminal is never the page's choice. The price: copying or dragging text out of the saved copy doesn't work either. Open on claude.ai for that.
- A page that makes a frame of its own inside it (which could run scripts outside the seal) is taken away: "This page made a frame of its own inside it, which CodeWorks can't seal, so CodeWorks stopped showing it."
- A page that wipes itself to write a new page in its place (which would also wipe the seal's guards) is taken away: "This page wiped itself and started writing a new one in its place, so CodeWorks stopped showing it."
- Some versions keep only their link, and the window says why, with **Open on claude.ai**:
  - "Only the link was kept for this one (published before CodeWorks kept copies)." for the ones found in earlier sessions;
  - "Only the link was kept for this one (a page made from one of claude.ai's ready-made types)." for a slide deck or a document made from claude.ai's types;
  - "Only the link was kept for this one (its page couldn't be kept: see below)." when the page was too big (over 4 MB) or couldn't be read, with a line under the buttons naming it and why: "Not kept with this version: …" (the version before keeps its own page);
  - "Only the link was kept for this one (this project's space for saved copies is full)."
- A publish that changed only its files shows the page it had before, with the new files.
- When some of the files a page uses weren't saved (one over 4 MB, say), a note under the buttons says how many, and "Not kept with this version: …" names them and why.
- A Markdown artifact (.md) shows as its plain text.
- Only artifacts published from CodeWorks sessions on this box are caught. Pages made on claude.ai itself or in Claude Desktop aren't in the list.
- The copies are kept in the project's own `.codeworks/artifacts` folder, so they last through restarts. Nothing is ever sent to claude.ai to fill the window.
- Each publish keeps a page of up to 4 MB and at most 100 files of up to 4 MB each, 12 MB in all with the page; what doesn't fit is left out and named, and the rest is kept. An artifact keeps up to 500 versions (later publishes of it aren't kept), and a project up to 2 GB of copies (past that, new versions are kept as links only).

## Related

- [Windows in a worksheet](help:windows)
- [Conversation window](help:conversation)
- [Timeline & notes window](help:timeline)
