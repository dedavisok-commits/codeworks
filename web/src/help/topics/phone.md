---
id: phone
title: Phone window
kind: window
covers:
  - web/src/win/parts/PhoneView.tsx
  - web/src/win/parts/MirrorView.tsx
  - server/src/routes/android.ts
  - server/src/routes/androidApps.ts
  - server/src/routes/androidEmulator.ts
  - server/src/services/android/apps.ts
  - server/src/services/android/media.ts
  - server/src/services/android/mirror.ts
  - server/src/services/android/emulator.ts
  - server/src/services/android/pairing.ts
  - web/src/win/parts/androidBuilds.ts
  - web/src/win/parts/messageBox.ts
keywords: phone, phone window, android, connect phone, pair, pairing, qr code, pairing code, wireless debugging, usb, emulator, start emulator, stop emulator, test phone, install, install apk, update, launch, force stop, uninstall, clear app data, app info, permissions, battery, screenshot, record, screen recording, live, live screen, mirror, tap, swipe, send to claude, turn off debugging, disconnect, debugging on, mark up, blur, crop
screenshots: v2-phone-emulator-app.png, v2-phone-live.png, v2-testphone-emulator.png, v2-phone-step-qr.png, v2-phone-step-code.png, v2-phone-step-connected.png, v2-phone-step-testphone.png, v2-phone-step-testphone-confirm.png, v2-phone-step-emulator.png, v2-phone-step-pick-app.png, v2-phone-step-app.png, v2-phone-step-install.png, v2-phone-step-screen.png, v2-phone-step-disconnect.png
stamp: f3de0dd7206b
---
# Phone window

The Phone window connects an Android phone or an emulator (a pretend phone running inside this server) to CodeWorks, so you can work with it from your desk: install and run the app Claude built, see its screen as a screenshot, a recording or live (and tap and type on it), hand what you see to Claude, and switch debugging off when you're done.

It is one of the Android tools: it shows only while **Settings › Features › Android tools** is on ([Android tools](help:android) says what that turns on). Turning it off while a recording runs stops the recording and removes its file from the phone without saving it.

## How to open it

- On the **Sessions** tab, with a session's worksheet open: **Add window** in the menu bar › **Phone**. It opens floating in the middle; drag it by its lime-green header onto another window's edge to dock it.
- Click the red **Debugging ON** badge in the top bar: it opens the Phone window (or brings yours to the front) on the phone the badge names.
- Or click the name in any window's header and pick **Phone** to turn that window into the Phone window.

The window has two halves: on the left the phone (connecting it, its state, the app), on the right its screen.

## Walkthrough

**Connect your daily phone over Wi-Fi**

1. Make sure the phone is on your home Wi-Fi (an address like 192.168.x.x), the same network as this server.
2. On the phone, open Settings › System › Developer options › **Wireless debugging** and switch it on. (No Developer options? The one-time setup is on the [Android tools](help:android) page.)
3. If the Phone window already shows a phone (the test phone stays plugged in, so it usually does), click **Add a phone or emulator** first. Then, under **Pair with QR code**, click **Show QR code**. On the phone, tap **Pair device with QR code** and point the phone's camera at the code. The line under the code goes from "Waiting for the phone to scan it (2:00 left)…" to "The phone scanned it: pairing…" to "Paired and connected." A code lasts two minutes; once it has expired (or pairing failed), **New QR code** makes a fresh one.

   ![3: the QR code to scan with the phone, and the line under it that says how it is going](shot:v2-phone-step-qr.png)

4. If the QR code doesn't work (an orange note under the steps warns when it may not), use **Pair with pairing code**: on the phone, tap **Pair device with pairing code**, type the **IP address**, **Port** and 6-digit **Code** it shows, and click **Pair**. If the answer is "Paired, but the phone has not connected yet", open the pairing code on the phone again for a fresh code, also fill in **Connect port (optional)** with the port shown on the phone's main Wireless debugging screen under "IP address & port", and click **Pair** again.

   ![4: the pairing-code form: IP address, Port and Code as the phone shows them, then Pair](shot:v2-phone-step-code.png)

