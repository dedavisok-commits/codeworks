---
id: installed-app
title: CodeWorks as an app on the PC
kind: feature
covers:
  - web/src/win/Shell.tsx
  - web/src/main.tsx
  - web/public/manifest.webmanifest
  - web/src/shell/Overlays.tsx
  - web/src/panels/NeedsYou/logic.ts
  - web/src/panels/NeedsYou/dismissed.ts
  - web/src/panels/Settings/index.tsx
  - web/src/win/parts/PageBoundary.tsx
  - web/src/lib/lazyPage.ts
  - web/src/lib/ws.ts
  - server/src/ws.ts
  - server/src/lib/build.ts
keywords: install, install as app, installed app, app window, own window, taskbar, desktop app, pwa, notifications, desktop notifications, browser notifications, notification permission, alerts, new version, update, reload, full screen, title bar, certificate
screenshots: v2-app-step-install.png, v2-app-step-notifications.png, v2-app-step-new-version.png, v2-app-connection-dot.png
stamp: 1d2739bf00bc
---
# CodeWorks as an app on the PC

Installed as an app, CodeWorks runs in a window of its own with its own taskbar icon, like Excel, instead of in a Chrome tab. It can show Windows notifications when a session needs you, and it tells you when a new version of CodeWorks is ready.

## How to open it

- Install: click the **Settings** tab in the menu bar, then **Install as app** among the commands beside it. The button shows only while CodeWorks is open in an ordinary Chrome tab.
- Notifications: the **Settings** tab, the "Appearance and terminal" card: **Browser notifications** and **Notification permission**.
- The new-version notice appears by itself at the right of the menu bar.

## Walkthrough

