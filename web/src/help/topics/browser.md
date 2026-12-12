---
id: browser
title: Browser window
kind: window
covers:
  - web/src/win/parts/BrowserView.tsx
  - web/src/win/parts/PickLayer.tsx
  - web/src/win/parts/ToBoardDialog.tsx
  - web/src/win/browserRequests.ts
  - server/src/services/browser.ts
  - server/src/services/browserProxy.ts
  - server/src/services/xvfb.ts
  - server/src/services/chromeProgram.ts
  - server/src/lib/pageWebSockets.ts
  - server/src/services/pick.ts
  - web/src/win/parts/siteGroups.ts
  - web/src/win/views/browser.tsx
slots: browser.button
keywords: browser, chrome, web page, mark up a page, draw on the page, red pen, circle, highlighter, highlight, numbered notes, pdf, document, page by page, next page, address bar, our sites, open to the world, our servers, production banner, pick, point at, what should change, screenshot, send to claude, to design board, project pages, apache site, sites by project, list of sites, login, whole page, snap before, before and after, compare
screenshots: v2-browser-markup-step-button.png, v2-browser-markup-step-tools.png, v2-browser-markup-step-send.png, v2-pick-browser.png, v2-pick-after.png, v2-browser-step-open.png, v2-browser-step-toolbar.png, v2-browser-step-pick.png, v2-browser-step-picked.png, v2-browser-step-compare.png, v2-browser-step-board.png
stamp: 4db451fab489
---
# Browser window

