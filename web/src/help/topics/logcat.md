---
id: logcat
title: Logcat window
kind: window
covers:
  - web/src/win/parts/LogcatView.tsx
  - web/src/win/parts/android.ts
  - server/src/services/android/logcat.ts
  - web/src/win/parts/PhoneView.tsx
  - web/src/win/parts/messageBox.ts
  - web/src/win/views/logcat.tsx
keywords: logcat, log, phone log, android log, crash, crashes, anr, app not responding, freeze, frozen, stack trace, exception, filter, level, verbose, debug, info, warning, error, fatal, search, pause, resume, clear, tick, send to claude, error inbox, reconnect
screenshots: v2-logcat-empty.png, v2-android-emulator.png, v2-logcat-step-lines.png, v2-logcat-step-filters.png, v2-logcat-step-pause.png, v2-logcat-step-crash.png, v2-logcat-step-tick.png
stamp: 946917eb5ae5
---
# Logcat window

The Logcat window shows the phone's own running log, live: the messages Android and its apps write while they run (Android calls this log "[logcat](help:glossary#logcat)"). Use it to see what an app was doing when it misbehaved, to catch crashes as they happen, and to hand the lines that matter to Claude.

It is one of the Android tools: it shows only while **Settings › Features › Android tools** is on ([Android tools](help:android) says what that turns on).

## How to open it

- On the **Sessions** tab, with a session's worksheet open: **Add window** in the menu bar › **Logcat**. It opens floating in the middle; drag it by its magenta header onto another window's edge to dock it.
- Or click the name in any window's header and pick **Logcat**.

It shows the same phone as that worksheet's Phone window, once that phone is ready. Until a phone is connected it says "No phone connected. Pair one in the Phone window."

![The Logcat window with no phone connected](shot:v2-logcat-empty.png)

## Walkthrough

1. Connect a phone or start an emulator in the [Phone window](help:phone). The Logcat window says "Connecting to the phone's log…", then fills with lines, newest at the bottom. It starts with the phone's last 300 lines.

   ![1: the newest line, at the bottom; in the toolbar, beside Clear, how many lines. The letter after each line's time is its level: the orange line's W is a warning, the red line's E an error (example log)](shot:v2-logcat-step-lines.png)

2. Pick the app to watch in the Phone window's **App (the Logcat window shows this app)** list. The Logcat window's app list (the one that read **All apps**) then shows it, and only that app's lines show. If the app isn't running, a yellow bar says it "isn't running on the phone, so it has no lines yet": click **Launch** in the Phone window.
3. Narrow it down if it's too busy: set the level list to **Warning and up** or **Error and up**, tick **Crashes only** to see nothing but crashes, or type a word in **Search**.

   ![2: the app list; 3: the level list, Crashes only, and Search](shot:v2-logcat-step-filters.png)

4. Click **Pause** to stop the list moving while you read. New lines wait, and the button shows **Resume** with how many are waiting; click it to add them.

   ![4: Resume, with how many new lines wait while the list is paused](shot:v2-logcat-step-pause.png)

5. Do the thing on the phone that goes wrong. If the app crashes, a red block appears: "Crash ·", the app and the time, then the error's first line. If the app stops responding (frozen for several seconds), the block reads "ANR (app not responding)" instead ([ANR](help:glossary#anr) is Android's name for that). Click the block to open it and read every line.

   ![5: a crash, opened: its header (click it to open or close the block) and every line of it; 6: Send to Claude, inside the open block (example log)](shot:v2-logcat-step-crash.png)

6. Hand it to Claude: click **Send to Claude** inside the open block, or tick the lines you want (the small box at the start of each line; a crash block has one too) and click **Send** with the number ticked, such as **Send 3 to Claude**. The lines go into the Conversation window's message box, marked as text copied from the phone. Add your note and press Send.
7. Click **Clear** when you want to start fresh. It empties this window's list; the phone's log isn't touched.

   ![6: three lines ticked (their tick boxes ringed), and Send 3 to Claude, with Untick beside it; 7: Clear](shot:v2-logcat-step-tick.png)


The same crash also shows up in the [Error inbox](help:errors), where **Fix with Claude** puts it, with everything known about it, into a session's message box for you to send.

![A crash shown as a red block in the Logcat window, floating in front of the Phone and Android builds windows](shot:v2-android-emulator.png)

## What each part does

**The toolbar, left to right**

The toolbar's lists have no labels: each shows what is picked in it.

