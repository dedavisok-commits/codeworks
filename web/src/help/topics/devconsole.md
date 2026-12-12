---
id: devconsole
title: Dev Console window
kind: window
covers:
  - web/src/win/parts/DevConsole.tsx
  - web/src/win/parts/livePicture.ts
  - web/src/win/parts/ConsoleCard.tsx
  - web/src/win/parts/consoleJobs.ts
  - web/src/win/parts/WheelView.tsx
  - web/src/panels/Settings/ConsoleHelper.tsx
  - server/src/services/consoleJobs.ts
  - server/src/services/wheel.ts
  - server/src/lib/procs.ts
  - web/src/win/views/devconsole.tsx
  - server/src/routes/console.ts
  - mods/codeworks-bridge/hooks/askClaude.ts
slots: devconsole.tab
keywords: stop, stop the job, approved by your message, zoom, zoom 100%, fit, full size, scroll the picture, off centre, cut off, say approved, approve in the chat, take the wheel, hand it back, shifted, half the page, can't click, tap misses, clicks off, text size, off screen, verify you are human, captcha, cloudflare, human check, not a robot, dev console, developer console, console helper, console job, google cloud, google play console, anthropic console, api key, keys, set up, enable api, credentials, approve, decline, history, every step, live browser, watch, sign in with google, tap yes, 2fa, two-step, notes per site, sites list
screenshots: v2-devconsole-step-needs.png, v2-devconsole-step-card.png, v2-devconsole-step-working.png, v2-devconsole-step-window.png, v2-devconsole-step-history.png
stamp: 9926c006fb1a
---
# Dev Console window

What the console helper does for this project. When a session needs something set up on a developer console website (turn on an API, make a key, change an account setting on Google Cloud, the Anthropic Console or a site you added), it asks you to approve the plan once. After that it does the whole job itself in CodeWorks' browser, puts any keys where the project needs them, and records every change. This window shows that browser live (you watch; for a check only a person can pass, you can **Take the wheel**) and keeps the History of the project's jobs. (New on 2026-10-18.)

## How to open it

- In the **Sessions** tab, with a session's [worksheet](help:glossary#worksheet) open, click **Add window** in the menu bar and choose **Dev Console**. The new window floats in the middle of the worksheet with a deep-teal header. It never opens by itself: you open it when you want to watch or read the history.
- Or turn a window you already have into it: click the name at the left end of that window's header (the name with ▾) and choose **Dev Console**.

It shows the jobs of the project the worksheet's session was started in, so every session of that project shows the same History. A session started in a folder that isn't a project has no list: the window says "This folder isn't a project".


## Walkthrough


