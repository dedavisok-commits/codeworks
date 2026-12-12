---
id: android
title: Android tools
kind: feature
covers:
  - web/src/win/parts/AndroidBadge.tsx
  - web/src/win/parts/android.ts
  - server/src/services/android/pairing.ts
  - server/src/services/android/testPhones.ts
  - server/src/services/android/emulator.ts
  - server/src/services/android/adb.ts
  - server/src/services/android/devices.ts
  - server/src/routes/androidEmulator.ts
  - tools/android/cw-android-build
  - tools/android/cw-android-publish
  - web/src/win/parts/PhoneView.tsx
keywords: android, android tools, android app, phone, adb, wireless debugging, usb debugging, developer options, pair, pairing, debugging on, red badge, test phone, spare phone, emulator, avd, cw-test, cw-e2e, drop folder, apk, aab, google play, play store, play minimum, android 16, api 36, app session, switch, settings features, turn on android tools
screenshots: v2-android-emulator.png, v2-testphone-emulator.png, v2-android-open-menu.png, v2-android-step-connect.png, v2-android-step-install.png, v2-android-step-disconnect.png, v2-android-badge.png, v2-android-testphone.png, v2-android-testphone-app.png
stamp: 47eceb0ea383
---
# Android tools

The Android tools let you look after the Android apps Claude builds on this server without leaving CodeWorks: put a build on a phone or an emulator, run it, watch its screen and its log, and catch its crashes and failed builds. This page shows how the pieces fit together; each window has its own page.

**Turning them on.** The Android tools are one switch: **Settings › Features › Android tools** (under Add-ons). While it is off, nothing of them shows or runs: no Phone, Logcat, Android builds or Mobile flows window in the menus, no red badge, no Android app type in New project, and CodeWorks doesn't look for phones or builds. A window of theirs already on a worksheet stays where it is with a note until the switch is on again.
A new CodeWorks starts with it off. CodeWorks installs none of Android's own tools: before you turn it on, put Android's SDK (with its platform-tools, which hold adb) in `~/android/sdk`, and any emulators you want under it; builds are filed in `~/android/apps`.

## How to open it

There is no single Android page. The tools are three windows and a badge:

- **Phone**, **Logcat** and **Android builds** windows: on the **Sessions** tab, with a session's worksheet open, click **Add window** in the menu bar and pick one. The window opens floating in the middle ("floating · drag me to dock"); drag it by its coloured header onto another window's edge to dock it there.

  ![Add window, open, with the Phone, Logcat and Android builds windows ringed (the rest of the menu bar is hidden here)](shot:v2-android-open-menu.png)

