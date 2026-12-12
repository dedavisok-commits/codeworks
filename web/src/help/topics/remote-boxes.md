---
id: remote-boxes
title: Other boxes switch
kind: feature
feature: remote-boxes
covers:
  - server/src/features/remote-boxes/
keywords: other boxes switch, turn on other boxes, turn off other boxes, remote boxes, sessions on another computer, settings features, add-ons
stamp: cdb45baf629c
---
# Other boxes switch

One switch turns sessions on other computers on or off: **Settings › Features › Other boxes**, under **Add-ons**. What they are is in [Other boxes](help:other-boxes).

A new CodeWorks starts with it off.

## How to turn it on

1. Open **Settings** and find the **Features** card.
2. Under **Add-ons**, tick **Other boxes**. The **Other boxes** card appears in Settings.
3. Untick it to turn them off again.

## What each part does

- **On**: Settings has the Other boxes card, New session has a **Where** choice once a box is ready, and CodeWorks keeps a connection to each prepared box.
- **Off**: the card and the Where choice are gone, CodeWorks lets go of every box connection and copies no box's logs, and no session can start on a box. The boxes you saved are kept for when it is on again. Sessions already running on a box keep running there: CodeWorks shows them as not reachable (it never takes them for ended while the switch is off) and follows them again once the switch is back on.

## Related
- [Other boxes](help:other-boxes)
- [Features and switches](help:features)
