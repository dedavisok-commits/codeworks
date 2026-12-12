# CodeWorks

CodeWorks is a workspace in your web browser for working with Claude Code. It runs on your own Ubuntu server and puts
your Claude Code sessions, their terminals and conversations, your project's files, a code editor, previews of what you
are building, an error inbox, plans and notes side by side in windows you can arrange. It is meant for students,
teachers, software engineers and hobbyists alike: everything is explained in its built-in Help (the Help menu, with a
walkthrough for every window and feature).

You bring your own Claude account: CodeWorks starts and shows Claude Code sessions, it never resells or shares Claude
usage, and each person signs in to Claude with their own account.

## What you need

- An Ubuntu 26.04 server you control (a small cloud server or a machine at home), with root access.
- A Claude account that can use Claude Code.
- One way in from your own computer (the "door"): your own Tailscale tailnet, an SSH tunnel, or your own Cloudflare
  Tunnel with Cloudflare Access. Nothing of CodeWorks is reachable from the internet except through that door, and
  behind it CodeWorks still asks for your password.

## Install

1. Build the package from this source (`./scripts/pack-clean.sh` writes `dist-clean/codeworks-clean-<version>.tar.gz`)
   or use a released package, and copy it to your server.
2. Unpack it and run the installer as root with the door you picked:
   `sudo bash codeworks/codeworks-install --door tailscale --package codeworks-clean-<version>.tar.gz`
   (or `--door ssh`, or `--door cloudflare` with your Cloudflare values; `--help` lists every option).
3. At the end it asks for your CodeWorks password (12 characters or more). You can set it again later with
   `sudo codeworks-setup password`.
4. Open CodeWorks through your door and sign in. The Welcome page carries on with Sign in to Claude.

Help's topic "The door (installing CodeWorks on your own server)" explains each door, the firewall, and how to check the
door (`sudo codeworks-door check`).

## Turning features on and off

Settings › Features lists every feature with a switch, grouped (Sessions and cost, Safety, Education and others), so
each person keeps only what they need. The Education features switch on and off together. Some tools ship switched off
and are optional: the Android tools (phone, Logcat, Android builds, Mobile flows), OpenClaw, and sessions on other
computers ("Other boxes").

## Working on CodeWorks itself

- Server: TypeScript on Node.js (Fastify, SQLite), in `server/`. Web interface: React (Fluent UI), in `web/`.
  The Claude Code plugin that connects sessions to CodeWorks is in `mods/codeworks-bridge/`.
- Install the packages: `npm ci --include=dev` at the top folder and in `extensions/codeworks-editor/`.
- Run every check and test: `./scripts/check.sh` (lint, type checks, unit tests for the server, the web interface, the
  plugin and the editor extension, and the Help check). `./scripts/pack-clean.sh` also checks the package for anything
  shaped like a key before it writes it.
- Help topics are in `web/src/help/topics/`. The Help check fails when a window has no topic or its code changed since
  its topic was last checked, so Help keeps up with the code.

## Licence and notices

CodeWorks is open source under the licence in `LICENSE`. It bundles and depends on other open-source software; their
licences and notices are in `THIRD-PARTY-NOTICES.txt` and the `notices/` folder.

"Claude" and "Claude Code" are Anthropic's names for its products. CodeWorks is not made or endorsed by Anthropic.
