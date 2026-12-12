---
id: flows
title: Flows (save a browser run as a test)
kind: feature
feature: flows
covers:
  - server/src/features/flows/
  - web/src/features/flows/
keywords: flows, flow, record, replay, save this browser run as a test, browser test, click through, sign-up, regression, pass or fail, flows folder, flow.json, secrets.env, password, expect text, check, student, deadline
stamp: 3c669c8cd5f4
---
# Flows (save a browser run as a test)

A **Flows** button in the Browser window's toolbar. You use your page by hand while CodeWorks records the steps (open an address, click, type, press Enter). You read the steps, add a check or two ("this text is on the page", "the address is now `/welcome`"), name the flow and press **Save**: it becomes a plain file in your project, `flows/<name>.flow.json`. **Replay** runs it again in a fresh page and says **pass** or **fail**. A failure becomes a row in the [Error inbox](help:errors) (with **Fix with Claude**) and a line on the session's timeline.

Two honest limits come with it. Recorded clicks break when the page changes, so a failure means "the page changed or the app broke", not a verdict on anyone's work. And a pass only means every step and check ran, not that the work is right: a flow with no check says so, because it passes by doing nothing wrong.

## How to open it

- In the **Browser** window, press **Flows** (in the toolbar, after **Snap before**).
- The switch is in Settings › **Features**, under **Engineering** (Flows). It starts on in both editions.

## Walkthrough

1. Open your project's page in the Browser window (for example its dev server).
2. Press **Flows**, then **Record this window**. The dialog closes so you can use the page. While it records, the button reads **Recording (n)**, with the number of steps so far, and a **Stop recording** button sits beside it. A recording nobody stops is dropped after 30 minutes.
3. Use the page as normal, then press **Stop recording**. The dialog opens with the steps listed, and nothing has been written yet. If the stop fails (for example the session has ended), the dialog opens with the reason instead. **Read every step**: a detection can miss a secret in text you typed or pasted, and what is shown is exactly what gets written. Remove a step you don't want with **Remove**.
4. Add at least one check: type a text that should be on the page and press **Add**, or give the address the page should end on.
5. Type a name (lower-case letters, digits and hyphens). Open "The file that will be written" to read exactly what will be saved. Press **Save**. If a flow of that name exists, the button changes to **Replace the saved flow**: nothing is replaced unless you press that. A replaced flow starts with no result: the old flow's last pass or failure, and its picture, go with it.
6. Under **Saved flows in this project**, pick the project's web server and press **Replay**. The steps of the file are shown first (the file may have been changed since you saw it; Claude can write these files) and nothing runs until you press **Replay these steps**; a flow you saved a moment ago runs at once. The result shows the checks that held, or the failing step, a picture of the page at that moment and a note if any step had to be tried twice.

## What each part does

- **What is recorded:** addresses you type, left clicks, text you type or paste, and Enter, Tab, Escape, the arrow keys and Delete. Each click is saved with several ways to find the element (its test id, role and name, label, placeholder, text, then a short selector), tried in that order at Replay. **Not recorded, and said so:** scrolling, hovering, dragging, double clicks, right clicks, the Back, Forward and Reload buttons and shortcut keys.
- **Where it records.** Only while the Browser window shows a page on this server (a dev server or an Apache site of yours). On any other page, or on a developer console that shows keys, nothing is recorded and the dialog counts it as left out. Inputs are worked through in order; one that had to wait more than a second for the page is left out and counted as "too slow", never recorded out of order.
- **Secrets are never kept.** Text typed or pasted into a password field (or a field whose name, label or placeholder says password, token, key, card number...), and any text the secret masker would change, is dropped, and once a password field is seen on a page everything typed on that page counts as a secret until you go to another page; a name, label or selector the masker would change is dropped too; the step names a secret instead, such as `PASSWORD`. Which field you typed into, and whether it is a secret, is read the moment you start typing there; typing still waiting when the page changes is dropped and counted. The masker checks the whole text a step ends up with, not only each piece; once that makes a step a secret, more typing into the same field on that page joins the secret. **Save** refuses a step or description the masker would change, and says which part of the step tripped it (never the text itself). What a recording has caught so far is shown only to your own CodeWorks, never to a program a session runs. At Replay the value is read from `flows/.secrets.env` in the project (lines like `PASSWORD=...`; each line is read whole, however long). The file may be up to 8 KB: a bigger one is refused and Replay says so, rather than treating every secret as missing. Keep that file out of git. Cookies, headers and what the page sends are never read. Addresses are saved as a path with token, key and password parts of the query removed.
- **The file is data, not code.** A flow holds only seven kinds of step (open, click, type, press, three checks). Replay never runs anything from the file, so a flow written by Claude or by hand can't execute anything.
- **Replay's limits.** It uses CodeWorks' own browser in a fresh page, only on a web server that Preview's Detected ports ties to this project and is on port 1024 or higher. The flow keeps to that server: a step that ends up elsewhere fails. Requests to CodeWorks' own ports are blocked, data is sent only to that same server, and addresses that look like logging out or deleting are blocked. Each step waits for its element and is tried once more after a short pause; the whole run is cut off after 90 seconds (a step still going then is stopped and not tried again; taking the picture of the failure and closing the page can add a few seconds). Replays run one at a time: two more can wait their turn, and one pressed while two are already waiting is refused at once with "try again in a moment".
- **Results** are kept in CodeWorks, not in the project, so a session can't edit its own pass. The last result of each flow is shown in the dialog. CodeWorks keeps the last results of up to 100 flows per project and 200 projects; a result it lets go of takes its failure picture with it, and so does deleting the project. A result is shown only under the flow file it was replayed from: a Replay of a flow you have since replaced is not shown under the new one.
- **Same logins as the Browser window.** Recording reads only what you do in the window you record, in memory, until you press Save. Replay shares that browser's profile, and the browser keeps `localhost` cookies together whatever the port, so a login of another project's server on `localhost` can ride along.
- **Written down as assumptions:** the file names are agreed with the API client: flows in `flows/` as `<name>.flow.json`, saved requests in `requests/` as `<name>.request.json`, each folder with its own optional `.secrets.env`. Mobile flows use another extension in the same `flows/` folder. Adding a check straight from Pick, a Done gate hook and a Playwright file export are not built.

## Tips and limits

- Keep flows short. A long recording breaks on the first change to the page.
- A flow needs a check to mean anything: add "this text is on the page" for the thing you care about.
- If a click can't be found, the failure names the step and says the page changed or the app broke. Look at the picture first.
- Turning the feature off hides the button, stops recording and stops the routes at once; the flow files stay in your project.

## Related

- [Browser window](help:browser)
- [Error inbox](help:errors)
- [Features and switches](help:features)
