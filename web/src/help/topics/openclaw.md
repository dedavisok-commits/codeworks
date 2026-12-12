---
id: openclaw
title: OpenClaw switch
kind: feature
feature: openclaw
covers:
  - server/src/features/openclaw/
keywords: openclaw switch, turn on openclaw, turn off openclaw, openclaw column, gateway, settings features, add-ons
stamp: 9c3849ef4f17
---
# OpenClaw switch

One switch turns CodeWorks' OpenClaw parts on or off: **Settings › Features › OpenClaw**, under **Add-ons**. They are the Control page's OpenClaw column ([The Control page](help:control)) and the gateway's line in the Tools & connectors window ([Tools & connectors](help:tools)).

A new CodeWorks starts with it off. CodeWorks doesn't install OpenClaw by itself: the installer puts it on this server only when you pick its openclaw option.

## How to turn it on

1. Open **Settings** and find the **Features** card.
2. Under **Add-ons**, tick **OpenClaw**. The Control page gets its OpenClaw column.
3. Untick it to take the column away again.

## What each part does

- **On**: the Control page shows the OpenClaw column (status, pairings, config, a previewed config change, logs), and Tools & connectors shows whether the gateway is live.
- **Off**: the column isn't there, its addresses answer "turned off", and nothing runs OpenClaw's command line or asks its gateway anything. OpenClaw itself keeps running as it was: the switch only changes what CodeWorks shows and does.

## Related
- [The Control page](help:control)
- [Features and switches](help:features)
