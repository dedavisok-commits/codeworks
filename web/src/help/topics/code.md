---
id: code
title: Code window
kind: window
covers:
  - web/src/win/parts/Code.tsx
  - web/src/win/parts/code.ts
  - server/src/services/code/
  - server/src/routes/code.ts
  - web/src/win/views/code.tsx
  - deploy/install/pins/
keywords: code, code window, editor, code editor, debugger, debug, breakpoint, code-server, coder, open vsx, openvsx, add-on, add-ons, extension, extensions, install add-on, python, debugpy, basedpyright, clangd, codelldb, rust, c, c++, php, xdebug, phpactor, git blame, javascript, typescript, claude code add-on, open in a new tab, reload, mit licence, licence, not microsoft
screenshots: v2-code-step-editor.png, v2-code-step-addons.png
stamp: f03ed4fbe273
---
# Code window

A full code editor and debugger for the project, inside CodeWorks: a file tree, tabs, search across the project, a terminal, and a debugger that stops at a line you pick (a *breakpoint*) and shows the call stack and the values. (New on 2026-10-30.)

This window runs [code-server](help:glossary#code-server), free open-source software by Coder under the MIT licence. It is installed at no charge, under its own licence. It is not a Microsoft product. code-server is built from Microsoft's open-source Code - OSS project; CodeWorks is not affiliated with or endorsed by Microsoft or Coder. Microsoft, Visual Studio and Visual Studio Code are trademarks of the Microsoft group of companies.

## How to open it

- In the **Sessions** tab, with a session's [worksheet](help:glossary#worksheet) open, click **Add window** in the menu bar and choose **Code**. The new window floats in the middle of the worksheet with a dark teal header. It never opens by itself. It is also a tab of the ready-made **Code** group (Add window › Window groups), and a project with nothing saved opens with that group in its standard layout (see [Window groups](help:window-groups)).
- Or turn a window you already have into it: click the name at the left end of that window's header (the name with ▾) and choose **Code**.

It opens the folder of the project the worksheet's session was started in, so each project gets its own editor. A session started in a folder that isn't a project has none: the window says "This folder isn't a project".

## Walkthrough

1. Open the window in a worksheet of the project. The bar at the top says what it is: "Code · runs code-server (free, open-source, MIT, by Coder) · not a Microsoft product".
2. **Editor** shows the editor on the project's folder. A folder opens in Restricted Mode until you trust it (a bar across the top says so): nothing in the folder runs by itself, and debugging and most add-ons wait. Click **Manage** in that bar, then **Trust**, once per folder; do this for your own projects, not for code you only want to read.
   ![1: the bar saying what the window runs; 2: the editor on the test project, with its files on the left; 3: Add-ons; 4: Reload and Open in a new tab](shot:v2-code-step-editor.png)
3. **Add-ons** lists the editor [add-ons](help:glossary#add-on-extension) CodeWorks has checked, each at one exact version from [Open VSX](help:glossary#open-vsx) (CodeLLDB from its author's own release page): its name, what it gives you, its version, licence and publisher, and what the check found. **Install** adds one (and any add-on it needs first), **Remove** takes one away, and **Update** shows when the list has moved on to a newer checked version than yours. An add-on another one needs can't be removed first: the window says which.
   ![3: the checked list, with Installed marks, Install and Remove; the Claude Code row's note; the line saying the editor's own store is turned off](shot:v2-code-step-addons.png)
4. **Reload** loads the editor again (what you typed is kept: the editor saves to the files as usual). **Open in a new tab** opens the same editor on its own in a new browser tab, still behind your CodeWorks sign-in.

## What each part does

- **The bar**: what the window runs, and the buttons **Editor**, **Add-ons**, **Reload** and **Open in a new tab**.
- **Editor**: code-server on the project's folder. Everything in it works the way that editor does: the Run and Debug view, the terminal (it runs on the server as your user), source control, search and settings. Your settings and add-ons are yours, the same in every project.
- **Add-ons**: the checked list. Add-ons for Python (language support, the debugger and basedpyright), C, C++ and Rust (clangd and CodeLLDB) and PHP (Phpactor and the Xdebug debugger) come already installed; JavaScript and TypeScript debugging is built into code-server. **Add-ons you installed another way** lists ones that aren't on the list (put there from the editor's terminal, say).
- **Claude Code add-on**: Anthropic's own add-on is on the list but never installed for you: "Not installed for you: Anthropic's own add-on; install it yourself if you want it, under Anthropic's terms." You sign it in with your own Claude account.
- When code-server isn't installed the window says so and how to add it; when it is installed but stopped, it shows the command that starts it, with a Copy button. It checks again every few seconds and shows the editor once it runs.

## Tips and limits

- The store inside the editor is turned off: "CodeWorks only offers add-ons it has checked." Microsoft's own add-on store is never used, and add-ons Microsoft allows only in its own products (Pylance, its C/C++ add-on, Live Share and the like) are never offered.
- code-server has no port of its own: it listens on a private socket inside the server, so the only way in is this window or its new tab, and only with your CodeWorks sign-in. Signing out of CodeWorks closes its connections within seconds.
- The editor's built-in AI chat (from Code - OSS) is turned off at first, because CodeWorks' assistant is Claude; you can turn it on in the editor's settings.
- The editor's terminal has your full access on the server, the same as a CodeWorks terminal. An add-on you install runs with that access too, which is why the list is checked.
- One code-server serves every project; each Code window shows its own project's folder.
- PHP Debug needs PHP's Xdebug on the server to stop at breakpoints. A server with LAMP gets it with code-server, and it starts only for a request carrying that server's own random trigger value. In the Run and Debug view, **Run this PHP file** has the value already; for a web page add `?XDEBUG_TRIGGER=<value>` to its address (the value is in the `launch` part of your editor settings). On a server whose PHP also runs other sites, adding Xdebug is your choice: it loads into every PHP request.
- Phpactor gives PHP code help; it runs on the server's own PHP, so it needs PHP's command line and mbstring.
- C and C++ code help needs clangd; the install puts Ubuntu's clangd on the server.

## Related

- [Files window](help:files): quick edits without the full editor
- [Windows in a worksheet](help:windows)