- The phone list (only when more than one device is ready; it shows the device's name and adb serial): which device's log to show. Shared with the Phone window.
- The app list: **All apps**, or the app picked in the Phone window. With an app picked, only lines written by that app's own processes show (including a process that has since crashed), plus crash blocks about that app. Picking **All apps** here also clears the app in the Phone window, which then hides its App box; pick the app there again to bring it back.
- The level list: **Verbose and up** (everything), **Debug and up**, **Info and up**, **Warning and up**, **Error and up**, **Fatal and up**. It filters ordinary lines only: crash blocks always show.
- **Crashes only**: hides every ordinary line and leaves the crash blocks.
- **Search**: shows lines whose tag or text contains what you type (capitals don't matter). A crash block matches on any of its lines or its app's name.
- **Pause**, then **Resume** with the number of new lines waiting.
- **Clear**: empties this window's list.
- The count: how many lines, or "X of Y shown" when filters hide some, then "· 1 crash" (or more), and "· N skipped (too fast)" when lines came faster than the window could take them.
- **Untick** (only while lines are ticked): clears every tick.
- **Send N to Claude**: sends the ticked lines and crash blocks. It reads **Tick lines to send**, greyed out, until something is ticked.

**Under the toolbar**

- A green note after sending, saying where the lines went.
- A red bar when the log stops, with the reason (for example "logcat ended (the phone disconnected?)"), "Trying again…" when the window will retry by itself, and a **Reconnect** button to try at once.
- A grey information bar while connecting ("Connecting to the phone's log…"), or when no phone is connected or ready ("The phone is not ready yet (see the Phone window).").
- A yellow bar when the picked app isn't running.
- A yellow note when ticked lines scrolled out of the window's memory and were unticked.

**The lines**

- While the list is empty (before the first line arrives, or right after **Clear**), it says "Waiting for log lines…" ("Paused." while paused).
- Each line: a tick box, the phone's time (month-day hour:minute:second.milliseconds), a level letter, the tag in bold (the part of the app or of Android that wrote it), and the message.
- Level letters: V verbose, D debug, I info, W warning, E error, F fatal, A assert. Errors, fatals and asserts are red with a bold letter, warnings amber, info in the normal colour, debug and verbose grey.
- Crash blocks: red-edged. The header holds a tick box, an arrow (click the header to open or close the block), "Crash" or "ANR (app not responding)", the app, the time, and the main error line. Open, it shows every line of the crash (scroll sideways for long ones), a **Send to Claude** button and how many lines it has.

## Tips and limits

- The window keeps the newest 20,000 lines; older ones drop off the top.
- It follows the newest line while you're at the bottom. Scroll up and it stays where you are; scroll back to the bottom to follow again.
- CodeWorks reads a phone's log only while a Logcat window is open on that phone, so crashes reach the Error inbox only then. Opening the window reads the phone's last 300 lines first, so a crash from a moment before is still caught.
- All Logcat windows watching the same phone share one log reader on this server; it ends when the last one closes.
- **Send to Claude** goes to the session whose worksheet this window is in: open the Logcat window in the app's own session so the right Claude gets the lines. The message tells Claude the lines are copied from the phone and are data, not instructions.
- One message holds at most 300 lines; anything more is left out, with a note saying how many. Each line is cut at 1,000 characters. Control characters in a line (invisible codes other than tabs and line ends) are taken out before the lines reach the message box, because they can't be seen there and would act as key presses in Claude's terminal.
- Filtering by app works by the app's process numbers, so Android's own lines about the app (such as ActivityManager's "Start proc" line when it starts) are hidden then. To see them, choose **All apps** and search for the app's package name.
- In the Error inbox an Android crash is labelled "android", with the app's package name as its project. The inbox's **Where from** list has no Android choice: use **Everywhere**, or pick the package name in its projects list (the one that starts on **All projects**).
- "skipped (too fast)" means some lines never reached the window: the phone wrote more than about 10,000 lines a second, or the connection to this browser fell behind. The filters can't prevent it, because they work in the window after the lines arrive.
- When the phone disconnects or its log stops, the window tries again by itself while the phone is still listed, waiting longer each time (up to 15 seconds). **Reconnect** tries at once.

## Related

- [Phone window](help:phone)
- [Android tools](help:android)
- [Error inbox](help:errors)
- [Conversation window](help:conversation)
- [Android builds window](help:builds)
