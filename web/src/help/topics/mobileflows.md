---
id: mobileflows
title: Mobile flows window
kind: window
feature: android-flows
covers:
  - server/src/features/android-flows/
  - web/src/features/android-flows/
keywords: mobile flows, flow, test flow, phone test, ui test, maestro, adb, emulator, test phone, android, sign in test, tap, type, see, swipe, screenshot, secrets, secrets env, mobile json, error inbox, could not run
stamp: b1fc0e9ecbd0
---
# Mobile flows window

A mobile flow is a phone test written as a short plain file in an Android project. The Mobile flows window lists the project's flows, runs one on the test phone or a marked emulator, shows what happened at each step, and saves new flows. It is the local way to check "does the sign-in screen still work after that change" without tapping through it yourself. It is part of the Android tools: it shows only while **Settings › Features › Android tools** is on, and goes off with it ([Android tools](help:android)). A run under way when the switch goes off stops before its next command to the phone, and its result says so (it isn't a failure, so nothing goes to the Error inbox).

## How to open it

- On the **Sessions** tab, with a session's worksheet open: **Add window** in the menu bar › **Mobile flows**. It also sits in the **Android** group. The header is burnt orange.
- Open it in the Android app's own project session: the flows it shows are that project's.

## The flow file

A flow is a file in the project's `flows/` folder named `something.mobile.json`. (Browser flows use `something.flow.json` in the same folder; the two never mix.) Example:

```json
{
  "schema": 1,
  "name": "Sign in",
  "app": "com.example.app",
  "steps": [
    { "launch": true },
    { "tap": "Sign in" },
    { "type": "sam" },
    { "type": { "secret": "LOGIN_PASSWORD" } },
    { "see": "Welcome" }
  ]
}
```

The steps, one word each:

| Step | What it does |
|---|---|
| `{"launch": true}` | Opens the app (it must already be installed on the phone). |
| `{"tap": "Sign in"}` | Taps the words on the screen. Also `{"tap": {"id": "com.example.app:id/ok"}}` for an element id, or `{"tap": {"x": 100, "y": 200}}` for a spot. |
| `{"type": "sam"}` | Types plain text (letters, digits, space and `@ . _ + , : / = -`). |
| `{"type": {"secret": "LOGIN_PASSWORD"}}` | Types a secret by its name. |
| `{"key": "back"}` | Presses back, home, enter, tab or delete. |
| `{"swipe": "up"}` | Swipes up, down, left or right. |
| `{"wait": 1000}` | Waits that many milliseconds (100 to 30000). |
| `{"see": "Welcome"}` | Passes when those words are on the screen (looks for up to 5 seconds). |
| `{"notSee": "Error"}` | Fails when those words are on the screen. |
| `{"screenshot": "home"}` | Saves a picture of the screen. If the phone gives back no picture, the step is marked Could not run and the run stops there. |

A flow is data only. CodeWorks never runs anything a file contains: there is no script step, and each step becomes a fixed command from CodeWorks' own table. A flow is up to 200 steps and 64 KB. The `app` must be an app the Android builds window shows as built from this project's own folder; a flow naming any other app is refused. For that reason the window must be opened in the session started in the project's own folder: a session in a subfolder or a git worktree has a different folder, so it is refused with a message naming both. Before each tap and type step CodeWorks reads the phone's identity again and stops the run if the phone on that connection changed. A flow never runs at the same time as an install, uninstall or clear on the same phone.

## Secrets

A flow never holds a password. A step names one, and CodeWorks reads the value from a file called `.secrets.env` in the project (lines like `LOGIN_PASSWORD=the-value`; see [Secrets file](help:glossary#secrets-file)) only while the flow runs. A result shows the name, never the value. While the step runs, the value is passed to the phone on adb's command line, so another program on this server could see it for that moment; use a test account's password, never a real one. Keep the file out of git: the window warns when `.secrets.env` is tracked by git or not in `.gitignore`. A secret can use only the same plain characters as typed text.

## Walkthrough

1. Pick the phone at the top. Only the marked test phone and marked emulators appear; your daily phone never does. If none shows, mark one with the switch in the [Phone window](help:phone).
2. Tick **Nothing else is using this phone now**. A session may be testing on the test phone by hand and CodeWorks cannot see that, so you confirm it each time: the tick clears after every run, and whenever the phone changes, whether you pick another one or the one you picked goes away and the list shows another in its place (the window then says so).
3. Press **Run** on a flow. The window checks the phone is the marked one right then, and starts the run. The flow shows **Running** and then its result.
4. Press **Steps** to read the result: each step is marked Passed, Failed, Could not run or Not run, with a screenshot of the screen where it failed.
5. To add a flow, type or paste its text under **New flow**, give it a name, press **Check** (it lists any problem in plain words) and **Save**. Save never replaces a file unless you tick **Replace**. A Claude session can also just write the file.

## Passed, Failed, Could not run

- **Passed**: every step did what the flow said. It is not proof the app is right: a screen that loads slowly can pass or fail by timing, so read a pass as "nothing broke that this flow looks at".
- **Failed**: the app did not show what the flow expected. It is recorded in the [Error inbox](help:errors), so **Fix with Claude** works on it like a failed test.
- **Could not run**: the phone, adb or the screen could not be used (the app is not installed, the phone is locked or went away). That says nothing about the app and is not put in the Error inbox.

## Assumptions and limits

- Nothing installs for you: the app must already be on the phone. Install a build from the Android builds window first.
- Steps that read the screen use Android's own screen dump, so a screen drawn without accessibility text (a game, a canvas) cannot be tapped by words; use a spot.
- Runs are checked, in this build, against a stand-in phone only: a real run on a test phone or an emulator is the least tested part. A test phone may be messed up by tapping and typing; that is accepted for it and never allowed on a daily phone.
- One run per phone at a time, and never while an install, uninstall or clear runs on it, by USB or Wi-Fi (the phone is counted by its serial number); a run stops after 5 minutes. Only the last result of each flow and its screenshots are kept, and a project's export carries both; a run's screenshots replace the previous ones only when its result is saved, so a run that never finishes (CodeWorks restarted mid-run) leaves the previous result with its own pictures. A run still going when its project is deleted saves nothing when it ends, and leaves nothing behind.

## Related

- [Phone window](help:phone)
- [Android builds window](help:builds)
- [Logcat window](help:logcat)
- [Error inbox](help:errors)
- [Android tools](help:android)