2. A session asks for a job. Its worksheet tab flashes as needing you, the job shows in **Needs you** on Home as a **Console job** row, and a card appears at the bottom of that session's [Conversation window](help:conversation) where question cards show.
   ![2: the Console job row in Needs you on Home, with the count above it. The row opens that session's Conversation window](shot:v2-devconsole-step-needs.png)
3. Read the card: **Console job · *site***, the job's title and its numbered steps. Click **Approve** to let it do the whole job, or **Decline** to tell the session no. Or just say so in the chat: type **approved** (or **go**, **do it**, **no**) in that session's message box and press Send ([Say approved in the chat](help:console-word)). You approve once; there is no further question for each click it makes. Nothing opens on your screen when you approve. When the job comes from something you already told the session to do ("Start a console job and fix grok"), there is no Approve to click: it approves itself and the card says **Approved by your message: "…"** ([Say approved in the chat](help:console-word), "When you already gave the order").
   ![3: the plan, numbered, and under it Approve and Decline](shot:v2-devconsole-step-card.png)
4. While it works, the card says **Working · Step 3 of 4** and shows the newest change, with a **Stop** button that ends the job at once (its page closes and the session is told to stop and say what it did). Open the **Dev Console** window to watch the browser live. When the job ends (done, declined, stopped with **Stop**, or stopped partway because its session ended) the card goes at once; what it set up, and where any keys went, is in the Dev Console window's History.
   ![4: the card while the job works: Working, Step 3 of 3, and the newest change under it](shot:v2-devconsole-step-working.png)
   ![4: the Dev Console window with the job's browser live (watch only) and the Take the wheel button above it; 5: the History beside it, newest first, one line per job](shot:v2-devconsole-step-window.png)
5. In the Dev Console window, read the **History**: every job of this project, newest first. Click a job to open it: first what it reported at the end (its summary, once there is one), then **Changes (*n*)** (a ✓ line for each thing turned on, created or changed, with the site, the console project and where each key went), and under them **Every step (*n*)**, folded, with each thing it clicked or typed and the notes it made (including the ones about a step that didn't work).
   ![5: a job opened in the History: what it changed (a ✓ line each), then Every step it took, opened from its arrow](shot:v2-devconsole-step-history.png)

## Take the wheel (a "Verify you are human" check)

Some sites (Cloudflare's "Verify you are human" box, for one) refuse a Chrome that is under remote control, and the helper's Chrome is. For that one step you drive a plain Chrome yourself:

1. While a job is working, click **Take the wheel** above the live picture. The helper's Chrome closes and a plain Chrome opens on the same page, with the same logins (it uses the same profile). It takes a few seconds; the line above says **Taking the wheel…**.
2. The picture is now that Chrome, and it is yours: click, type and scroll in it as in any window. You see the whole screen of the invisible display, scaled to fit. That Chrome's window fills the screen exactly, top-left corner to bottom-right, with pages laid out as in a 1920 by 1080 window (centred pages sit in the middle of the picture), and a pop-up window opens inside the screen too, so nothing can open out of sight. (Fixed 2026-11-11: the window used to open twice the screen's width and height, so the picture showed only its top-left quarter, a centred sign-in sat cut off at the right edge, and you couldn't see or click the page.) A click with the mouse or a tap with a finger lands exactly where you press, at any text size of the window or the page, and the picture fills the room it has. (Fixed 2026-11-11 too: at a window text size other than 100 % the picture was drawn smaller or bigger than its room and every tap and click reached the Chrome off from where you pressed: at 90 %, a tenth of the way towards the top-left corner, so buttons were missed.) That holds when you change the page's Text size while you have the wheel too, even in a small floating Dev Console window, and on a touch screen the Chrome's mouse pointer is drawn right under your finger at any Text size. (Fixed 2026-11-12: after a page Text size change in a floating window at its smallest size, clicks drifted off again; on a touch screen with the page's Text size not at 100 % the pointer was drawn away from your finger, further off towards the bottom-right, though the taps themselves landed right.) The line above says **You're driving this Chrome yourself; CodeWorks isn't connected to it. Do the check, then Hand it back.** Nothing is connected to this Chrome from CodeWorks' side, so the site sees an ordinary person.
3. When the check is done and the page you want is showing, click **Hand it back**. The plain Chrome closes (it keeps a moment to save the page you are on), the helper's Chrome opens again on the page you ended on, still signed in, and the helper carries on with its job.

While you have the wheel the helper waits: its looks and clicks are refused with a plain sentence, and nothing is sent to the browser. Only one wheel can be taken at a time, across all projects, and the Browser window can't open its tabs meanwhile.

It hands itself back, with a note next to the button saying why, after **15 minutes without any input from you**, after **15 minutes with nobody watching** the window, if you close that Chrome, if the screen sharing stops, and when CodeWorks restarts or shuts down (nothing is left running). A job that ended while you had the wheel is handed back without opening its page again.

The plain Chrome keeps the protections the helper's Chrome has: its traffic goes through the same gate (CodeWorks' own addresses are refused), and it has no extensions and no Cast or device discovery. **Downloads** are not collected for the job while you have the wheel: Chrome saves them in the box's normal Downloads folder, so take what you need from there. If CodeWorks is killed hard (out of memory, say), the plain Chrome and the screen sharing are started so they die with it, and anything that is somehow left is found and ended at the next start.

A job that finishes, stops or loses its session while you have the wheel hands the wheel back at once (its page is not opened again), and the pane stays with its **Hand it back** button until that has happened.

It needs the program **x11vnc** on the box (the clean server install adds it). Without it the button explains what to install. The screen sharing has no password and listens on no network address at all: it can only be reached through CodeWorks' own login-protected connection.

## What each part does

- **The live picture** (left): the console job's browser tab that is working now. You can only watch: your clicks and keys don't reach it, and the window sends it nothing at all, not even its size: the page keeps its own fixed size (1440 by 900). A line above the picture shows the page's title and address (a long address is cut short with …; point at it to read all of it), then **Zoom 100%** and **Take the wheel** (see above). With no job running it says **No console job running** and names the last job and its state.
  - **Fit** (how it starts): the whole page always shows, centred, shrunk or grown to fit the window with its shape kept, with plain bands above and below (or left and right) where the window's shape differs from the page's.
  - **Zoom 100%**: click it to see the page at its real size. When the window is smaller than the page, scroll around it: the mouse wheel moves up and down, Shift with the wheel moves left and right, the scroll bars work, and you can drag the picture with the mouse (the pointer turns into a hand: push the left button down on it, move, then let go) or with a finger on the tablet. It is the page's real size whatever text size the window is set to. The button then says **Fit** (and shows blue); click it to see the whole page again. Only your view moves: the page in the helper's browser is never scrolled or touched, so it can't get in the helper's way. Each browser remembers which of the two you picked last (a private window starts at Fit). While you have the wheel the picture is the plain Chrome's screen instead, always fitted, and there is no Zoom 100% button.
  - Before 2026-10-29 the picture could sit off-centre and be cut off on the right on a page with a very long address (Google's sign-in pages have them); it now always fits.
- **The bar between them**: drag it left or right to size the browser picture against the History. The window remembers where you left it.
- **History** (right, beside the picture): one line per job with the time it was asked for, the session's name, the site, the title and its state: **Waiting for your approval**, **Working**, **Done**, **Declined** or **Stopped partway** (you pressed **Stop**, or the session ended before the job was finished, or before you decided on it). A declined job and a stopped one are kept too; a stopped job lists what it had already changed. The window updates the moment a job changes and checks every 5 seconds.
- **The card in the Conversation window**: the plan with **Approve** and **Decline**; then the progress with **Stop** (and, for a job your own message approved, **Approved by your message: "…"**); then the result. A declined job shows "You declined this job. Claude was told no, and nothing was changed."
- **Settings › Console helper**: the **Sites** list (empty to start; type a name and an address that starts with http:// or https:// and click **+ Add**, **✕** removes one; each change is saved at once).


## Tips and limits


- **The browser is a normal Chrome** (Google Chrome where it is installed, with WebGL on the box's graphics chip where there is one it may use) and never tells websites it is automated: a job's page has a window of its own, 1440 by 900 inside, and carries none of the remote-control tool's code (see [Browser window](help:browser), Tips and limits). For a human check, take the wheel: the plain Chrome you drive is the same Chrome, drawing the same way, with no remote control attached at all.
- **Pop-up windows:** a window the site opens (a sign-in or consent window) becomes the page the live picture shows while it is open. If one is left open or gets stuck, the helper can close it itself: it closes only that job's pop-ups, never the job's own tab, and carries on in the job's tab.
- **Keeps notes per site:** the helper writes down where things are on each site, so later jobs go straight to the right page and setting.
- **Keys:** the helper puts the keys where the project needs them, and the History says where each went. With the [Key ring](help:key-ring) on (Settings › Features, Safety), each key also gets a card in the window's **Keys** tab: what it is, where it is kept, what it can do and when to rotate it.
- **Never a key's value:** a job's title or plan, a History line, a job's summary or a site's notes that look like they hold a key or a password are refused (since 2026-11-02, whether or not the [Key ring](help:key-ring) is on), with what tripped the check: the helper is told to say where the key is kept instead, and nothing of it is saved (a refused summary leaves the job open). A step or error line the browser reports that looks like one is kept as "not kept here". A text sent far longer than what is kept (notes or a summary over 64 KB, a History line many times its 1,000 characters) is refused as too long. Over-hiding is on purpose: an id or UUID next to a word like key, token or secret is refused too. Ordinary words and names pass (since 2026-11-12): a token's name after the word token, made of words and ending in a full date (like my-app-2026-11-12), a file path, a list after Scopes: or Permissions: (droplet:create, vpc:read), and the words password or temporary login in a sentence. Real-looking secrets are still refused: long random strings, known key starts (dop_v1_, sk-ant-, ghp_, AKIA, re_), private key blocks, password=value pairs, a value after "password: temporary" or "secret: the" (those filler words count as wording only when the text ends there, or a full stop, comma or the like, or a word such as login, link, email or page comes next, and plain short words follow: "password: the dragon" is refused), and a "scope" named after a secret (token:read, password:set, pw:set, cookie:set) or with a value stuck right to it (droplet:read/...). The check reads one word at a time, so a key cut into pieces by spaces, or a weak password inside a sentence, may get through.
- Every project can use the console helper for itself (any project can use any part of CodeWorks). A job opens any address but CodeWorks' own.
- At most 4 console jobs can run at once, across all your projects; approving a fifth says why it can't open its page.
- One job per session at a time: a new request replaces the one still waiting, and is refused while another is being done.
- Nothing is lost when a job stops partway: its changes so far stay in the History.
- A job's History is kept for good (up to 500 jobs per project; the oldest finished ones go first).

## Related

- [Settings](help:settings)
- [Browser window](help:browser)
- [Question cards](help:question-cards)
- [Everything waiting on you](help:waiting)
- [Conversation window](help:conversation)