A real Chrome (Google Chrome, which never tells websites it is automated) that runs on this server, on an invisible screen of its own, and is drawn inside your worksheet: you see its page, and your clicks, scrolling and typing go to it. It opens what this box serves ([Apache](help:glossary#apache) sites and the [dev servers](help:glossary#dev-server) Claude starts), the servers in your Our servers list and, when you allow it, any website. From it you can send Claude a screenshot, point at the things that should change (Pick), draw on the page with a pen, a highlighter and numbered notes (Mark up), compare the page before and after Claude's change, or draw the page on a Design board.

## How to open it

- **Sessions** › **Add window** › **Browser**. The new window floats in front; drag it by its header to dock it (see [Windows](help:windows)).
- The Preview window's **⌖ Pick** opens its page in the worksheet's Browser window, and adds one if there is none.
- When Chrome has to start and the server has little memory free, the window shows a yellow line first ("About 0.7 GB is free right now and Chrome needs about 1 GB…"). It only warns; the browser opens as usual. See [Memory headroom check](help:memory-headroom).
- The Preview window's **Open in Browser window** (on its empty page, and next to its warning when it can't show a port, such as Apache's port 80) brings the worksheet's Browser window to the front, and adds one if there is none.
- It works in every session, also in a folder that isn't a project.

## Walkthrough

1. Open a page: click the address box, type an address and press Enter. `localhost:5173` opens a dev server on this server; an address made of numbers, like `192.168.x.x/test/` (a project folder Apache serves on this box), gets http:// put in front; a name like `example.com` gets https://. Or press **Project pages ▾** and click a page: the project's dev servers, the Apache sites that serve its folder and its page files with their addresses, then everything else this server serves, grouped by project. While nothing is open yet, the middle of the window lists every site this server serves that this window can open, grouped by project with this session's project first: click one to open it.

   ![1: Project pages ▾ and the address box, where you open a page (here a page on this box, localhost and its port); 2: Back, Forward and Reload, and the page itself, which you use like any page; 12: Our sites ▾, which says what this window may open](shot:v2-browser-step-open.png)

2. Use the page: click, scroll with the mouse wheel, type. While the page has the focus your keys go to it, so CodeWorks' own keyboard shortcuts don't fire. Ctrl+V types your clipboard's text into the page. **←**, **→** and **⟳** (Back, Forward and Reload) sit next to **Project pages ▾**.
3. Log in where a site asks. The browser keeps its logins, so you log in once; every Browser window, the Design board's **Import page** and the [console helper](help:devconsole) use the same ones.
4. Send Claude a screenshot: turn **Whole page** on for the whole page (off is just what you see), then press **Send to Claude**. The picture is saved in the session's uploads folder, and its path and the page's address go into the Conversation message box: "Screenshot saved and added to the message box. Type a note and press Send." Type what you want and press **Send** there. To draw on the screenshot first (an arrow, a circle, words), crop it or blur part of it, click **Mark up** in that note (it shows for 15 seconds, and goes as soon as the screenshot is marked up from its thumbnail), or **Mark up** under its thumbnail in the message box; see [Mark up pictures before they go to Claude](help:markup).

   ![4: Whole page and Send to Claude; 5: Pick; 10: Snap before; 11: To Design board](shot:v2-browser-step-toolbar.png)

5. Point at what should change: press **Pick**. It turns orange and says **Picking…**, and the page gets an orange frame. Moving the mouse outlines the part of the page under it.
6. Click a part (a button, a heading, a box). It gets a numbered orange outline and a note box. Type what should change, for example "make this button bigger and green", or press **Dictate**, say it, and press **Stop**. Press **Done** or Enter. The page itself never gets these clicks.

   ![5: Pick is on (it says Picking…); 6: a part clicked on the page gets a numbered outline and a note box: type what should change, then Done](shot:v2-browser-step-pick.png)

7. Pick more if you like, up to 12. Each one shows in the bar above the page ("2 picked:") with its number and your note; click it there, or click its number on the page, to open its note again. **Remove** in a note box drops that pick; **Clear all** drops them all.
8. Press **Send all 2 to Claude** (**Send it to Claude** when there is one). CodeWorks writes one message with each part: your note, what the part is, a picture of it, and where in the project's code it is made. It also takes a picture of the whole window as it is now, when it can (the before picture of the [Before and after view](help:before-after)). The message goes into the Conversation message box, not sent: "2 picks are in the message box. Read it and press Send; this page reloads when Claude has finished, and the Before / after view shows the change." The picks then leave the page and Pick turns off.

   ![7: the bar above the page lists every pick with its number and note (two here); 8: Send all 2 to Claude](shot:v2-browser-step-picked.png)

9. Press **Send** in the Conversation window. When Claude's turn on it ends, the page reloads by itself (when Claude handed the change to a helper working in the background, it waits until that work is done and a turn ends with nothing left running) and is photographed again: "Claude finished: the page was reloaded and photographed again, so you can compare it with how it looked before." The Before / after view opens over the page with the changed parts outlined; press **Looks right**, or **Not yet** to send Claude a note with both pictures (see [Before and after view](help:before-after)). When there is no before picture (the window couldn't be photographed when the picks went), the page just reloads: "Claude finished: the page was reloaded so you can see the change." When the after picture can't be taken, a red note says why ("The after picture couldn't be taken: …") and the page reloads anyway.
   ![9: the Before / after view opens over the page, the before and after pictures with the changed parts outlined; Looks right and Not yet are at its top right](shot:v2-browser-step-compare.png)

10. To compare without picking anything, press **Snap before**, then ask Claude for the change as usual: when Claude's turn ends, the same happens.
11. To rearrange the page yourself instead, press **To Design board**: choose **A new board** (its name is filled in from the page title) or **An existing board**, the whole page or just what is visible, with or without a faint screenshot underneath, and press **Send to board**. The Design board window opens with the page drawn as shapes you can move, resize, rewrite and delete; its **📤 Send changes to Claude** then sends Claude what you changed (see [Design board window](help:design)).

   ![11: the Send this page to a Design board box: a new board or an existing one, the whole page or just what is visible, a faint screenshot underneath, and Send to board](shot:v2-browser-step-board.png)

12. To open a site on the internet, click **Our sites ▾** at the far left and choose **Open to the world: any site**.

![The Browser window with Pick on: two parts of a test page picked, each with a note, ready to send](shot:v2-pick-browser.png)

![The page just after Claude's turn ended: it reloaded by itself and shows the change, with the note "Claude finished: the page was reloaded and photographed again…" above it (the Before / after view opens over it, as in step 9)](shot:v2-pick-after.png)

## Mark up a page

Draw on the page before it goes to Claude: circle things with a red pen, highlight words in yellow and put numbered notes wherever something should change, as many of each as you like. It works on any page, also one that is only pictures (a PDF proposal shown as one picture per page), and **Next page** takes you through a long document page by page.

1. Open the page and press **Mark up** (the red pen, next to **Pick**). The window takes a full-quality picture of exactly what it shows, and the mark up tools open over it. The page itself stays as it is underneath; what you draw goes only on the picture.

   ![1: Mark up, next to Pick](shot:v2-browser-markup-step-button.png)

2. Pick a tool and draw:
   - **Red pen**: drag to draw freehand, for circling or underlining.
   - **Highlighter**: drag over words to put a wide see-through yellow stroke over them; the words stay readable.
   - **Note**: click a spot. A red circle with a number (1, 2, 3…) goes there, with a box beside it: type what should change ("this date is wrong, it should be March 3"), or press **Dictate** and say it, then **Done** or Enter. Click a number again to open its note; drag a number to move it; **Remove** in its box takes it away and the others are numbered again.

   There is no limit: draw and note as much as you like. **Undo** (or Ctrl+Z) takes back the last mark, one at a time; **Clear** takes everything off this page (Undo brings it back). The notes also show in a bar above the picture, each with its number; click one to open it.

   ![2: Red pen, Highlighter and Note; 3: a red circle and a yellow highlight drawn on the page; 4: a numbered note with its box](shot:v2-browser-markup-step-tools.png)

3. Press **Send to Claude**. Your drawings and the numbered circles are drawn into the picture, which is saved in the session's uploads folder (named markup- and the date and time, in world time, UTC, and the page's number in this mark up), and a message goes into the Conversation message box, not sent: the page (its address, and "page 3 of 14" when the page is made of page pictures), the picture's file, and your notes by number. A green note says "Your marked page 1 of 3 is in the message box. Read it and press Send." Press **Send** there.
4. For a long document, press **Next page** instead: this page goes to the message box the same way, then the page moves on to the next page picture (or, on a page that isn't made of page pictures, one screen down), a fresh picture is taken, and you mark that one. Each page's notes are numbered from 1 again. A page with nothing marked is skipped, not sent. After the last page it says "That was the last page." Every page you sent is in the message box, one after another; press **Send** there when you are done (or after each page, so Claude can start).

   ![5: which page this is and how much is on it; 6: Next page and Send to Claude](shot:v2-browser-markup-step-send.png)

5. **Esc** or **×** closes the tools. With marks on the page that haven't been sent, it asks first: "Close without sending this page? Its marks are thrown away." (**Close without sending** or **Keep marking**; Esc again closes too).

The Preview window's **✎ Mark up** opens its page in this window and starts Mark up on it, the same way its **⌖ Pick** does.

### If CodeWorks restarts, or the connection drops, while you mark up

Your marking is kept in your own browser after every change, so a restart of CodeWorks (for example after an update), a reload of the page or a switch to another worksheet and back does not lose it:

- **Your marks come back.** When the window opens again, Mark up opens by itself where you left off: the same picture, your pen, highlights and notes (Undo still works), the page number and how many pages went. A blue note says "Your markup was put back where you left off (page 3 of 14)." Press **OK** to hide it. Marking is kept for up to 7 days, and it is thrown away when you close Mark up, press **Send to Claude** or pass the last page. If the window was left just after the page moved on, it opens on the next page.
- **You can keep drawing.** The pen, highlighter, notes, Undo and Clear never wait for CodeWorks, also while a page is being sent.
- **A page that can't go waits.** If **Send to Claude** or **Next page** can't reach CodeWorks, a yellow bar says "Reconnecting to CodeWorks… this page goes as soon as it's back. You can keep drawing." It tries again every few seconds and at once when CodeWorks is back, and sends the page as it looks then. Marks you add while it waits are never lost: for **Next page**, if you marked the page again after it went, those marks go first as one more message, and only then does the window move on. Each send and each move carries a number of its own, and CodeWorks answers a repeat of the same number with the first answer instead of doing it again. So a page whose answer was lost on the way is not saved twice, and the window does not move on twice, as long as it is asked again within 10 minutes and CodeWorks has not restarted in between (a restart makes it forget the numbers; then the page can be saved once more). **Cancel** drops the waiting page; your marks stay.
- **If a message can't be put in the message box** (for example while Claude is asking you something), the page is still saved. The yellow bar with **Try again** and **Copy** is kept with your markup, so a reload doesn't lose it, and the message is offered again when you come back and when CodeWorks reconnects.
- **If your browser can't keep the markup** (its storage is full or blocked), a yellow bar says "Your markup can't be saved in this browser right now (its storage is full or blocked), so a reload or a restart of CodeWorks would lose it." You can keep marking; send what you have to be safe.
- **Leaving the window in the middle of a send** (switching to another worksheet and back) is safe: the page under way is given up and asked for again with the same number, so it is saved once. A markup left half done opens again by itself when the window does; if you press the Preview window's **Mark up** or **Pick** meanwhile, it says "Mark up is open in this window: close it first…" and your marks stay.
- **The browser page comes back too.** The browser CodeWorks runs closes with it. When the window reconnects to a blank page, it opens the address it showed before (it remembers that address for as long as the browser tab lives, so also when the CodeWorks page itself was reloaded while CodeWorks was down). If you press **Next page** right after a restart, before the browser is ready, a yellow bar says "Waiting for the browser to start… this page moves on as soon as it's ready. You can keep drawing." and it tries again every few seconds. After a minute without the browser coming back it stops and says "The browser hasn't started again, so the page didn't move on. Your marks and the picture are kept: press Next page to try again, or open the page in the browser by hand."; your marks and the picture stay either way. Once it is ready, CodeWorks opens the page again if it isn't open, goes back to the same page picture of the document (also when the tab is on another one), and then moves on. If the page can't be opened again, it says "The browser couldn't open that page again, so nothing moved. Your marks are kept: press Next page to try again, or open the page in the browser by hand." Nothing moves and the picture stays. On a page that has no page pictures (a PDF in Chrome's own viewer, a long page) it can only open the page from its top, so a blue note says "CodeWorks had restarted, so the browser opened this page again from its top. Check that this is the page you want to mark."

## What each part does

The toolbar, left to right:

- **Our sites ▾** (it says **Open to the world ▾** when that is chosen): what this window may open. Its menu is described below. The choice is kept for this Browser window.
- **Project pages ▾**: a list with a **Filter pages…** box, read afresh each time it opens. In a project it shows "Project folder:" and then this project's own part, each heading with how many: **Our servers for this project** (only when servers in Our servers name this project and have a web address; a production one has "· PRODUCTION" after its name. This part does send something: each time the menu opens, CodeWorks sends one request to each of these web addresses, and pointing at a row shows the server's host names and its answer, like "answers 200" or "no answer (timeout)"), **Dev servers running from this project** (the web servers CodeWorks recognises and the ports you named, when their program runs from the project's folder, as in the Preview window's **Detected ports**; "None running right now." when there are none), **Apache sites serving this project** and **Pages in this project** (its .html, .htm and .php files that Apache serves, with their addresses, up to 300; it looks 5 folders deep and skips node_modules, vendor and hidden folders). Under a line follows **Everything else on this server, by project**: the site list described below, without the rows already listed above. In a session whose folder isn't a project it says "This session's folder isn't a project, so only what this server serves is listed." and shows the site list under **What this server serves, by project**. The filter works across everything, and a project's name matches its whole group. Hover a row for details; click it to open it.
- **←** Back, **→** Forward, **⟳** Reload.
- Address box: the page's address. Click it to type another ("Type an address or search (localhost:5173 opens a dev server on this server)"); Enter opens it, Esc gives up. Words that aren't an address become a Google search, which **Our sites** stops.
- **Pick** (it says **Picking…** while on): switches Pick on and off; Esc stops it too. Greyed out until a page is open.
- **Mark up** (a red pen): a picture of the page to draw on, with a red pen, a highlighter and numbered notes (see [Mark up a page](help:browser#mark-up-a-page)). Greyed out until a page is open, and while the tools are open.
- **Flows**: added by a feature (Settings › Features › Engineering); records what you do in this window as steps, and saves and replays them as a test file in the project. See [Flows](help:flows).
- **Snap before**: takes a picture of what the window shows now, for the [Before and after view](help:before-after); when Claude's next turn ends, the page reloads, is photographed again and the view opens. It says "Taking it…" while it works. Greyed out until a page is open.
- **Whole page**: off, **Send to Claude** takes what is visible; on, the whole page from top to bottom.
- **Send to Claude** (camera): saves a PNG picture of the page in the session's uploads folder (its name is browser- and the date and time, in world time, UTC, not this server's local time) and puts the file's path and the page's address in the message box. It says "Saving…" while it works. Greyed out until a page is open.
- **To Design board**: opens the **Send this page to a Design board** box, described below. Greyed out until a page is open.

The site list (in **Project pages ▾**, and in the middle of an empty window):

- Every site [Apache](help:glossary#apache) serves on this server that this window can open, one row per address (a site's name and each extra folder it serves, http and https alike), and the web servers the Preview window's **Detected ports…** lists (see [Preview window](help:preview)), but not the ports Claude mentioned, grouped by the project whose folder they serve or run from.
- The groups, each headed by the project's name and how many rows it has: this session's project first, marked "(this project)", then the other projects A to Z, then **Not in a project** (Apache sites whose folder is in no project, and sites with no folder of their own, such as a proxy), then **Other web pages on this server** (web servers run from a folder in no project, and ports you named that belong to no project).
- Each row shows its name and its address. A site's name is its host name; a site with none, and each extra folder a site serves, is named by its folder: project/folder inside a project (just the project's name for the project's own folder), the full path for a folder in no project, or "no folder of its own". A secure one has "(https)" after its name; a web server reads like "Vite dev server · port 5173". Pointing at a row says where it comes from: for a site, which Apache site it is, its port, the folder it serves and its settings file; for a web server, how the Preview window found it.
- It is read again each time: when **Project pages ▾** opens, and when the window turns empty (or you switch back to its worksheet), from Apache's settings and from what this server says is listening. While the window stays empty its list isn't read again: open **Project pages ▾** for a fresh one. Nothing is sent to any site or program to make the list.
- CodeWorks' own ports are never in it.

The **Our sites ▾** menu:

- **Our sites: This server and our servers** (marked default): only pages on this box (localhost and the box's own names and addresses) and the servers in Our servers. Anything else is stopped, with a red note that names the site ("… was not opened") and says to switch to "Open to the world" to open it. A redirect to another site is stopped the same way.
- **Open to the world: any site**.
- **Edit our servers…**: opens the **Our servers** box.

The **Our servers** box ("With "Our sites" on, the Browser opens this server and these servers only. Production servers show a red banner."):

- One row per server: its name, its host names and addresses, its project, its web address, a **Production** tick, and a bin button that removes it.
- **Add a server**: a new empty row.
- **Look for more (SSH config, project notes)**: adds servers found in the box's [SSH](help:glossary#ssh) settings and in the projects' notes. Nothing is kept until **Save**.
- **Cancel** and **Save**.

The **Send this page to a Design board** box:

- "Draws the page exactly as this window shows it (logged in, scrolled, any dialog open) as shapes you can move, resize, relabel and delete. Then use "Send changes to Claude" on the board." Nothing is reloaded.
- **A new board** with its name (letters, digits, spaces, "-" and "_", up to 61 characters; a name already taken says to pick it under **An existing board** instead), or **An existing board** with a list of the project's boards (greyed out while the project has none).
- A switch: **Whole page (from the top, up to 8000 px)** or, switched off, **Just what is visible in the window**.
- **Faint screenshot underneath, for reference**. Both switches start on.
- **Cancel** and **Send to board** ("Capturing…" while it reads the page).
- In a session whose folder isn't a project it says "This folder isn't a project": boards belong to a project.

Over the page:

- A red **PRODUCTION** bar with the server's name and "real data: clicks here change the live system": the page is on a server ticked **Production** in Our servers.
- The pick bar, while there are picks: "N picked:", a button per pick (its number and note, or what the part is and "no note yet"), **Clear all**, and **Send all N to Claude** ("Getting them ready…" while it works).
- The Mark up tools, over the page: **Red pen**, **Highlighter**, **Note**, **Undo**, **Clear**, which page it is ("Page 2 of 14", or "Screen 2" on a page that isn't made of page pictures) with how many pen strokes, highlights and notes it has and how many pages were sent, **Next page** ("Moving on…" while it works), **Send to Claude** ("Getting it ready…"; greyed out until something is marked) and **×**. Under them, the notes bar (a button per note, its number and its words, or "no note yet"), and the picture. A note's box says "Note 2", "What should change here? e.g. this date is wrong, it should be March 3", **Dictate**, **Remove** and **Done**; Enter or Esc closes it, Shift+Enter starts a new line. When a page's message can't go in the message box (for example while Claude is asking you something), a yellow bar says "This page is saved but its message couldn't go in the message box:" and why, with **Try again** and **Copy**.
- A pick's note box: its number and what the part is (like `1. <button> "Save order"`), the box "What should change here? e.g. make this button bigger and green", **Dictate**, **Remove** and **Done**. Enter or Esc closes it; Shift+Enter starts a new line.
- A bar while there is a before picture: "Before picture taken at 02:05 PM" (the time as your PC shows it) (and the after picture's time once there is one), "The after picture is taken when Claude's turn ends." while it waits, and **Show**, **Compare now** and **Discard** (see [Before and after view](help:before-after)).
- The Before / after view, over the page, when an after picture has been taken.
- A yellow bar, "Your picks are ready but couldn't go in the message box:" and the reason (for example while Claude is asking you something), with **Try again**, **Copy** and **Discard**. The message is also put on your clipboard when the browser allows it.
- Short notes above the page, for example "Screenshot saved and added to the message box. Type a note and press Send.", or in red when something went wrong. When the tab was closed, the note says why and has a **Reopen** button.
- An empty window shows **A real Chrome, running on this server**, "Type an address above, or open one of the sites this server serves, listed by project.", a **Filter sites…** box and the site list, which scrolls inside the window ("Looking at what this server serves…" while it reads it; "this server serves no sites this window can open right now." when there are none). "Starting the browser…" shows while the browser starts.

## Tips and limits


- **Each Browser window is its own tab** with its own page. CodeWorks keeps at most 8 tabs at once: a ninth Browser window closes a tab nobody is looking at to make room, and when all 8 are in view it says "At most 8 browser windows can be open at once."
- **A tab nobody is looking at stays 15 minutes.** Switch to another worksheet and come back within 15 minutes: the same page is still there, picks included. A tab nobody has looked at for 15 minutes closes (so does the tab of a Browser window you closed); the browser itself stops a minute after its last tab.
- **CodeWorks itself never opens here**: "CodeWorks itself can't be opened inside its own browser window." That covers ports 7443, 7444 and 7600 to 7699 on any address, and on a server you installed yourself the door's own ports on the server, 743 and 744.
- **Pop-ups and links that open a new window** open in the same tab instead.
- **Page dialogs close by themselves, as Cancel.** A page's alerts, its "Are you sure?" OK/Cancel boxes and its prompts are dismissed at once, so an action that needs you to press OK in such a box can't be done here. Downloads don't work either.
- **The console helper uses this browser too.** Its jobs open their own tabs, which don't count toward the 8 (at most 4 console jobs can run at once), never close while a job works, and keep pop-ups (such as Sign in with Google) open; you watch them in the [Dev Console window](help:devconsole), not here. While you have **Take the wheel** there (a plain Chrome you drive yourself for a "Verify you are human" check), this browser is closed and starts nothing: a Browser window says that you have the wheel, and works again once you hand it back.

- **No block of its own for any project's places.** Every project can use every part of CodeWorks, so this browser opens any address but CodeWorks' own.

- **Right-click** reaches the page, but there is no Chrome right-click menu.
- **The page is as big as the window.** A narrow window shows the site's narrow layout. The window's text size buttons (− and +) zoom the page.
- **Where things land:** the screenshot and pick message go into the Conversation message box (on this screen or another), or into Claude's input line in the Terminal when the worksheet has no Conversation window. The files go to the session's uploads folder: the project's .codeworks/uploads, or a folder session's own uploads folder.
- **Picks:** at most 12 at a time ("At most 12 picks at once: send these to Claude or remove some first."). Where a part is made is looked up only in the session's project; a session in a folder that isn't a project gets the parts without it. If the tab closed before you sent them: "Those picks are gone (the browser tab closed). Pick again." If you never send the pick message, the reload that waits for Claude gives up after 30 minutes.
- **What Claude gets from a pick:** your note, the part's tag, id, classes and text, a selector (a short path that finds it on the page), a piece of its HTML (passwords, keys and tokens in it, and in its text, are hidden as ••••), where it is made in the code, and the picture's file. The message ends with the whole window's picture: "The whole window before the change:" and its file. Only the newest few of those whole-window pictures are kept per window (3 before and 3 after; see [Before and after view](help:before-after)). Text copied from the page is marked as page data, so a page can't give Claude orders.
- **Errors:** console errors and crashes of pages on this server, with **Our sites** on, go to the [Error inbox](help:errors). Pages on other servers or the internet aren't collected.
- **The Clipboard history** can paste into the page too (see [Clipboard history](help:clipboard)).
- If a note says "Running without Chrome's sandbox (Ubuntu needs an AppArmor rule for it). Only open sites you trust.", do just that.
- **It looks like an ordinary desktop Chrome to websites** (some sites' bot checks block a browser that looks automated): it is Google Chrome itself when that is installed on the box (otherwise the test build that comes with CodeWorks), it draws 3D graphics (WebGL) on the box's own graphics chip instead of in software when the box has one CodeWorks may use (otherwise in software, as before), each tab has a window of its own the size of its page (a console job's tab always; a Browser window's tab whenever it fits on the 3840 by 2160 screen, otherwise the page size is set inside a bigger window as before), and no page gets any of the remote-control tool's own code or names. What gave it away that night was the last one: a page's WebSockets (live connections) were watched through code the remote-control tool put into every page, and Cloudflare's check saw it. CodeWorks' own ports stay refused for WebSockets as for everything else, by the browser's gate. Like any Chrome it now also makes its own calls to Google now and then (updates of its parts, Safe Browsing lists); they go through the same gate. Borrowed pages (a page drawn on a Design board, the Accessibility check, a flow replay) still limit their live connections, with a rule kept in that one page only.
- **After an update of Google Chrome** the browser picks it up the next time it starts (a minute after its last tab closes, or when CodeWorks restarts). The browser's logins are kept; Chrome updates them to its new version, so the box should keep Google Chrome installed from then on (an older Chrome can't open them).
- Pick works only here. The Preview window's **⌖ Pick** sends its page to this window.
- **Mark up** works only here too; the Preview window's **✎ Mark up** sends its page to this window and starts it. The picture is what the window shows, at full quality: make the window bigger (or zoom the page with − and +) for a sharper page. **Next page** finds the page pictures of a document shown as pictures: big images (or pdf.js pages) of about the same size, all in one column, one under another. It shows the rest of a page taller than the window first, then brings the next page to the top, also when the pages scroll inside a box of their own. On any other page (a PDF in Chrome's own viewer, a page with pictures side by side or between long text) it scrolls one screen down (the mouse wheel, in the middle of the window), and when that changes nothing it says "That was the last page." (so when the middle of the window is over something that takes the wheel itself, such as a map or a code box, scroll the page by hand and press **Mark up** again). A page can have up to 1000 notes, each up to 2000 characters. The picture taken is kept in CodeWorks' memory until you send it (up to 2 hours) and also in your browser, so after a restart of CodeWorks the window puts its own copy back when you send (no "picture is gone" for you to deal with). If a new picture can't be taken, or the page can't move on after it was sent (for example "Other pictures are being taken right now; try again in a moment."), the old picture goes and **Try again** takes the page the window shows now. While Mark up is open, the Preview window's **⌖ Pick** and **✎ Mark up** wait: "Mark up is open in this window: close it first, then press Pick or Mark up in the Preview window again." **×** is greyed out while a page is on its way; drawing, **Undo** and **Clear** are not. If you add marks while a page is on its way, they weren't in the picture that went: the window stays open, says so, and the next **Send to Claude** or **Next page** sends the page with all its marks. A request to CodeWorks is given up after 30 seconds (75 seconds for **Next page**, which may have to open the page again, find its page picture and move on) and then waits like any page that can't reach CodeWorks.
- **What Claude gets from Mark up:** "I marked up page 2 of 14 of *address* in the Browser window. My drawings (2 red pen marks, 1 yellow highlight, 3 numbered note markers) are drawn into the picture:" and the picture's file, then each note on its own line by its number ("1. this date is wrong…"), or "No numbered notes: look at what I circled and highlighted on the picture." The page's title is marked as page data, as in Pick's message.

## Related

- [Preview window](help:preview)
- [Design board window](help:design)
- [Conversation window](help:conversation)
- [Before and after view](help:before-after)
- [Mark up pictures before they go to Claude](help:markup)
- [Error inbox](help:errors)
- [Dictation](help:dictation)
- [Clipboard history](help:clipboard)
- [Proof packet window](help:proof): when you press Record there, it keeps what this window shows for the session's proof packet (never while a page has a password field).