5. The window now shows the phone: its name, "Wi-Fi", its Android version and battery, and the red **Debugging is ON**. The red **Debugging ON** badge appears in the top bar.

   ![5: the phone, how it is connected (Wi-Fi), its Android version and battery, and the red Debugging is ON (an example phone)](shot:v2-phone-step-connected.png)

**Use the test phone (USB)**

1. The spare phone stays plugged into this server with USB debugging allowed, so it shows up here by itself, marked "USB". If another device is shown, pick it in the phone list at the top (it has no label: it shows the device's name and adb serial, and only appears when adb lists more than one device).
2. If it isn't marked yet, switch **Test phone** on and click **Mark as the test phone** in the box that names the phone, how it's connected and its serial number. It then shows a blue **Test phone** chip, never lights the red badge, and its App box gets **Uninstall** and **Clear app data**.

   ![2: the Test phone switch of a phone plugged in by USB (an example phone)](shot:v2-phone-step-testphone.png)

   ![2: the box that asks first, naming the phone, how it is connected and its serial number, and Mark as the test phone (or Cancel)](shot:v2-phone-step-testphone-confirm.png)


**Start an emulator**

1. With no phone shown, scroll down to **Or use an emulator**. With a phone shown, click **Add a phone or emulator** first (**Back** returns).
2. Click **Start** next to an emulator. The window switches to it as soon as it appears; while it boots, a yellow bar says "The emulator is starting. The first start takes a minute or two."

   ![1: Or use an emulator; 2: Start, beside an emulator](shot:v2-phone-step-emulator.png)

3. It keeps running until someone stops it, so click **Stop emulator** when you're done.

**Install and run the app**

1. Pick the app in **App (the Logcat window shows this app)**. The list has the apps installed on the phone (not the ones built into Android or the phone) and, marked "(not on the phone; in the drop folder)", apps Claude has built that aren't on it yet.

   ![1: the App list, where you pick the app](shot:v2-phone-step-pick-app.png)

2. The **App** box compares the two: **On the phone** (what is installed) and **Latest build** (the newest build Claude filed). An orange line says "Update available:" and the version when there is a newer good build.

   ![2: Update available, with what is on the phone and the latest build (ringed); 3: Install latest debug; 4: Launch; 5: Stop (example data)](shot:v2-phone-step-app.png)

3. Click **Install latest debug** (or **Install latest release**). A box shows the file, its version and size, and what is on the phone now; click **Install**. It can take up to 3 minutes, and the phone may ask you to confirm. The app's saved data is kept.

   ![3: the box before an install: the file, its version and size, and what is on the phone now; then Install (or Cancel)](shot:v2-phone-step-install.png)

4. Click **Launch** to open the app on the phone. **Running** turns to Yes after a moment.
5. **Stop** closes the app the hard way (Android's "force stop"; nothing is deleted).
6. On the test phone only: **Uninstall** removes the app and everything it saved; **Clear app data** wipes what it saved so it starts like a fresh install. Each asks first, naming the app and the phone, and can't be undone.

![The App box on an emulator: installed version, latest build, Running, and the Install, Launch and Stop buttons](shot:v2-phone-emulator-app.png)

**See the screen and hand it to Claude**

1. **Screenshot**: the picture shows on the right and is saved in the project's uploads, named like `android-2026-10-13-18-30-10.png`. (With Live on, a green note says it was saved instead; turn Live off to see it.)
2. **Record**: the button turns into **Stop · 0:12 / 3:00** and counts up. Click it to stop; at 3 minutes it stops by itself. The video shows on the right with play controls, saved like a screenshot but as `.mp4`.
3. **Mark up** (beside **Send to Claude**) opens the last screenshot in a small editor: draw an arrow or a circle on it, add words, crop it or blur part of it, then **Save**. The window then shows the marked copy, a green note says "Marked copy saved (*name*). Send to Claude sends the marked copy." (after a blur it also says "the original was removed from the uploads folder"), and if the screenshot was already in the message box, the marked copy takes its place there. If you mark the screenshot up from its thumbnail in the message box instead, this window switches to that marked copy too. See [Mark up pictures before they go to Claude](help:markup).
4. **Send to Claude** puts the path of the last screenshot or recording into the Conversation window's message box, with "(screenshot from the phone)" or "(screen recording from the phone)" after it. Nothing is sent yet: add a note and press Send.
5. **Live** shows the phone's screen as it is right now. Click to tap, drag to swipe, and use the mouse wheel to scroll. Click the picture once, then type to send text to the phone. **Back**, **Home** and **Recent apps** under it are Android's three navigation buttons. Click **Live: on** to go back to the last screenshot.

   ![1: Screenshot; 2: Record; 5: Live; 3: Mark up and 4: Send to Claude, with a screenshot of an example phone below them (Send to Claude is greyed out until a screenshot or recording shows here; Mark up works only on a screenshot, with Live off)](shot:v2-phone-step-screen.png)


![Live: the emulator's screen in the Phone window, with Back, Home and Recent apps under it](shot:v2-phone-live.png)

**Disconnect your daily phone**

1. Click **Turn off debugging & disconnect**. CodeWorks switches Wireless debugging off on the phone and disconnects it, a green bar confirms it, and the red badge in the top bar goes away.

   ![1: Turn off debugging & disconnect; under it, Disconnect only, which leaves Wireless debugging on](shot:v2-phone-step-disconnect.png)

2. If the phone couldn't switch it off, a red bar stays, saying Wireless debugging is still on and where to switch it off on the phone (Settings › System › Developer options › Wireless debugging), and the red badge in the top bar stays (reading "Debugging still ON" once the phone has left the list). Switch it off on the phone, then click **It's off now**.

## What each part does

**Left side, with no phone connected** (or after **Add a phone or emulator**)

- **Connect a phone** (or **Connect another phone**, with **Back**, when you came from Add a phone or emulator).
- A reminder to turn Wireless debugging on only while you're debugging, and that the phone must be on your home Wi-Fi. When adding next to a phone, a note on how the spare test phone connects by USB instead.
- **Pair with QR code**: the two steps on the phone, **Show QR code** (**New QR code** once one was made; greyed out while one is still waiting), the code, and its status line: waiting with the time left, pairing, "Paired and connected.", "Pairing didn't work." or "The code expired. Make a new one to try again." An orange note appears when adb (the tool that talks to phones) can't hear phones announcing themselves on the network right now; the pairing code works anyway.
- **Pair with pairing code**: **IP address**, **Port**, **Code** and **Connect port (optional)**, and **Pair** (**Pairing…** while it works; greyed out until the fields make sense). Once you start typing, a red line says what is still wrong, such as "The pairing code is 6 digits." The answer shows in a green or red bar.
- **Or use an emulator**: every emulator set up on this server with its Android level (such as android-36, which is Android 16), a green "running ·" tag (with its adb name, such as emulator-5584) when it runs, and **Start** or **Stop** (**Starting…** or **Stopping…** while it works). "There are no emulators set up on this computer." when there are none.
- Red bars when adb itself can't be reached ("Couldn't check adb" or "adb isn't working").

**Left side, with a phone or emulator shown**

- The phone list at the top (only when adb lists more than one device; it has no label and shows the device's name and adb serial): switch between them. Each entry shows the name and adb serial (how adb reaches it), "test phone" when marked, and its state in brackets when it isn't ready.
- **Add a phone or emulator**: back to the pairing and emulator boxes. A phone that connects meanwhile is shown at once; an emulator only when you started it there.
- The name (maker and model, or the emulator's name), and under it the adb serial and how it's connected: **Wi-Fi**, **USB** or **Emulator**.
- **Test phone** switch, with a line under it saying what marking means for this device. On asks first; off doesn't. It only works while the device is ready, and can't be switched on for a phone on Wi-Fi ("Mark the test phone while it's plugged in by USB (your daily phone uses Wi-Fi).").
- A yellow bar when the device isn't ready, with its state and what to do. For example "unauthorized": "The phone is asking whether to allow debugging from this computer: answer it on the phone."; "offline" on Wi-Fi: "The phone isn't answering. Check that it is on the Wi-Fi and Wireless debugging is still on."
- **Android** (version and API level, such as "16 (SDK 36)"), **Battery** (level, and "charging"), **Wi-Fi** (the network name, when Android lets CodeWorks read it).
- **Test phone** chip (blue): this is the marked test phone.
- **Debugging is ON** (red text, not on the test phone) and **Turn off debugging & disconnect** (big and red; a plain button on the test phone). **Disconnect only** under it disconnects but leaves Wireless debugging on; it isn't offered for a phone that connected through its QR pairing, because that one would come straight back.
- **Stop emulator** (for an emulator, in place of the above). Greyed out until CodeWorks can tell which emulator it is.
- **App (the Logcat window shows this app)**: picks the app for the App box below and for the Logcat window's filter. **All apps** hides the App box.

**The App box** (when an app is picked)

- **App** and the app's package name (its permanent ID), with **Look again** (the circular arrow) to read it from the phone again. It also re-reads every 15 seconds.
- An orange "Update available:" line, or "Not installed. Latest build:" with the version.
- **On the phone** (**On the emulator**): the installed version, such as "1.0.4 (4)": the version name, then in brackets the version code, the number Android compares. "Not installed" when it isn't.
- **Latest build**: the newest build in the drop folder, "(failed)" after it when that build failed, or "None in the drop folder".
- **Running**: Yes or No.
- **Installed from**: "Play Store", or "Not from Play" with the installer in brackets ("installed directly" for one installed from a computer).
- **Last updated**: when it was installed or last updated, as the phone reports it.
- **Battery use**: Unrestricted, Optimized or Restricted, the same setting as the phone's Settings › Apps › the app › Battery.
- **Default app for**: whether the phone uses it as its Assistant, Phone app, SMS app, Browser or Home screen, or "Nothing".
- **Install latest debug** and **Install latest release**: install the newest good APK (installable app file) of that kind from the drop folder. Hover to see which file; greyed out when there is none.
- **Launch** and **Stop**.
- **Uninstall** and **Clear app data** (red outline): only on the marked test phone. Other devices don't get these buttons at all. Install, Uninstall and Clear app data wait while a [mobile flow](help:mobileflows) is running on the phone (and a flow waits for them): the button answers that a flow is running.
- A result bar after each action: grey while an install runs ("Installing" the file, "up to 3 minutes; the phone may ask you to confirm"), then green when it worked or red when it didn't, with the phone's own words in a box under it when it said anything.
- **Permissions it asks for**: the permissions the app asks for while it runs, with a green ✓ when granted and a red ✗ when not, or "None". CodeWorks only shows these; it never changes permissions or default apps.

**Right side: the screen**

- **Screenshot** (**Taking it…** while it works), **Record** (**Starting…**, then **Stop ·** with the time, then **Saving…**), **Live** (**Live: on** while on), **Mark up** (greyed out until a screenshot was taken in this window, while a recording is showing, and while Live is on: "Turn Live off to mark up the last screenshot") and **Send to Claude** (greyed out until a screenshot or recording was taken in this window).
- In place of **Record**: **Save the recording** when a recording ended on the phone (at 3:00) before a window saved it, for example after a reload; **Recording in another window** (greyed out) when another project's window started it.
- The picture area: the last screenshot or recording taken in this window, the live screen, or a hint: "Take a screenshot or record the screen: it shows here and is saved in the project." or "Connect a phone to see its screen here."
- The live screen: a **Live** tag (red while pictures flow), the device's name and picture size, the hint "Click to tap, drag to swipe, the wheel scrolls. Click the screen, then type.", **Back**, **Home** and **Recent apps**. "Starting the live screen…" and "Waiting for the first picture…" while it starts; when it stops, a yellow bar says why, with **Try again**.

![The App box of a test emulator (the cw-e2e emulator, marked for a check) after Clear app data, with the Uninstall and Clear app data buttons](shot:v2-testphone-emulator.png)

## Tips and limits

- The phone shown is picked per worksheet and shared with the Logcat window: pick in either one. An open window stays on its phone when another connects; clicking the red badge switches it to the phone the badge names.
- Screenshots and recordings are saved in the uploads folder of this session's project (`.codeworks/uploads`; a session in a folder that isn't a project has its own uploads folder, kept outside that folder). The time in the file name is UTC, not this server's local time.
- **Send to Claude** goes to the session whose worksheet this window is in: into its Conversation window's message box, or that box's saved draft when its tab isn't the one showing, or Claude's input line in the terminal when the session has no Conversation window. Nothing is sent until you press Send (or Enter in the terminal).
- In the worksheet of a session on [another box](help:other-boxes), **Screenshot** and **Record** say "Not available for sessions on other boxes yet (this session runs on *box id*)." in a red bar, and nothing is saved: the file would land on this server, where Claude on the box can't read it. Everything else in the window, Live included, works as usual.
- Claude can look at a screenshot right away; a recording is a video it has to cut into still pictures first. For one moment, a screenshot is quicker.
- Live needs a browser that can decode video itself (Chrome and Edge can); otherwise it says so, and Screenshot and Record still work. The picture is at most 1280 pixels on its long side, up to 30 pictures a second, with no sound. It copies a small screen-sharing helper (the scrcpy server, checked against its official fingerprint first) into the phone's temporary folder and runs it while you watch; it isn't an installed app, and it stops 10 seconds after the last window stops watching. Live turns off when you pick another phone.
- On the live screen, Esc and the arrow keys don't reach the phone: use **Back**. Ctrl+V pastes text into the phone; Tab moves out of the picture.
- One recording at a time per phone, 3 minutes at most. A recording started from another project's window shows "Recording in another window" here and can only be stopped there (it's saved into that project). Screenshot is greyed out while recording.
- Install uses only APKs from the drop folder, and only the kinds named debug and release: an app built in several editions (Android calls them flavours, giving kinds like "freeDebug") isn't offered by these buttons. The phone refuses a build signed with a different key than the copy it has (for example the Play Store version), an older version over a newer one, and, with Advanced Protection on, apps from outside the Play Store; the result bar says which, in plain words. CodeWorks never uninstalls on your daily phone to get around it.
- Uninstall and Clear app data also refuse apps that are part of Android or the phone's maker, and CodeWorks reads the phone's serial number again right before each to be sure it is the test phone.
- One install, uninstall, clear or mobile flow at a time per phone, counted by the phone's serial number, so the same phone plugged in by USB and on Wi-Fi is one phone. Before an install CodeWorks reads that serial number; if the phone can't be read just then, the install is refused (try again once it is connected).
- QR pairing needs adb to hear the phone announce itself on the network; the pairing code works without that. CodeWorks pairs and connects only to addresses on your home network.
- A phone paired by QR code reconnects by itself while its Wireless debugging is on, so only **Turn off debugging & disconnect** makes it stay disconnected.
- On a phone plugged in by USB (the test phone), **Turn off debugging & disconnect** only switches Wireless debugging off; the phone stays connected through its cable, and the bar says to unplug it.
- Before you click **Stop** on an emulator in the list, make sure no app session is using it: sessions start cw-test for their own checks.
- Pairing a real phone over Wi-Fi hasn't been tried yet (it waits on your first pairing); the emulator and the USB test phone have been tested end to end.

## Related

- [Android tools](help:android)
- [Logcat window](help:logcat)
- [Android builds window](help:builds)
- [Conversation window](help:conversation)
- [Mark up pictures before they go to Claude](help:markup)
- [Error inbox](help:errors)
- [Phone page](help:phone-page)
- [Windows](help:windows)
