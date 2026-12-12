---
id: proof
title: Proof packet window
kind: window
feature: proof-packet
covers:
  - server/src/features/proof-packet/
  - web/src/features/proof-packet/
keywords: proof, proof packet, evidence, what was not verified, not verified, tests passed, test results, build, recording, record the browser, video, screenshot, picture, diff, changes, hand in, show a client, done, finished
stamp: be06c2d087b7
---
# Proof packet window

When a session says "all done, tests pass", the Proof window gathers the evidence in one place instead of asking you to take its word: **what was not verified** (worked out by rules, never from what Claude said), the test and build runs it made with their results, pictures and a recording of its Browser window, and what changed in the project since the session began. **Make the packet** saves it all as one page you can open, keep, or hand to a teacher or a client. It is part of the Engineering features (Settings › Features).

## How to open it

- In a session's [Conversation window](help:conversation), press **Proof** in its header. A Proof window opens on that session's worksheet.
- Or add a **Proof packet** window from Add window.

## Walkthrough

1. Before you check the work in the [Browser window](help:browser), press **Record the Browser window**. From then on, what this session's Browser windows show is kept, two pictures a second, until you stop it or it reaches its limit (about two and a half minutes). **Take a picture now** keeps one picture of each of the session's open Browser windows.
2. Read **What was not verified**. For example: no tests were run; the tests last ran before the last edit; a run failed; a test runner CodeWorks can't read; no page was looked at; changes not committed.
3. Read **Tests and builds** (each command's last run, when, and its result) and **What changed since the session began**.
4. Under **What goes in the packet**, untick what you don't want in it.
5. Press **Make the packet**. A recording still running stops first (the window says so). It appears under **Saved packets**: **Open** shows it as a page in a new tab, **Video** opens the recording, **Delete** removes it. The pictures and recording you gathered are used up; the next packet starts from nothing. While a packet is being made, starting a recording or taking a picture for that session is refused (from any window or screen, with "A packet for this session is being made"), so nothing gathered meanwhile is thrown away: try again once it is done.

## What each part does

- **Record the Browser window / Stop recording**: keeps what this session's Browser windows show while they are open. One rule decides what is kept: a picture of a page is kept only once a check that started after it was taken found no password field anywhere on the page (in any of its frames, a payment or sign-in frame included), and only if the page hasn't shown one since it last loaded a new page. So pictures are written a moment after they are taken; a page that showed a password field is never recorded again until it loads a new page and a check after that finds nothing (a "show password" button or a change of address inside the same page changes nothing), and the pictures waiting when a page changes are thrown away. Going Back or Forward to an address where a password field was seen, or to any address the page went to while it counted as having shown one, counts as showing one again. A page that was already open before the recorder was on (the feature turned on later) isn't recorded until it is reloaded. A check that can't be sure (part of the page doesn't answer, an embedded frame such as a sign-in box goes away while it is being checked, or no answer within 5 seconds) counts exactly as a password field seen: the pictures waiting and the window's newest picture are thrown away, and the page isn't recorded again until it loads a new page (reload it) and a check after that finds nothing. This holds even when the page changed its address while it was being checked. So a page whose embedded frames come and go (ads, widgets) or that is slow to answer can stop recording: reload it to record it again. A page where password fields were seen at a great many addresses (500) stops being recorded at every change of address until it is reloaded. One thing no check can see: a password field inside a page's closed shadow root (a part of the page that hides itself from everything outside the page's own code); such pages are rare, but look at what was kept before you share it. Nothing is kept either from developer consoles that show keys (the console helper's sites, Google Cloud, Firebase, AI Studio, the Anthropic, OpenAI and xAI consoles, GitHub and the like), or from a console job's browser. Addresses are written without their query or login. What was recorded survives a CodeWorks restart, but the recording itself stops: the window shows Not recording until you press Record again, which carries on from the frames already kept (they still go into the packet).
- **Take a picture now**: one picture of each open Browser window of this session, by the same rule: the window's newest picture, kept only when a check run as you press the button finds no password field and the page hasn't changed since; a check that can't be sure counts as a field (the page then waits for a reload, as above); at most 50 per packet. The window says which pictures weren't taken and why.
- **What was not verified**: the rules' list. It never grades the work; "nothing missing" is not proof the work is right.
- **Tests and builds**: test and build commands are told apart from others by the same rules the Error inbox uses. A run whose output CodeWorks can't read shows as "result not understood", never as a pass. The end of each run's output is in the packet, masked.
- **What changed since the session began**: the files that differ from the commit the project was at when the session started (committed since or not, and new files git doesn't track yet), the commits since, and the patch. CodeWorks notes that commit when the session starts; for a session from before that, it goes by commit dates, which can be set back.
- **What goes in the packet**: tests and builds, the changes, pictures, the recording.
- **Saved packets**: newest first, with how many things were not verified and the packet's size.

## Tips and limits

- **A recording of pages working proves little on its own.** The packet always puts the tests and what was not verified first.
- **Pictures and videos can't be masked.** They can show names, mail or data on a page. Untick them, and look before you share a packet. Text (test output, the patch, addresses) is masked: anything that looks like a key or password is hidden line by line, `.codeworks` is left out of the patch, and a file whose name says it can hold keys (or whose name can't be read plainly) shows only as hidden.
- **The recording covers the Browser window on this server only**, never your own browser (so not the Preview window), and only while a Browser window of the session is open.
- **The video** is made with `ffmpeg` inside the command sandbox (bubblewrap) when this server has both; otherwise the packet shows a strip of frames and says so. The packet's page shows a few frames and names the video file; open the video with the **Video** link (the page runs sandboxed and can't play it itself).
- **Where packets live:** in CodeWorks' own state folder on this server, never in the project (a session can change its own project). A packet is at most 150 MB, and all packets and gathered pictures and recordings together at most 1 GB: past that, the oldest packets go. Pictures and recordings that never became a packet are thrown away after 48 hours untouched, once their session has ended. Delete project removes a project's packets and what was gathered for them, and stops their recordings. Nothing leaves the server unless you move a file yourself.
- **Only you** can record, take pictures, make or delete a packet (from your own browser, the same check the Done gate uses). Not available for folders that aren't projects.
- A packet doesn't attach to anything else (a hand-in, or a card in the [Finished work](help:finished) list): it stands alone.

## Related

- [Browser window](help:browser): what the recording records.
- [Changes window](help:changes): the project's changes, commits and restore points.
- [Replay window](help:replay): step through the whole session moment by moment.
