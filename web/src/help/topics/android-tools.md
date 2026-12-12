---
id: android-tools
title: Android tools switch
kind: feature
feature: android-tools
covers:
  - server/src/features/android-tools/
keywords: android tools switch, turn on android tools, turn off android tools, android off, phone off, settings features, add-ons, adb polling
stamp: 1636d1ac8d28
---
# Android tools switch

One switch turns all of CodeWorks' Android tools on or off: **Settings › Features › Android tools**, under **Add-ons**. What the tools do is in [Android tools](help:android).

A new CodeWorks starts with it off. CodeWorks installs none of Android's own tools: put Android's SDK (with its platform-tools, which hold adb) in `~/android/sdk` before you turn it on.

## How to turn it on

1. Open **Settings** and find the **Features** card.
2. Under **Add-ons**, tick **Android tools**. The change reaches every open CodeWorks page at once.
3. Untick it to turn the tools off again.

## What each part does

- **On**: the Phone, Logcat, Android builds and Mobile flows windows are in Add window and the Android window group, the red Debugging ON badge shows while a phone is connected, New project offers the Android app type, and CodeWorks reads the list of phones every 3 seconds and watches the drop folder for failed builds (they go to the Error inbox).
- **Off**: none of that shows or runs. Every Android address of CodeWorks answers "turned off", an open Logcat or live screen closes, a screen recording under way stops (its file is removed from the phone, not saved), a Mobile flow that is running stops before its next command to the phone (its result says why), and nothing asks adb for phones. Every open page's phone list goes empty; when the switch is on again the phones still connected show again at once. A window of the tools already on a worksheet stays where it is, with a note, until the switch is on again.
- **Mobile test flows** has no switch of its own: it is part of Android tools and goes on and off with it ([Mobile flows window](help:mobileflows)).

## Related
- [Android tools](help:android)
- [Features and switches](help:features)
