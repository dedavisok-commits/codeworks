---
id: memory-headroom
title: Memory headroom check
kind: feature
feature: memory-headroom
covers:
  - server/src/features/memory-headroom/
  - web/src/features/memory-headroom/
keywords: memory headroom, free memory, out of memory, ram, swap, chrome needs memory, browser window slow, server slow, language server, tight, short, warning, not enough memory
stamp: f86336714323
---
# Memory headroom check

A server that runs out of memory gets slow, and then something dies. This check says so in plain words just before something heavy starts: it compares the memory free right now with what that thing needs. It warns and never blocks: Chrome and every session start exactly as they would without it. It is a switch in [Settings](help:settings) › Features, in the **Server** group, on to start with.

## How to open it

It comes to you; there is nothing to open:

- **In the Browser window**, a yellow line the first time a window opens after Chrome has been started with little room ([Browser window](help:browser)).
- **In the Mods window**, a line on a mod that brings a language server ([Mods window](help:mods)).
- **In the System pane** of the [Activity page](help:activity-page), a **Memory headroom** card with the free memory now.

## Walkthrough

1. You open the Browser window and Chrome has to start. CodeWorks reads the memory the kernel can still hand out and compares it with what Chrome needs (about 1 GB).
2. With room to spare, nothing is said.
3. If the memory free is less than that, the window shows: "About 0.7 GB is free right now and Chrome needs about 1 GB. It may slow the server to a crawl. If it does, close this window or a session." If it fits but leaves little room (less than a tenth of the server's total memory left over after Chrome's share), the line says it leaves little room. When the two figures would round to the same tenth of a GB, the line gives them in MB.
4. Chrome starts either way.

## What each part does

- **What is compared:** "available" memory, the figure the kernel gives for what it could hand out right now. It already counts what your sessions hold but could give back, so it is the honest number, not the narrow "free".
- **Swap:** when more than half of the swap space (disk used as slow memory) is already in use, a second sentence says the server will be slower than the numbers suggest.
- **Chrome's need:** about 1 GB, the figure the install options use (they say 0.5 to 1.5 GB). It is a rough figure, which is why every line says "about" and "right now".
- **A language server:** a mod can bring one, and Claude Code starts it the first time a matching file is edited, not CodeWorks. The mod's card says how much memory is free right now and that the language server's own need is **not measured yet** ("not measured" because nobody has yet measured how much one needs on a small server).
- **The card** in the System pane shows the memory free now out of the total and whether the Browser window has room.

## Tips and limits

- **Right now is not later.** Free memory a minute before a build starts is not free memory during it.
- A program can also be limited to less than the whole server; that is not checked here.
- Turning the check off stops all of this at once; nothing else changes.

## Related

- [Browser window](help:browser): where the line shows.
- [Mods window](help:mods): the language-server line.
- [Server health history and alerts](help:server-health): the memory over time.
- [Settings](help:settings): the switch.