1. **Open CodeWorks in Chrome** at your CodeWorks address, through its [door](help:door): `https://<your address>` behind Cloudflare (sign in on Cloudflare's page first, for example with **Sign in with Google**), `https://<your server's tailnet name>:743` on Tailscale, or `http://localhost:7443` with the SSH tunnel open. Sign in with your CodeWorks password.


2. **Install it.** Click the **Settings** tab, then **Install as app**, and confirm Chrome's question. If Chrome hasn't offered to install it yet, CodeWorks tells you the way instead: "In Chrome: click the install icon at the right end of the address bar, or menu ⋮ → Cast, save and share → Install page as app. (Trust the CodeWorks certificate first.)"

   ![2: the Settings tab, and Install as app among its commands (the rest of the menu bar is hidden here)](shot:v2-app-step-install.png)

   On an Android tablet or phone, open the same address in Chrome and sign in, then tap **⋮** at the top right and **Install app** (or **Add to home screen**, then **Install**), and **Install** again in the box Chrome shows. CodeWorks then has its own icon on the home screen and opens without Chrome's address bar.

3. **Use the app window.** CodeWorks opens in its own window. Pin it to the taskbar (right-click its taskbar icon, Pin to taskbar) so it is one click away. Everything works as in the tab, with all the room for CodeWorks.
4. **Turn on notifications.** On the Settings page, make sure **Browser notifications** is ticked (it is unless it was turned off). Next to **Notification permission**, click **Request permission** and choose Allow when Chrome asks. The permission should now read "granted".

   ![4: Browser notifications ticked, the permission reading "granted", and Request permission (greyed out once it is granted)](shot:v2-app-step-notifications.png)

5. **Leave it open.** With CodeWorks open, even minimised or behind other windows, Windows shows a notification when a session starts needing you; click it to bring CodeWorks to the front on that session.
6. **Take a new version when you're ready.** When CodeWorks has been updated on this server, a green **New version available · Reload** button appears near the right end of the menu bar. Click it when you reach a good moment: the window and its extra screens reload into the new version, and your tabs, windows and typed messages come back.

   ![6: New version available · Reload, near the right end of the menu bar; Reload, the round arrows, is the everyday reload (the rest of the bar is hidden here)](shot:v2-app-step-new-version.png)


## What each part does

**Install as app** (Settings tab): "Run CodeWorks in its own window, like Excel". It asks Chrome to install CodeWorks, or, when Chrome hasn't offered that, tells you how. It is hidden inside the installed app itself.

**The app window**

- The menu bar is CodeWorks' own top bar. When Chrome hides its title bar for the app, CodeWorks' bar takes its place: drag the window by an empty part of the bar, and Windows' minimise, maximise and close buttons sit at its right end.
- The window's title is "CodeWorks", or "(2) CodeWorks" when two sessions need you or have stopped on an error, so the taskbar shows it too.
- **Full screen** (on the Settings tab, and the button near the top right): fills the whole screen; click again (**Exit full screen**) to go back.

**Notifications** (Settings page, "Appearance and terminal")

- **Browser notifications**: "Desktop notification when a session needs you." On or off. The setting is kept on this server, so it is the same on every device, but each browser still needs its own permission (next line).
- **Notification permission**: what this browser allows: granted, denied, default (not asked yet) or unsupported. **Request permission** asks for it; it is greyed out once granted, or when the browser can't show notifications at all. When it says denied: "Blocked: allow notifications for this site in the browser's site settings."
- With both on, CodeWorks can show:
  - "*name* needs you", with what Claude is asking; a click brings CodeWorks to the front and opens that session;
  - "*name* hit an error", when a session stops on an error;
  - "CodeWorks: an error came back", when an error you marked fixed in the Error inbox shows up again ([Error inbox](help:errors));
  - "CodeWorks: context nearly full", when a session's Context gauge turns red ([Handoff](help:handoff));
  - "CodeWorks: a session may be stuck", with the session's name and what was seen, when a working session shows a sign of a stall ([When a session may be stuck](help:stuck));
  - "CodeWorks: sessions vanished at once", with how many and their names, when tmux stopped listing two or more sessions at the same check ([The menu bar](help:top-bar)).

**The new-version notice**: **New version available · Reload**, green. It appears in every open CodeWorks window once a new version is on this server. Clicking it saves the layout changes still waiting, then reloads this window and its extra screens, so they all run the same version.

**Reload** (round arrows, near the top right): "Reload CodeWorks (same as Ctrl+R)". The extra screens stay open and wait for the main window to come back.

**The connection dot** (left of the menu tabs): green while connected to this server, red ("Reconnecting…") while CodeWorks restarts or the network is down; it reconnects by itself: it tries again every few seconds (never waiting more than 5 seconds), and at once when the network or the tab comes back.

![The connection dot, just right of the CodeWorks name (the label under it): green while connected, red while reconnecting](shot:v2-app-connection-dot.png)


## Tips and limits

- Notifications come from the open CodeWorks window itself: when no CodeWorks window is open on the PC, none arrive.
- [Test sessions](help:glossary#test-session), the ones CodeWorks' own automatic tests start, never send a notification or count in the window's title. The same goes for sessions you hid on Home (until its **Show them** switch is on, on that device).
- They fire only when something changes: one for each new question or failure, none for what was already waiting when the window opened.
- CodeWorks never plays a sound; it flashes instead (the menu bar's alerts, the tabs).
- The app belongs to the address it was installed from. An app installed from one address and one installed from another address of the same server are two separate apps, each with its own sign-in.
- Chrome installs only from a secure address, and every door's address is one: behind Cloudflare and on Tailscale it has a public certificate that needs nothing, and Chrome counts http://localhost as secure.
- Behind Cloudflare, Chrome reads the app's details (its name and icons) with your Cloudflare sign-in, so it offers Install only once you are signed in there. When that sign-in runs out, the app shows Cloudflare's sign-in page: sign in again and CodeWorks comes back.


- CodeWorks checks for a new version every 15 seconds, and whenever a window reconnects. Until you click Reload, the window keeps running the version it started with. If it needs a part of the old version that is gone, it reloads by itself once; a page that still fails shows "Something went wrong on *page*" with **Reload** and **Try again**, never a blank page.
- The text size and the theme are on the same Settings tab: **Bigger**, **Smaller**, **Automatic**, **Light**, **Dark** ([Settings](help:settings)).

## Related

- [Start here](help:start)


- [Settings](help:settings)
- [The menu bar](help:top-bar)
- [Screens on more monitors](help:screens)
- [Sending files from the phone](help:phone-page)