- The red **Debugging ON** badge in the top bar (a button reading "Debugging ON ·" and the phone's name) appears by itself while a phone is connected for debugging. Click it to open the Phone window on that phone.
- A brand-new Android app: Home › **New project**, Type **Android app**. The app gets its own folder in the Android apps folder (`~/projects` unless Settings says otherwise) with its own git history, and its session starts by interviewing you about the app (the **Start with an interview about the app** box, ticked unless you untick it); when you say go, it sets up a starter app and builds it. See [New project](help:new-project).

## Walkthrough

**Getting a phone ready (once per phone)**

1. On the phone, open Settings › About phone and tap **Build number** seven times (on a Samsung: Settings › About phone › Software information › Build number). The phone says you are now a developer, and a hidden menu called **Developer options** appears: on a Pixel under Settings › System, on a Samsung at the bottom of Settings.
2. Your daily phone needs nothing more. You switch **Wireless debugging** on in Developer options only while you need it, and pair it in the Phone window. [Wireless debugging](help:glossary#wireless-debugging) is the phone's switch that lets a computer on the same Wi-Fi install apps on it, read its log and see its screen.
3. The spare test phone: switch on **USB debugging** in Developer options, plug it into this server, and tap **Allow** when the phone asks whether to allow USB debugging from this computer (tick "Always allow from this computer" so it doesn't ask again). From then on it shows up in the Phone window by itself.

**From a build to a running app, in the order you'd do it**

1. **Claude builds the app.** Each Android app has its own Claude session. Ask that session to build it and to file each build, failed ones included, in the drop folder (`~/android/apps`, the way "The drop folder" below describes). You don't run anything yourself.
2. **Check the build.** Open the **Android builds** window in that session's worksheet. It shows whether the build worked, its version, its errors and warnings, and a red warning when it targets an Android version below Google Play's minimum. Clicking an error line puts a fix request in the Conversation window's message box for you to send. See [Android builds window](help:builds).
3. **Pick a device to run it on.** An [emulator](help:glossary#emulator) (a pretend phone that runs inside this server, nothing to plug in), the [test phone](help:glossary#test-phone) (the spare phone that stays plugged into this server by USB), or your daily phone (over Wi-Fi with Wireless debugging, only while you need it).
4. **Connect it in the Phone window.** With nothing connected, the Phone window shows **Connect a phone**: **Pair with QR code**, **Pair with pairing code**, and **Or use an emulator** with a **Start** button for each emulator. When the window already shows a phone (the test phone stays plugged in, so it usually does), click **Add a phone or emulator** first to get to them. The test phone needs no pairing. See [Phone window](help:phone).

   ![4: with nothing connected, the Phone window offers Pair with QR code and Pair with pairing code (and, further down, the emulators)](shot:v2-android-step-connect.png)

5. **Install and run it.** In the Phone window, pick the app in the **App** list, click **Install latest debug**, confirm with **Install**, then click **Launch**.

   ![5: the app picked in the App list, Install latest debug, then Launch (example data)](shot:v2-android-step-install.png)

6. **Watch it.** Open the **Logcat** window for the phone's live log. A crash shows there as a red block and also lands in the Error inbox. In the Phone window, **Screenshot**, **Record** and **Live** show you the screen, and **Mark up** lets you draw on a screenshot, crop it or blur part of it first ([Mark up pictures before they go to Claude](help:markup)), and **Send to Claude** puts a screenshot or recording into the session's message box for you to send. See [Logcat window](help:logcat).
7. **Disconnect your daily phone when you're done.** Phone window › **Turn off debugging & disconnect**. CodeWorks switches Wireless debugging off on the phone and disconnects it, and the red badge goes away. The test phone stays connected on purpose.

   ![7: Turn off debugging & disconnect, in the Phone window](shot:v2-android-step-disconnect.png)


![The Android builds, Phone and Logcat windows floating over a worksheet, with a crash in the Logcat window](shot:v2-android-emulator.png)

## What each part does

- **Phone window**: connects phones and emulators, shows each one's state, installs, launches and stops apps, takes screenshots and recordings, lets you mark up a screenshot before it goes to Claude, shows the screen live (tap, swipe and type on it), marks the test phone, and switches debugging off.
- **Logcat window**: the phone's own running log, live, with filters. Crashes and "app not responding" freezes show as red blocks; ticked lines go to Claude.
- **Android builds window**: what each app's session filed in the drop folder: the latest build, its errors and warnings, the build log, the build history and the Google Play status.
- **Debugging ON badge** (red, top bar): shows while [adb](help:glossary#adb) can see a real phone that isn't the marked test phone (even one still asking whether to allow debugging), so you don't forget to switch debugging off. It reads "Debugging ON ·" and the phone's name, plus "+1" and so on when there are more. Hover over it to see every device adb sees. Clicking it goes to the Sessions tab and opens the Phone window (or brings it to the front) in the worksheet you're on, showing that phone. If **Turn off debugging & disconnect** couldn't switch debugging off, the badge stays after the phone has left adb's list, reading "Debugging still ON ·" and the phone's name (even through a reload of the page), until you click **It's off now** in the Phone window or a later turn-off of that phone works. Emulators never light it.

  ![The red Debugging ON badge in the menu bar, naming the phone (an example phone; the rest of the bar is hidden here): click it to open the Phone window](shot:v2-android-badge.png)

- **The test phone**: a spare phone that stays plugged in by USB. You mark it once with the Phone window's **Test phone** switch; the box that asks first names the phone, how it is connected and its serial number. Once marked, it never lights the red badge and shows a blue **Test phone** chip instead of the red "Debugging is ON"; its App box gets **Uninstall** and **Clear app data**; and app sessions may use it for their own tests. Only a phone plugged in by USB (or an emulator) can be marked, never one on Wi-Fi, because a daily phone connects over Wi-Fi. CodeWorks knows the phone by its serial number (the ID built into the phone), not by how it happens to be connected; if two connected devices report the same serial number, neither counts as the test phone.

  ![The test phone (an example phone): the Test phone switch, on, and the blue Test phone chip](shot:v2-android-testphone.png)

  ![The App box on the test phone: Uninstall and Clear app data, which only the test phone gets](shot:v2-android-testphone-app.png)

- **The emulators**: the Phone window's **Or use an emulator** box lists every emulator set up on this server (under `~/android/sdk`). **Start** runs one in the background with no window on the desktop (you see it through the Phone window's Screenshot, Record and Live); the first start takes a minute or two. It keeps running, even through a CodeWorks restart, until you stop it with **Stop** or **Stop emulator** (or the app session that started it stops it): CodeWorks never stops one by itself. An emulator can be marked as a test emulator (it then shows the same blue **Test phone** chip), so Uninstall and Clear app data work on it, but app sessions are never offered it as the test phone.
- **The drop folder**: `~/android/apps`, one folder per app, named after the app's [package name](help:glossary#package-name). Each build lands in its own folder under `builds/`, named after its version code and the time, holding its `build.json` (what was built, how it went, its warnings and errors), the built file and `gradle.log` (the end of the build's output); `latest.json` names the newest build, even a failed one. The app's session files each build there itself, as the Android instructions tell it (CodeWorks has no build command of its own here): it builds with the app's own Gradle wrapper and keeps the newest 10 builds.
- **Google Play**: a daily phone with Advanced Protection on can refuse an app installed any other way than from the Play Store. The dependable way onto such a phone is a Play internal-testing release, which the app's own session uploads with the app's own Play account; it then writes the release status into the drop folder, and the Android builds window shows it. Since 2026-08-31 Play refuses new apps and updates that target an Android version below 16 (API level 36: the number Android uses for that version); the Android builds window warns about such a build. The Phone window's App box says "Play Store" under **Installed from** for a copy that came from Play.
- **adb** (the Android Debug Bridge): the tool on this server that talks to phones and emulators. CodeWorks and every app session share one adb. CodeWorks never runs the adb commands that would cut the others off or change the phone (kill-server, reconnect, usb, tcpip, root, reboot and the like), and it pairs or connects only to addresses on your home network.
- **What app sessions are told**: the Android instructions in the Android apps folder's CLAUDE.md (CodeWorks writes them there, and refreshes them each time you make an Android app) tell each app's session how to build, where to file builds, and to test on an emulator or the marked test phone.

![A test emulator in the Phone window (the cw-e2e emulator, marked for a check): the blue Test phone chip, and Uninstall and Clear app data in its App box, after Clear app data](shot:v2-testphone-emulator.png)

## Tips and limits

- Pairing a real phone over Wi-Fi is the least tested part: the emulator and a USB test phone have been tested end to end.
- A worksheet's Phone and Logcat windows share the phone and the app you pick: pick in either window. A window stays on the phone it shows when another one connects; clicking the red badge switches both to the phone it names.
- **Send to Claude** (screenshots, recordings, log lines, build errors) goes to the session whose worksheet the window is in, into its message box, and is never sent until you press Send. Open the Android windows in the app's own session so the right Claude gets it.
- The Android builds window shows every app in the drop folder, whichever session you open it in.
- CodeWorks reads a phone's log only while a Logcat window is open on that phone, so a crash reaches the Error inbox only then. Opening the window also reads the phone's last 300 log lines, so a crash from a moment before is still caught.
- CodeWorks never builds, signs or uploads an app. It installs only APKs from the drop folder, never changes an app's permissions or default-app settings, and offers Uninstall and Clear app data only on the marked test phone (or an emulator marked as a test emulator).
- The red badge's click needs a session open in a worksheet: with none open, it only switches to the Sessions tab.
- If a phone plugged in by USB shows the state "no permissions", this server has no USB permission rule for phones (a udev rule that lets your user reach Android devices). Ask Claude to add one.
- Not the same as the [Phone page](help:phone-page): that page sends screenshots and files from your phone to CodeWorks. The Phone window connects a phone for debugging.

## Related

- [Phone window](help:phone)
- [Logcat window](help:logcat)
- [Android builds window](help:builds)
- [Error inbox](help:errors)
- [New project](help:new-project)
- [Interview](help:interview)
- [Phone page](help:phone-page)
- [Windows](help:windows)
- [Top bar](help:top-bar)
