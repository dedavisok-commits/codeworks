---
id: share
title: Share a preview
kind: feature
feature: share
covers:
  - server/src/features/share/
  - web/src/features/share/
stamp: a04833ee5e3c
keywords: share, share link, share a preview, show a friend, show a customer, temporary link, email code, one-time code, cloudflare, quick tunnel, protected quick tunnel, cloudflared, allowed-mail, preview, dev server, stop sharing, portfolio, freelancer, student
---
# Share a preview

A **Share** button in the Preview window's toolbar gives **one person** a temporary [share link](help:glossary#share-link) to your project's running dev server. When they open it, Cloudflare sends a one-time code to the email address you gave, and only that address gets in. No Cloudflare account or key is needed on the server. Use it to show a friend your portfolio site, or a customer a draft, without giving them a CodeWorks login.

Share works only on a **clean** CodeWorks server installed from its package, running as its service, with its door set up (the installer's door settings, or the Cloudflare Access settings of a server reached through Cloudflare). On a home server, a test copy or a copy run from the source folder it never makes a link and the button doesn't show: such a server is kept off the public internet. There is no Publish (a real, lasting address): only Share is built.

## What a link exposes

Read this before you share:

- The person sees **everything that dev server answers**. A dev server can hand out any file the server's user can read, and anything it passes requests on to (another program, a database, an outside service), and whatever its pages can do (forms, logins, saving to its database).
- Visitors reach a small forwarder CodeWorks runs in front of the dev server, never the dev server itself. On every request it blocks the common secret paths: anything whose name starts with a dot (`.env`, `.git`, `.codeworks`, `.claude`), Vite's `/@fs/` (files by their full path), database files (`.sqlite`, `.db`) and private keys by their usual names. It is not a wall: a file under another name, or one the dev server serves on its own terms, still goes out.
- The link reaches only that dev server through the forwarder: not CodeWorks' own pages.
- The email address you type goes to Cloudflare, which sends the code.
- Cloudflare calls these quick tunnels a testing tool: no uptime promise, a limit on requests at once, and pages that stream live updates may not work. The link's address is new every time.

## How to open it

- In the **Preview** window, press **Share** (in the toolbar). It shows **Share (1 live)** while a link is live (a link still starting or checking isn't counted), and keeps that count current while the dialog is closed.
- The switch is in Settings › **Features**, under **Server** (Share a preview). It starts **off** in both editions: turn it on to use it.
- The server needs `cloudflared`: the standalone installer's `share` option installs it (`--with share`); a server reached through Cloudflare has it already.

## Walkthrough

1. Start the project's dev server (for example `npm run dev`).
2. In **Preview**, press **Share**.
3. Under **Dev server**, pick the server. Only this project's own dev servers that CodeWorks recognises are listed: never an Apache site, a port you only named, or another user's program.
4. Type **their email address** (one address) and pick how long: 15 minutes, 1 hour or 4 hours.
5. Press **Make the link**. CodeWorks checks first, then starts the link: **Starting**, then **Checking that the link asks for the email code**, then **Live**, with the address and a **Copy link** button.
6. Send the address to the person yourself (CodeWorks sends nothing).
7. Press **Stop sharing** when they are done. It also ends by itself when its time is up. Pressed while the link is still starting, the link is never made.

## What each part does

- **Share** (toolbar): opens the dialog. It shows only where Share works, and counts the live links (only those already Live), checking again every few seconds while a link is starting and every 15 seconds while one is live. It does not show in a session working in its [own copy](help:own-copies): a copy's dev server is not the project's own, so it is never shared.
- **Dev server**, **Their email address**, **For**: what is shared, with whom, and for how long. The server checks all three again.
- **Make the link**: runs the checks below, then starts the link.
- Each link's row: who it is for, the port, its state (Starting, Checking, Live until a time, or Ended with why), the address while live, **Copy link** and **Stop sharing**.
- The dialog refreshes its list as it opens, every 2 seconds while a link is starting or being checked, and every 15 seconds while one is live. A dev server that started since the toolbar last looked shows up there. If a refresh fails (a moment without a connection), the dialog keeps the last list, with its **Stop sharing** buttons, says it couldn't refresh, and tries again on its own.

## Tips and limits

Every check fails closed: if it can't be sure, there is no link.

- **Before the link:** the port must still be this project's own dev server, with a listening socket CodeWorks can name (so it can tell later whether the same program still holds it); `cloudflared` must be installed and know email-protected links (read from its own help; if that help run fails or takes longer than 10 seconds, you are told to try again, and the failure isn't remembered); and CodeWorks asks the dev server for files it must never hand out (`.env`, `.git/config`, `.git/HEAD`, `.npmrc`, `.htpasswd`, private keys). If the server hands one out, nothing is shared and you are told which. This finds known mistakes only: **no known problems found is not the same as safe**. For a closer look at your code first, use [Second look](help:second-look).
- **After the link appears:** until this check passes, the forwarder passes nothing on. CodeWorks asks the link from outside, with no login and an ordinary browser's user agent, for a random address. The link is kept only when that request never reached the forwarder and the answer sends the visitor to Cloudflare's sign-in (a redirect to `login.trycloudflare.com/authorize`, which is what a real link answered on a test server, or to `<name>.cloudflareaccess.com/cdn-cgi/access/`). Any other answer ends the link at once; no answer within a minute ends it too.
- **Tried on a real test server:** a protected link to a dev server there, asked from another network with no login, for the home page, a random address and `/.env`, sent every request to Cloudflare's email sign-in, and none of them reached the dev server.
- **A live link ends** when its time is up, when you press Stop sharing, the moment the program on that port stops or is replaced (the forwarder checks on every request), when `cloudflared` stops, when Share is turned off, and when CodeWorks stops or restarts. Ended links stay in the list for 30 days with why they ended, without their address.
- At most 3 links are live at once on the server, and one per person per dev server.

Only you make a link, from your own browser. CodeWorks gives a session no way to make, list or end a link: there is no tool for it, and the route refuses a call from a session's programs. Stopping a link needs only your login. Know this: once `cloudflared` is installed, a session (or anything run as the server's user) can run it itself and open a tunnel of its own without the email check; that is outside CodeWorks, and nothing in Share can stop it.

## How it works

`cloudflared tunnel --url http://127.0.0.1:<forwarder's port> --allowed-mail=<address>` runs inside bubblewrap (no bubblewrap, no link): it sees no CodeWorks data, no project and no key, only the network, and it is ended three ways (CodeWorks' timer, a hard time limit three minutes later, and the sandbox ending with CodeWorks). Its `--url` is Share's forwarder on a loopback port of its own, never Preview's door, so the visitor gets no CodeWorks cookie; the forwarder also takes Cloudflare's sign-in token off before a request goes to the dev server, and ends its request to the dev server when the visitor goes away or the link ends, so a page that streams doesn't keep a connection open after it. Nothing opens a port to the outside: the link goes out through Cloudflare. While a link runs, cloudflared and the forwarder each listen on a loopback-only port the system picks (cloudflared's metrics page, when this cloudflared takes `--metrics`).

## Related

- [Preview window](help:preview), where the button is; [Second look](help:second-look), for a review of your code before you share.

Where it lives:

- Server: `server/src/features/share/` (rules.ts the limits and checks, here.ts where Share may work, forwarder.ts the forwarder, tunnel.ts cloudflared in its sandbox, manager.ts the links, store.ts, routes.ts).
- Web: `web/src/features/share/` (the Preview button and its dialog).
- The installer step: `deploy/install/steps/145-share.sh`.
