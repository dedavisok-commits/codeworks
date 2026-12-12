---
id: dictation
title: Dictate and Read aloud
kind: feature
covers:
  - web/src/win/parts/MicButton.tsx
  - web/src/win/parts/ReadAloud.tsx
  - web/src/lib/speech.ts
  - server/src/routes/speech.ts
  - server/src/services/speech.ts
keywords: dictate, dictation, microphone, mic, voice, speech, talk, speak, transcribe, whisper, read aloud, listen, piper, audio, stop reading
screenshots: v2-dictation-recording.png, v2-dictation-done.png, v2-read-aloud.png, v2-dictation-step-button.png, v2-dictation-step-recording.png, v2-dictation-step-transcribing.png, v2-dictation-step-words.png, v2-dictation-step-readaloud.png, v2-dictation-step-stopreading.png
stamp: 85e3c73d3ac6
---
# Dictate and Read aloud

**Dictate** lets you talk instead of typing: your words are written into the message box for you to check and send. **Read aloud** reads one of Claude's replies out to you. Both run on this server itself, so your voice and Claude's text are never sent to an outside service.

## How to open it

- **Dictate**: the button with the microphone, just above **Send** in the Conversation window.
- **Read aloud**: under each of Claude's messages in the Conversation window, beside **Copy message**.
- **Dictate** also appears beside a few other boxes: the note box of each Pick in the Browser window, Home › Interview me (for your idea), the New project dialog (for your CLAUDE.md notes and each memory entry) and the Rules & memory window (for each new memory entry). There the words are added at the end of that box.

## Walkthrough

### Dictating a message

1. Click in the message box where the words should go, or leave the cursor at the end. If you select some words first, the dictated words replace them.
2. Click **Dictate**. The first time, the browser asks whether CodeWorks may use the microphone: allow it.

   ![1: the cursor in the message box, where the words will go; 2: Dictate, the microphone above Send](shot:v2-dictation-step-button.png)
3. Talk. The button turns into a pulsing red dot, a timer (0:02, 0:03 …) and **Stop**.

   ![3: recording: a red dot, the timer and Stop](shot:v2-dictation-step-recording.png)
4. Click **Stop** when you're done. The button says "Transcribing…" while this server writes out what you said: about 6 seconds for a short clip when the box is quiet, longer when it is busy.

   ![4: Transcribing… while this server writes out what you said](shot:v2-dictation-step-transcribing.png)
5. Your words appear in the box at the cursor, with spaces added where needed. Fix anything that was misheard, then click **Send** yourself. Nothing is ever sent by dictating.

   ![5: your words in the box at the cursor, to check and fix; then you press Send yourself](shot:v2-dictation-step-words.png)

![Recording: the pulsing red dot, the timer and Stop](shot:v2-dictation-recording.png)

![The dictated words in the message box, ready to check and send](shot:v2-dictation-done.png)

### Hearing a reply

1. Under one of Claude's messages, click **Read aloud**.

   ![Hearing a reply, 1: Read aloud, beside Copy message](shot:v2-dictation-step-readaloud.png)
2. It says "Starting…" for a moment, then reads the message through the speakers of the device you are using. The button now says **Stop reading**.
3. Click **Stop reading** to stop. Starting another message stops the first one, and closing the window stops it too.

   ![Hearing a reply, 3: the button now says Stop reading](shot:v2-dictation-step-stopreading.png)

![Reading a reply aloud: the button has turned into Stop reading](shot:v2-read-aloud.png)

## What each part does

- **Dictate**: "Dictate: click, talk, click again. The words go in the message box for you to edit; nothing is sent."
- "Mic…": the microphone is starting.
- Red dot, timer and **Stop**: recording. "Click to stop. Your words go in the message box; nothing is sent." It stops by itself at 5:00.
- "Transcribing…": This server is turning the recording into text.
- **Read aloud**: "Read Claude's message aloud (code blocks are skipped)".
- "Starting…": the first piece of speech is being made.
- **Stop reading**: it is reading; click to stop.
- "Couldn't read": reading failed. Hover the button to see why ("Piper is not installed", "Reading aloud timed out", "Couldn't play the audio" …). It goes back to **Read aloud** after a few seconds.
- Messages above the message box when dictation fails:
  - "Didn't catch any words. Try again a little closer to the mic."
  - "Microphone permission was refused. Allow it in the browser's site settings (the icon left of the address)."
  - "No microphone found."
  - "This browser can't use the microphone here (it needs CodeWorks' secure https address)."
  - "Couldn't start the microphone (…)."
  - "Dictation is busy; try again in a moment"
  - "Couldn't read the recording"
- In the other boxes that have **Dictate** (Pick notes, Interview me, New project, Rules & memory), the same messages show in that box's own place for errors.

## Tips and limits

### Where it runs

- Dictation: the browser records your voice and sends the clip to this server. There, whisper.cpp (a free speech-to-text program) with its English "medium.en" model writes it out; that model was picked for accuracy over speed. The recording is deleted right after.
- To spell your project's own names right, Whisper is given a short list of them first: the project's name, its top-level files and folders, and the files changed in its latest commits. (A folder session, and the Interview me and New project boxes, get no such list.)
- One recording is written out at a time, because it uses every processor core for a few seconds. When three are already in line (the one being written out counts), the next one is turned away with "Dictation is busy; try again in a moment".
- Read aloud: Piper (a free text-to-speech program) with its US English "lessac" voice reads the message on this server, and your browser plays the sound.
- What gets read: code blocks are skipped (it says "Code block." instead), web addresses are read as "link", Markdown symbols are left out, and arrows such as -> are read as "to". Long messages are read in pieces: the first piece is short so reading starts quickly, and each next piece is made while the one before plays.
- The Piper voice stays loaded for 10 minutes after it was last used, so the first reading after a break takes a little longer to start.

### Limits

- English only.
- Up to 5 minutes per recording; a longer one stops by itself at 5:00.
- The browser needs your permission to use the microphone of the device you're on (PC, laptop or tablet). If you refused it, allow it again in the site settings: the icon left of the address.
- Read aloud plays on the device where CodeWorks is open.
- Only Claude's messages have Read aloud, and only those with text in them.
- These are two separate tools, not a voice conversation: Dictate writes, Read aloud reads, and Claude never talks back on its own.

## Related

- [Conversation window](help:conversation)
- [Browser window](help:browser)
- [Interview window](help:interview)
- [New project](help:new-project)
- [Rules & memory window](help:rules)
