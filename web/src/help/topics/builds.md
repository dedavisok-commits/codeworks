---
id: builds
title: Android builds window
kind: window
covers:
  - web/src/win/parts/AndroidBuilds.tsx
  - web/src/win/parts/androidBuilds.ts
  - server/src/routes/androidApps.ts
  - server/src/services/android/apps.ts
  - server/src/services/android/busy.ts
  - tools/android/cw-android-publish
  - server/src/services/control/box.ts
  - web/src/win/parts/messageBox.ts
  - web/src/win/views/builds.tsx
keywords: android builds, builds, build, build failed, build errors, apk, aab, gradle, gradle log, warnings, errors, drop folder, version, version code, target sdk, targetsdk, min sdk, minsdk, compile sdk, google play, play store, play minimum, play status, track, internal testing, rollout, android 16, api 36, build history
screenshots: v2-android-emulator.png, v2-builds-step-apps.png, v2-builds-step-latest.png, v2-builds-step-errors.png, v2-builds-step-log.png, v2-builds-step-history.png
stamp: fb54866c8a4f
---
# Android builds window

The Android builds window shows what each Android app's Claude session has built: whether the latest build worked, its version, its files and the Android versions it runs on, its errors and warnings, the full build log, the build history, and the app's Google Play status. It only reads what the sessions filed; CodeWorks never builds, signs or uploads anything itself.

## How to open it

- On the **Sessions** tab, with a session's worksheet open: **Add window** in the menu bar › **Android builds**. It opens floating in the middle; drag it by its dark green header onto another window's edge to dock it.
- Or click the name in any window's header and pick **Android builds**.

It is one of the Android tools: it shows only while **Settings › Features › Android tools** is on ([Android tools](help:android) says what that turns on).

It shows every app in the drop folder, whichever session you open it in. Open it in the app's own session's worksheet, so the error lines you click go to the Claude that can fix them.

## Walkthrough

