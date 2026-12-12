---
id: preview
title: Preview window
kind: window
covers:
  - web/src/panels/Preview/index.tsx
  - web/src/panels/Preview/ports.ts
  - server/src/services/previewProxy.ts
  - server/src/services/previewPass.ts
  - server/src/routes/preview.ts
  - server/src/services/localSites.ts
  - web/src/lib/links.ts
  - web/src/win/views/preview.tsx
slots: preview.button
keywords: preview, mark up, draw on the page, red pen, highlighter, numbered notes, snap before, before and after, compare, remembers page per project, only web server, port box filled, dev server, port, localhost, live reload, npm run dev, vite, uvicorn, 8000, detected ports, name a port, mentioned by Claude, 7444, blank preview, preview shows nothing, see the app Claude is building, no web pages detected
screenshots: v2-preview.png, v2-preview-step-toolbar.png, v2-preview-step-path.png, v2-preview-step-page.png, v2-preview-step-snap.png
stamp: 8ff9cb807cb1
---
# Preview window

The Preview window shows a web app that is running on this server on a [port](help:glossary#port) of its own, right inside your worksheet: a [dev server](help:glossary#dev-server) Claude started with `npm run dev` on port 5173, say, or a Python web app on port 8000. It is made for watching what Claude builds while Claude builds it: when the app supports live reload, the page updates by itself each time Claude saves a change.

It does not show [Apache](help:glossary#apache) sites on the normal web port (80), files, or sites on other machines or the internet. That includes the project folders that Apache serves at addresses like http://10.0.0.5/test/: those open in the [Browser window](help:browser), and the **Open in Browser window** button (in the empty Preview window, and under a refused port's warning) takes you there. If the Preview never shows you anything, see **When the Preview stays empty** under Tips and limits below.

Making the list of ports sends nothing to any program: it is read from what this server says is listening (and which program holds each port) and from Apache's settings. A program gets a request from the Preview only when you open a page, or when a Preview window comes back and opens its own last page again, which it does only under strict rules: in the last Preview window you opened a page in, on a web server CodeWorks recognises, and only while the very same program still holds that port (see **The page it remembers** below). That matters because some programs stop working after the first request they get: a Google Drive sign-in waiting for its answer, for example, quits as soon as it is asked for its front page.

## How to open it

- In the standard layout the Preview is the front tab of the Web group, at the bottom of the right-hand column (green header, **Preview**). **Sessions** › **Layout ▾** › **Reset to standard layout** puts that layout back, in place of the windows the worksheet has now.
- Otherwise: **Sessions** › **Add window** › **Preview**. The new window floats in front of the others; drag it by its header to dock it (see [Windows](help:windows)).
- Or click the title on any window's header and pick **Preview** from its ▾ menu: that window becomes a Preview.

The Preview works in every session, in a project or not: it shows a port on this server, not a session's files. The session decides which project's ports come first in the list, and which ports Claude mentioned are added to it (only the ones Claude mentioned in this session).

## Walkthrough

1. Get the app running. Ask Claude to start it so you can see it in the Preview and to tell you its port, for example: "start the dev server and give me the port". Dev servers usually take a port like 5173 or 3000.
2. Open the **Detected ports…** list and click the port. Each entry reads port, project, then what it is, for example "5173 · myapp · Vite dev server" or "8000 · myapi · web app (uvicorn)". Clicking one loads it at once.
3. Or type the number in the **port** box (the small box on the left) and press **Go** or Enter. Typing a port always works, listed or not, as long as it is one the Preview may show (see **Is it a port the Preview refuses?** below).

   ![2: the Detected ports… list (a browser dropdown: click it and pick a port); 3: the port box with a number typed in it, and Go; 4: the path box](shot:v2-preview-step-toolbar.png)

4. To start on a page other than the app's front page, type its path in the box next to the list, for example `/admin` or `/orders?id=7`, and press **Go**. A path starts with `/`; CodeWorks puts it in front when you leave it out.

   ![4: a path typed in the path box, then Go: the app opens on that page](shot:v2-preview-step-path.png)

5. Use the app in the window as in a browser tab: click, type, scroll.

   ![5: the app live in the window, as in a browser tab; 6: Reload; 7: Pick; 8: Snap before; 9: Open in new window](shot:v2-preview-step-page.png)

6. When Claude changes the code, the page updates by itself if the dev server has live reload. If it doesn't, press **⟳ Reload**.
7. To show Claude what to change, press **⌖ Pick**. The port and path you opened (not a page you clicked through to inside the app) open in the worksheet's Browser window with Pick switched on: click the things to change and write a note on each (see [Browser window](help:browser)). To draw on the page instead (circle, highlight, numbered notes), press **✎ Mark up**: the page opens there the same way with the mark up tools on it (see [Mark up a page](help:browser#mark-up-a-page)).
8. To check a change Claude makes, press **◧ Snap before** first, then ask Claude for it: when Claude's turn ends, the page here reloads and the Before / after view shows it before and after, with the changed parts outlined (see [Before and after view](help:before-after)).

   ![8: after Snap before: the bar says when the before picture was taken and that the after picture comes when Claude's turn ends; Compare now and Discard are beside it](shot:v2-preview-step-snap.png)

9. To see it bigger, press **Open in new window ↗**: the port and path you opened open in their own browser window, or a tab, as **Settings** › **Open links in** says.
10. Switch to another worksheet and back: if this is the last Preview window you opened a page in, and the page is on a web server CodeWorks recognises that is still running, the window opens it again by itself, from the port and path you opened (not the page you had clicked through to inside the app). Otherwise the port and path wait in the boxes for **Go** (see **The page it remembers** below).

![The Preview window showing a test page loaded from a port](shot:v2-preview.png)

## What each part does

The toolbar, left to right:

- **port** box: the port number to show. It takes digits only; Enter loads it.
- **Detected ports…**: the ports you can pick (what it lists is explained below). It says **No web pages detected** when there are none. It looks again every 10 seconds and each time you open it. Point at an entry to see how it was found.
- **path** box (it shows `/` when empty): the page within the app. Enter loads it.
- **Go**: loads the port and path, and makes them this window's page (see **The page it remembers** below).
- **✎ Name**: gives the port in the port box a name of your own ("Name for port 5173 (empty = automatic):"). The name shows wherever CodeWorks lists ports: here, the Browser window's **Project pages** and its list of sites, and the Design board's **Import page**. A port you named is listed whenever something listens on it at 127.0.0.1 or on all addresses, whatever that program is, except CodeWorks' own ports, the ports the Preview refuses and the ports that are never web pages (such as 5432). Leave the name empty to go back to the automatic name. Greyed out until a port is typed.
- **⟳ Reload**: loads the last port and path you opened (with **Go** or the list) again; a port or path typed since without pressing **Go** isn't used. It goes back to that path, not to the page you clicked through to inside the app.
- **⌖ Pick**: opens the port and path you opened (http://localhost with that port and path) in the worksheet's Browser window with Pick on (or in the Browser window that shows this session on another screen). If there is none, one is added here, floating.
- **✎ Mark up**: opens the port and path you opened in the worksheet's Browser window, the same way, and starts Mark up there once the page has loaded: a picture of it to draw on with a red pen, a highlighter and numbered notes (see [Mark up a page](help:browser#mark-up-a-page)). When that Browser window shows the page already, Mark up starts on it as it is, without reloading it. While Mark up is already open there, both buttons wait: "Mark up is open in this window: close it first, then press Pick or Mark up in the Preview window again." 
- **◧ Snap before**: CodeWorks' own browser (the Browser window's Chrome) opens the port and path you opened at this window's size and takes a picture of it, the before picture of the [Before and after view](help:before-after). When Claude's next turn ends, the page here reloads, is photographed the same way again and the view opens over it. It says "Taking it…" while it works.
- **Open in new window ↗**: the port and path you opened, in a separate browser window or tab.
- **Accessibility check**: added by a feature (Settings › Features › Engineering); lists accessibility problems on a page of your project. It does not need a page opened here. See [Accessibility check](help:a11y-check).
- **⟳ Reload**, **⌖ Pick**, **✎ Mark up**, **◧ Snap before** and **Open in new window ↗** are greyed out until a page has been opened.

Under the toolbar:

- A warning when the port can't be shown, saying why, with an **Open in Browser window** button; every warning ends with "The Apache sites on port 80 open in the Browser window." For example "Port 80 is Apache's: its sites don't show in Preview, which only shows apps on ports from 1024 up.", "Port 7600 is CodeWorks' own (7600-7699): CodeWorks can't show itself in Preview." or "Port 3306 is MariaDB, the database, a service Preview never connects to." Pressing **Go** with the port box empty gives the same warning: "Type a port number first (from 1024 up), or pick one in Detected ports."
- A note after you pick a port Claude mentioned that isn't listed otherwise (see below), saying what Claude mentioned and that **Go** opens it.
- Notes about the before and after pictures, like "Before picture taken. Now ask Claude for the change: …", and a bar while there is a before picture: when it was taken, "The after picture is taken when Claude's turn ends." while it waits, **Show**, **Compare now** and **Discard**. A picture that couldn't be taken says why in the warning line.
- The Before / after view, over the page, when an after picture has been taken.
- The page area: the app itself. Until a page is open it shows **Preview a web app running on this server**: what the Preview is for, what **Detected ports** lists, that the Apache sites on port 80 open in the Browser window, and an **Open in Browser window** button. When a page is waiting in the boxes, it starts with "Port 5173 is in the port box: press Go to open it." (with the path, when there is one), followed by when a page comes back by itself; when the boxes hold the project's only web server, it says that instead (see **The page it remembers** below).

What **Detected ports…** lists:

- **Web servers CodeWorks recognises**, run by you, in any project: Vite, uvicorn (a Python web app on port 8000, say), PHP's built-in server (`php -S`), Python's http.server and about 40 others, recognised from the command that started them. Each reads port, project, what it is: "5173 · myapp · Vite dev server". One run from a folder outside every project reads "port · what it is (in /its/folder)". One run from an [own copy](help:own-copies) reads port, project › copy, what it is: "5174 · myapp › copy-1 · Vite dev server". Pointing at it says "… run from /its/folder; recognised from its command line, nothing is sent to it until you open it", then the command.
- **Apache's sites on ports from 1024 up**, from Apache's settings: "port · project · Apache site", or "port · Apache site (/its/folder)" when the folder is in no project. Pointing at one says "an Apache site, listed from its config" and the site's settings file, name and folder.
- **Every port you named** with **✎ Name** that something listens on at 127.0.0.1 or on all addresses, whatever that program is, under your name (never CodeWorks' own ports, the ports the Preview refuses, or the ports that are never web pages, such as 5432). Pointing at one says "listed because you named its port" and why it wouldn't be listed otherwise.
- **Ports Claude mentioned** recently in this session: a port a Bash command Claude ran printed as localhost:NNNN, 127.0.0.1:NNNN or 0.0.0.0:NNNN. Only the latest events count (the last 500 of all sessions after a reload, up to 3000), so an older mention drops off. A listed port Claude mentioned keeps its place and gets "· mentioned by Claude" at the end, for example "5199 · test · Vite dev server · mentioned by Claude"; one that isn't listed but where something is running reads the same way, after the listed ones; one where nothing is running yet reads "5173 · mentioned by Claude, not running". Pointing at one also shows the address Claude gave. A port Claude mentioned that the list never shows (a database port such as 5432, one of CodeWorks' own ports, or one a program holds only on ::1 or the network address) is left out, even though something runs there.
- Picking a port Claude mentioned uses the exact address Claude gave, path and query included (a sign-in page's address ends in something like `/auth?state=…`). On a web server CodeWorks recognises or an Apache site, it opens that address at once, and the path box shows Claude's path. On any other port it opens nothing: it puts that address in the boxes, and a note says why and that **Go** opens it. For a port listed only because you named it: "Claude mentioned http://localhost:53682/auth?state=…. Detected ports lists port 53682 only because you named it (…), so picking it only puts that address in the boxes: if it is a one-time sign-in page, the first request uses it up. Press Go to open it." For one that isn't listed, the note says "Detected ports doesn't list port 53682 (…)" instead. For one where nothing runs yet: "Claude mentioned http://localhost:5173/, where nothing is running yet. Press Go to open it once it is."
- The list puts this session's project first, then the other projects A to Z, then the ports in no project, and last the ports Claude mentioned that aren't listed, by number.

What it leaves out. To show one of the first three anyway, type its port and press **Go**, or name it with **✎ Name** so it is listed. The last three never show in the list, even when named:

- Programs it doesn't recognise as web servers, such as a `node server.js`, a test copy of CodeWorks, Claude Code itself, or rclone (the Google Drive tool, whose sign-in page is one of those one-time pages).
- Programs run by another user or by the system.
- CodeWorks itself: its ports (7443, 7444, 7600 to 7699, and on a server you installed yourself 743 and 744) and any other port its own program holds.
- Ports a program listens on only on the network address, or only on the IPv6 address ::1: the Preview can't reach those (see **How it reaches the app** below).
- Some ports that are never web pages, such as SSH's 22, the database ports 3306, 5432 and 6379, and printing and file-sharing ports.

Pages the page area can show instead of your app (they come from CodeWorks, not from the app):

- **Nothing is listening on port N**: no program answers on that port. "Start your dev server (for example npm run dev) and reload. It may bind to 127.0.0.1 or 0.0.0.0."
- **Sign in first**: "The preview needs your CodeWorks login." Sign in to CodeWorks, then press **⟳ Reload**.
- **No port selected**: the preview address was opened without picking a port in the Preview window first.
- **Cannot preview that**: "The port must be from 1024 to 65535, not CodeWorks' own (7600-7699) and not a blocked service (SSH, mail, MariaDB and the like), and the path must start with /."

### The page it remembers

One browser shows one preview port at a time (see **One port at a time per browser** below), so only one Preview window may bring a page back by itself: the last one you opened a page in, with **Go**, the list, **⟳ Reload** or **Open in new window ↗**. Each Preview window keeps its own last page (the port and path you opened), and when the window comes back (you switch worksheet tabs, move the window, change the grid with **Layout ▾**, or reload CodeWorks in the same browser window), it opens that page again by itself only if all of these hold:

- it is the last Preview window you opened a page in, and the page is still the last one you opened;
- you haven't opened a local link from the [Terminal](help:terminal) since (such a link takes the preview address over);
- the page is on a web server CodeWorks recognises, not an Apache site or a port listed only because you named it (what answers there can change without CodeWorks seeing it);
- **Detected ports** lists that port with the very same program still running on it.

Otherwise the port and path wait in the boxes, with the note "Port N is in the port box: press Go to open it." and the rules above, until you press **Go**. The window decides on the first list it gets: if that list can't be read, the page waits too, and a later look never opens it. **Reset to standard layout**, **Classic 4 × 2** and **Apply template** put new windows in place of the old ones.

A Preview window that hasn't opened a page itself (a new one, one in another session's worksheet, or one that came with a layout reset or a template) fills its boxes for its session's project, as soon as its first list of ports comes, and never opens anything by itself:

- **The last page you opened for this project.** Each project remembers the last port and path you opened in any Preview window of its sessions, in this browser (any tab), so a new session of the project starts with it, and another project's page never turns up there. The note reads "Port N is in the port box: press Go to open it. It is the last page you opened in a Preview window for this project."
- **Else, the project's only web server.** When nothing was opened for the project yet and exactly one web server CodeWorks recognises is running in it (not an Apache site or a port listed only because you named it), that one goes in the boxes, at the address Claude gave for it if Claude mentioned it. If it starts later, it goes in the boxes then, unless you have typed or picked something meanwhile. The note reads, for example, "5173 · myapp · Vite dev server is the only web server running in this project, so it is in the port box: press Go to open it." CodeWorks doesn't open it by itself: it can't tell an app from a one-time sign-in page, which the first request would use up.
- **A session in no project** (a folder session, say) starts with the last page any Preview window in this browser showed, as before.
- **When the first list of ports can't be read** (CodeWorks restarting, say), the window doesn't know its project yet, so it starts with the last page any Preview window in this browser showed, in its boxes only. When a later list names the project and the project has a page of its own (or a single web server), that takes its place, unless you have typed or picked something meanwhile.
- **The Preview page** (a Preview filling the whole screen, outside a worksheet) belongs to the worksheet you were in when you opened it, for as long as it stays open: its list puts that session's project first, and the pages you open there are kept for that project, even if another worksheet becomes the active one meanwhile.

A Preview window's own page always comes first, and only that page, in the last window you opened a page in, ever comes back by itself (the rules above). A localhost link Claude prints in the Terminal still opens at once, since you clicked it. Right after the update that brought these rules, no Preview window brings a page back until you open one once, and no project remembers a page until you open one in one of its Preview windows.

### How it reaches the app

CodeWorks runs a go-between (a [proxy](help:glossary#proxy)) at the address you use for CodeWorks, on port 7444 instead of 7443: for example https://10.0.0.5:7444. The Preview window loads that address; the go-between passes each request on to the chosen port on this server itself (127.0.0.1, "this machine", also called [localhost](help:glossary#localhost)) and passes the answer back. It needs a port of its own because a secure (https) page like CodeWorks can't show a plain http dev server inside it, and because giving the app an address of its own keeps the app's links that start with `/` working. That design explains what the Preview can and can't do:

- It needs your CodeWorks login: signed out, it shows "Sign in first".
- It reaches only programs that listen on 127.0.0.1 or on all addresses (0.0.0.0). A program that listens only on the network address, or only on the IPv6 address ::1, isn't in the list and can't be shown.
- It talks plain http to the app, and the app sees each request come from this server itself, addressed to 127.0.0.1 and its port. The browser's own Origin and Referer headers still name the preview address (https://…:7444), so an app that compares them with its own address may refuse a form sent from the Preview.
- It removes an app's "don't show me inside another page" settings on the way, so most apps show.
- It passes live-reload connections through, so pages update by themselves when the dev server supports it.

## Tips and limits

- While you are [presenting](help:projector) the **Detected ports** list is not drawn (it names web servers of your other projects). The **Port**, **Path** and **Go** boxes stay, so you can still open a page.

- On a new CodeWorks server (the clean edition) the preview has an address of its own: behind Cloudflare one like `https://yourname-preview.example.com`, with its own Cloudflare sign-in (Sign in with Google), which can't show inside the window; behind a private door (see [The door](help:door)) the server's own address with the port 7444 instead of 7443. If the preview stays blank or asks you to sign in, click **Open the preview in its own tab once** above the page, sign in there if it asks (with Cloudflare: **Sign in with Google**), then reload the Preview window. The site you preview there can set its own cookies, but never one for the whole domain (which would reach CodeWorks' own address).
- On a new CodeWorks server, the preview's own pass lasts as long as your CodeWorks login. Once it has run out (signed out, password changed, a day away), whatever an open preview page loads after that (pictures, scripts, its next page) is refused until you sign in again (if asked) and reload the page in the Preview window, which fetches a fresh pass.

### When the Preview stays empty

Go down this list:

1. **Is anything running?** The Preview shows only a program that is running right now. If the list says **No web pages detected**, or your port says **mentioned by Claude, not running**, ask Claude to start the app (and leave it running) and tell you its port.
2. **Is a page waiting in the boxes?** If the window says "Port N is in the port box: press Go to open it" (or that a server "is the only web server running in this project"), press **Go**. A page comes back by itself only in the last Preview window you opened a page in, only on a web server CodeWorks recognises, and only while the same program is still running on its port.
3. **Isn't your app in the list?** CodeWorks lists a program by itself only when it recognises it as a web server. Type its port and press **Go**, or name the port with **✎ Name** so it stays listed.
4. **Is it an Apache site on port 80?** The project folders under your web root are served by Apache on the normal web port, 80 (a folder called test is at http://10.0.0.5/test/, for example). The Preview takes only ports 1024 to 65535, so it can't show them. Press **Open in Browser window** (in the empty Preview window, or under the warning when you typed 80): when the Browser window is empty it lists every site Apache serves here, grouped by project, and its **Project pages ▾** lists them too. Or ask Claude to also run the project on a port of its own above 1023; for a PHP project, PHP's built-in server does that (for example `php -S 127.0.0.1:8090` in the project's folder, when port 8090 is free).
5. **Is it a port the Preview refuses?** It never shows ports below 1024 (the web ports 80 and 443, [SSH](help:glossary#ssh)'s 22 and mail's 25 among them), CodeWorks' own 7600 to 7699, 3306 (MariaDB) or a few other service ports. The warning under the toolbar says which it is. Port 8000 is allowed, so a Python web app on it can be shown. An app on a refused port needs another port.
6. **Does the page say "Nothing is listening on port N"?** The program stopped, or it listens only on another address. Ask Claude to start it listening on 127.0.0.1 or 0.0.0.0, then press **⟳ Reload**. A program that only speaks https on its port can't be shown either: you get this page or an error page.
7. **Does it say "Sign in first"?** Your CodeWorks login ran out. Sign in again, then press **⟳ Reload**.
8. **Is it blank, or a browser error about the connection?** The preview address uses the same [certificate](help:glossary#certificate) as CodeWorks, so the device needs the same trust as for CodeWorks itself.


### Other limits

- **One port at a time per browser.** Every Preview window in this browser, **Open in new window ↗**, and the localhost links you click in the Terminal share one setting for which port the preview address shows. With two Preview windows on two different ports, the one that loaded last decides where the other one's next clicks go. Press **⟳ Reload** in the one you're using to put it back on its own port.
- **Full localhost addresses leave the Preview.** Inside the Preview, an address like http://localhost:5173/page means your own PC, not this server. Links, redirects and requests the app makes with such a full address don't load; the ones that start with `/` do.
- **Picking from the list keeps the path.** Choosing a listed port in **Detected ports…** opens it with whatever path is in the path box. A port Claude mentioned uses the path Claude gave instead (and waits for **Go** unless it is a recognised web server or an Apache site).
- **Apache sites on higher ports** show in the list too, as "port · project · Apache site". The Preview always asks for 127.0.0.1, so on a port that holds several named Apache sites you get that port's first site.
- **Page errors aren't collected.** Errors in a page shown here don't reach the [Error inbox](help:errors). Open the page in the Browser window (**⌖ Pick** does that) to have them collected.
- **Pick and Mark up live in the Browser window.** The Preview's **⌖ Pick** and **✎ Mark up** only send its page there.
- A localhost link Claude prints in the [Terminal](help:terminal) opens through the same preview address, in a new browser window or tab (as **Settings** › **Open links in** says), not in this window.

- **Dev servers button:** when the project has a `.claude/launch.json` (the file Claude's desktop app keeps for how to start a project's dev servers), a **Dev servers** button in the toolbar lists its servers with the exact command to copy and run in a terminal. Preview itself still starts nothing and sends nothing to any port; see [Dev servers from launch.json](help:preview-launch).

## Related

- [Dev servers from launch.json](help:preview-launch)
- [Browser window](help:browser)
- [Before and after view](help:before-after)
- [Terminal window](help:terminal)
- [Error inbox](help:errors)
- [Windows](help:windows)
- [Settings](help:settings)
