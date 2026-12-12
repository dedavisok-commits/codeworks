---
id: phone-page
title: Sending files from the phone
kind: feature
covers:
  - web/public/phone.html
  - web/public/sw.js
  - web/public/manifest.webmanifest
  - server/src/routes/v2.ts
  - server/src/services/deliver.ts
  - web/src/shell/MobileShell.tsx
  - web/src/panels/registry.ts
  - server/src/lib/testRuns.ts
keywords: phone, phone page, phone.html, send from phone, phone screenshot, upload from phone, screenshot, photo, camera, share, share to codeworks, share sheet, send files, tablet, note for claude, send to claude now, just add it
screenshots: v2-phone-page.png, v2-phonepage-step-session.png, v2-phonepage-step-files.png, v2-phonepage-step-send.png, v2-phonepage-step-done.png, v2-phonepage-signin.png
stamp: f276272607d7
---
# Sending files from the phone

The phone page is a small page made for the phone: pick a running session, add screenshots, photos or any other files, write a note, and send them to Claude. The phone's Share menu can send to it directly.

## How to open it

- On the phone or the tablet: the address you open CodeWorks at, with `/phone.html` added, in Chrome (for example https://codeworks.example.com/phone.html behind Cloudflare: the address of your [door](help:door)). Bookmark it, or add it to the home screen.


- From any app's **Share** menu: **CodeWorks**, once CodeWorks is installed on the phone (part 2 below).
- The installed app also has a shortcut straight to this page, **Send a file to Claude**; the phone lists it when you press and hold the CodeWorks icon.

## Walkthrough

**Part 1: send from the phone page**

1. Open the phone page. If the phone's login has run out, it asks for the CodeWorks password first (the same password; Signing in).
2. **1 · Which session**: tap the session the files are for. Only sessions running in CodeWorks are listed (never the [test sessions](help:glossary#test-session) CodeWorks' own automatic tests start, nor the sessions you hid on Home), the most recently active first, each with its project and state. One is always picked to begin with: the one you tapped last time, if it is still running, else the most recently active one. So check which card has the blue outline before you send. The page remembers your pick for next time.

   ![2: the picked session, outlined in blue; tap another card to pick it instead](shot:v2-phonepage-step-session.png)

3. **2 · Files**: tap **📎 Pick files, screenshots or take a photo**, then take a photo or pick from your photos and files; tap it again to add more, up to 10. Pictures show as thumbnails, other files by name.

   ![3: Pick files, screenshots or take a photo; above it, what you added (a screenshot as a thumbnail, a PDF by name)](shot:v2-phonepage-step-files.png)

4. **3 · Note for Claude (optional)**: say what the files are about, for example "The login button overlaps the logo on my phone".
5. Send it one of two ways:
   - **Send to Claude now**: the note and the files' paths are typed into Claude's input line, and Enter is pressed to send them at once (see Tips and limits).
   - **Just add it (I'll send from the PC)**: they go into that session's message box in a Conversation window on the PC, where you finish the message and press Send. Pictures show as thumbnails above the box, where **Mark up** lets you circle, crop or blur them first ([Mark up pictures before they go to Claude](help:markup)). With no Conversation window of that session open anywhere, they go into Claude's input line in the Terminal window instead, without being sent.

   ![4: the note for Claude; 5: Send to Claude now, and Just add it (I'll send from the PC)](shot:v2-phonepage-step-send.png)

6. A green message says what happened, for example "Sent 2 file(s) to Claude." or "Added 1 file(s) to the message box on the PC. Press Send there." The page clears, ready for the next send.

   ![6: the green message saying what happened](shot:v2-phonepage-step-done.png)


![The phone page: pick the session, add files, write a note, send](shot:v2-phone-page.png)

**Part 2: Share → CodeWorks**

1. Once: install CodeWorks on the phone. Open CodeWorks' address in Chrome and sign in (behind Cloudflare, on Cloudflare's page first: Chrome offers Install only after that), and from Chrome's ⋮ menu install it as an app (Install app, or Add to Home screen then Install). The Share menu lists CodeWorks only after this. More in [CodeWorks as an app on the PC](help:installed-app).
2. Take a screenshot, or open a PDF, a recording or any other file, and tap **Share**.
3. Pick **CodeWorks**. The phone page opens with the shared files already under **2 · Files**.
4. Pick the session, add a note if you like, and send as in Part 1.
5. If the phone's login had run out, the page asks for the password first and says how many files are waiting ("📎 2 files waiting. Sign in to send them."). After the password the files are still there, even if you closed the page in between ("Signed in. 2 files ready below: pick the session and send.").

   ![Part 2, 5: the sign-in with shared files waiting ("📎 2 files waiting"), the Password box and Sign in](shot:v2-phonepage-signin.png)


## What each part does

- **Sign in** (only when needed): the **CodeWorks password** box and **Sign in**. Waiting files are counted above it.
- **1 · Which session**: one card per session running in CodeWorks, with a dot (green working, amber needs you, grey idle), its name, and "*project* · *state*". The picked one is outlined in blue. With none: "No sessions are running in CodeWorks. Start one on the PC first."
- **2 · Files**: thumbnails of the pictures, 📄 and the name for other files; **📎 Pick files, screenshots or take a photo**; and the tip "on Android, Share any file (screenshot, PDF, recording…) and pick CodeWorks."
- **3 · Note for Claude (optional)**: your words, which go before the file paths.
- **Send to Claude now**: saves the files on this server, types the note and their paths into Claude's input line, and presses Enter. It can't be pressed until a session is picked and at least one file is added.
- **Just add it (I'll send from the PC)**: saves the files and puts the note and paths where you'll send them from the PC (see Part 1, step 5).
- The message at the top: green when it worked, red when it didn't, starting "Not sent:" with the reason.

**What arrives on this server**

- The files are saved in the session's uploads folder: *project*/.codeworks/uploads/, or a [folder session](help:glossary#folder-session)'s own uploads folder. Only your own account on the box can open them: saving there makes the project's .codeworks and uploads folders private if they aren't yet (see [Upload](help:upload)).
- Pictures (PNG, JPEG, WebP, GIF, HEIC or HEIF) are named phone-*date*-*time* with their own ending, for example phone-2026-10-13-19-05-12.png; other files keep their own names (odd characters become _), with -1, -2… added when the name is taken.
- Claude gets your note followed by the paths; with no note, the paths followed by "(file from my phone)" or "(files from my phone)". Claude Code opens picture paths as real pictures.
- The session's Timeline & notes and Activity windows show a 📱 line saying how many files came from the phone and where they went.

## Tips and limits



- Up to 10 files per send, each up to 200 MB ("*file* is larger than 200 MB; nothing was sent"). Shares wait up to 10 files in all.
- The note is kept to its first 4,000 characters, and hidden control characters in it (the invisible codes a terminal reads as keys, such as Escape, which can come along in pasted text) are taken out before it goes anywhere; line breaks and tabs stay.
- Any kind of file works. A share with no file in it, such as a plain link, says "Nothing was added: the share had no files."
- **Send to Claude now** types straight into Claude's input line without first checking whether Claude is in the middle of asking you something (the Conversation window's Send does check). So does **Just add it** when no Conversation window of that session is open. When the session shows as needing you, use **Just add it** and send from the PC, or answer Claude's question first.
- **Send to Claude now** presses Enter a moment after typing and doesn't check that the message went (the Conversation window's Send does check, and presses Enter again if needed). Claude Code reads each picture as its path is typed and can miss that Enter, so if the message is still sitting in Claude's input line (the Terminal window), press Enter there.
- The session must still be running when you send: one that ended meanwhile gets "That session is not running."


- If the login runs out while you are on the page, a send says "Not sent: you were signed out. Sign in, then press Send again. Your files and note are kept."
- The time in a picture's name is in UTC, not this server's local time.
- CodeWorks never deletes what you send; the files stay in the uploads folder.
- Opening the main CodeWorks address on a phone held upright shows an older, simpler phone layout instead of the full CodeWorks: one panel at a time, with Terminal, Needs you, Prompt, Activity and More along the bottom. For sending files, the phone page is the quicker way.

## Related


- [Conversation](help:conversation)
- [Upload](help:upload)
- [Mark up pictures before they go to Claude](help:markup)
- [Start here](help:start)
- [CodeWorks as an app on the PC](help:installed-app)
- [Timeline & notes](help:timeline)