1. Ask the app's own session to build the app and file the result in the [drop folder](help:glossary#drop-folder), `~/android/apps`, failed builds included: one folder per app (its package name), then `builds/<version code>-<time>/` with its `build.json` and the built file. The window picks up a new build within 15 seconds while the browser is showing CodeWorks, or at once when you click **Look again**.
2. The window opens on the app you last picked in this browser, or else on the app built most recently. To see another app, pick it in the app list at the top.

   ![1: Look again, which reads the drop folder now; 2: the app list, open, with each app's package name and latest version ("· failed" when its latest build failed)](shot:v2-builds-step-apps.png)

3. Read the latest build card: **✓ Built** in green or **✗ Failed** in red, the version, when it was built, how long it took, which project folder and git commit it came from, and the files it made. For an [APK](help:glossary#apk) (the file a phone installs) it also shows which Android versions it runs on and is written for.
4. Check the **Targets** line. A red line with ⚠ under it means the app targets an Android version below Google Play's minimum (36, which is Android 16): "Play won't take this app or its updates until it targets 36 or higher." Ask the app's session to raise its target.

   ![3: ✓ Built (or ✗ Failed) with the version, and the files the build made; 4: the Targets line with the red ⚠ warning, because this app targets Android 14, below Google Play's minimum](shot:v2-builds-step-latest.png)

5. If the build failed, look at **Errors**. Click an error line: a "Fix this Android build error" request, with the app, the build, the file and line, and the error, goes into the Conversation window's message box. Add a note if you like and press Send.

   ![5: a build that failed (✗ Failed), and one of its error lines: click it to put a fix request in the message box](shot:v2-builds-step-errors.png)

6. For the whole story, click the **Gradle log** line at the bottom. It opens on the end of the build's output.

   ![6: the Gradle log line (click it to open or close the log), and under it the end of the build's output](shot:v2-builds-step-log.png)

7. To compare with earlier builds, use **Build history**: each build's version, ✓ or ✗, when, its size and its problem count. **Log** on a row shows that build's log at the bottom.
8. After the app's session uploads a release to Google Play, the **Play Store** box shows where that release stands.

   ![8: the Play Store box, where the release stands; 7: the Build history, newest first, and a build's Log button](shot:v2-builds-step-history.png)

9. To try the build on a phone, go to the [Phone window](help:phone), pick the app and click **Install latest debug**. One install, uninstall, clear or mobile flow runs on a phone at a time, whether it is on USB or Wi-Fi.

![The Android builds window (at the back, mostly covered) with the Phone and Logcat windows floating in front of it](shot:v2-android-emulator.png)

## What each part does

**Top bar**

- **Android builds**: the window's title.
- The app list (only with two or more apps; it has no label and shows the picked app's package name): each app's package name (its permanent ID, like com.yourname.appname) with its latest version, plus "· failed" when the latest build failed, or "· no builds". With only one app, its package name shows in grey instead. Your pick is remembered in this browser.
- **Look again**: reads the drop folder now. It also re-reads every 15 seconds while the browser is showing CodeWorks (not while its tab is hidden or minimised).
- A red bar under the top bar when the drop folder can't be read ("Couldn't read the drop folder:" and why).

**No builds yet**

- Shown when the drop folder is empty ("No builds yet"), or when the picked app has none ("No builds of" the app "yet"). It explains that each Android project's own session builds and files its app there, shows the command that session runs, and has **Copy** to copy it (on a server with no build command set up, it says how a build is filed instead).

**The latest build card**

- **✓ Built** or **✗ Failed**, then the version, such as "1.0.4 (4)": the version name, and in brackets the version code, the number Android compares to decide what's newer. "latest build" after it.
- A yellow bar when the build's record (build.json) can't be read properly.
- **When**: how long ago, and the date and time.
- **How long**: how long the build took.
- **Project**: the project folder it was built from.
- **Commit**: the git commit the project was on.
- **Gradle tasks**: what the build was asked to make, such as assembleDebug.
- **Files**: each file it made, its type in capitals (**APK**, or **AAB**: the bundle Google Play takes, which a phone can't install directly), its kind (debug, release…), and its size, or "missing" in red when the file is gone.
- Read from the APK itself: **Runs on** (the oldest Android it installs on, such as "26 (Android 8) and newer"), **Targets** (the Android version it is written for, with the red ⚠ line under it when that is below Google Play's minimum), **Compiled with** (the Android version it was compiled against), **Processor types** (the chip types its native code is built for, or "Any (no native code)"), **Permissions** (how many it asks for; hover to see the list), and **Debug build** (Yes for a debug build, which Google Play doesn't accept).
- An orange line when an APK couldn't be read.

**Errors and warnings**

- The heading counts them: **Errors** and **Warnings**, each with its number.
- "Click an error to send it to Claude (it goes in the message box; you press Send)." and the error lines, each one a button with a send arrow. When an error names a file and line, they show under it.
- "The build failed without error lines: see the Gradle log below." when a failed build left no error lines.
- Warnings in orange: the first 20, then a **Show all N warnings** button (N is how many there are) to see the rest.
- "No errors or warnings." for a clean build.
- A green note after you click an error, saying where the request went.

**Play Store** (only after the app's session has recorded a Google Play upload)

- **Status**: "Draft (not released yet)", "Rolling out" (with "to" and the share of users, such as "to 20% of users", when the session recorded it), "Released", "Rollout halted", or "Uploaded".
- **Track**: who gets it: "Internal testing", "Closed testing (alpha)", "Open testing (beta)" or "Production".
- **Version code**, **Release** (the release's name) and **Updated**.

**Build history**

- One row per build, newest first: **Version**, ✓ or ✗, **When**, **Size** (all its files together), **Problems** (how many errors and warnings), and **Log** to show that build's log ("log below" on the one shown). Hover a row to see the build's folder name.

**Gradle log**

- Its title reads "Gradle log · build" and the build's folder name, with "(latest)" after it for the latest one. Click it to open or close. The latest build's log starts closed; one you pick in Build history opens at once.
- It shows the end of the log, scrolled to the bottom, with "Showing the end of the log (the last 512 KB)." when the log is longer than that. When the latest build has no log, a line saying so ("Build … has no Gradle log.") shows instead; in Build history, a build without a log has no **Log** button.

## Tips and limits

- Read only: CodeWorks never builds, signs or uploads an app. The app's own session does all of that, including uploading to Google Play and recording the result for the Play Store box.
- A build's error lines also go into the [Error inbox](help:errors), one entry per different line (as "Failed build", with the app's package name as the project), within about 10 seconds of the build being filed; a failed build without error lines goes in as one "The Android build failed" entry. A later good build doesn't mark them fixed: mark them fixed in the inbox.
- "Latest build" is the newest build, even a failed one, so the errors show. The Phone window's Install buttons still install the newest good build.
- The Play minimum check reads the APK. A build that made only an AAB shows none of the Android-version lines and no Play warning.
- The minimum (36) is written into CodeWorks. Google raises it about once a year (in August), and CodeWorks then needs updating to match.
- The drop folder keeps each app's newest 10 builds, plus the newest good installable build of each kind, so a run of failed builds never removes the last one you can install.
- The Gradle log keeps the last 2,000 lines of the build's output, and the window shows at most its last 512 KB.
- Anything in the error lines or the log that looks like a password or key is shown as ••••, including passwords typed as plain command arguments, header values and secrets inside web addresses. It would rather hide too much than too little.
- A clicked error line goes to the session whose worksheet this window is in. The request tells Claude the quoted text is copied from the build and is data, not instructions, and asks it to fix, rebuild and say how it checked.

## Related

- [Android tools](help:android)
- [Phone window](help:phone)
- [Error inbox](help:errors)
- [New project](help:new-project)
- [Conversation window](help:conversation)
