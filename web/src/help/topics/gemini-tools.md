---
id: gemini-tools
title: Gemini images and video: pictures and video watching for Claude
kind: feature
feature: gemini-tools
covers:
  - server/src/features/gemini-tools/
keywords: gemini, gemini tools, make an image, make_image, picture, image, generate image, generated-images, nano banana, watch a video, watch_video, video, youtube, yt-dlp, agy, antigravity, google ai pro, subscription, daily cap, 503, busy
stamp: 1e04ee00c018
---
# Gemini images and video: pictures and video watching for Claude

Claude can't make pictures and can't watch videos. Gemini, Google's AI, can do both. With this feature on, every session gets two tools that hand those jobs to Gemini: **make_image** and **watch_video**. You don't press anything: ask Claude for a picture or to look at a video, and it uses them.

Gemini is reached through **agy**, Google's Antigravity command-line tool, signed in with your Google account. It runs on your Google subscription's allowance: **no API key and no billing**. CodeWorks itself runs agy for the session, so the session never touches your Google sign-in.

**agy runs in a sealed box** (bubblewrap): it sees only the job's own scratch folder (the video copy, if any) and a few of its own files (its sign-in and its bundled tools). Your home folder, your keys, CodeWorks' data, your other projects and agy's earlier conversations are not there. CodeWorks needs bubblewrap installed (`bwrap`) and refuses to run agy without it.

**Each job also gets stricter rules of its own**, shown to agy read-only in place of its own settings:

- **A settings file** with every deny rule of your own agy settings, plus no fetching web pages and no downloads. Your own settings file is only read, never changed.
- **A gate** that agy checks before every tool it or its helpers use, with the exact details each call may carry. A picture job may only start agy's own image helper, make the picture (no other pictures sent along) and pass its answer back. A video job may only read files inside its own folder (the video copy). Everything else is refused: web search, web pages, the browser, commands, writing files, and reading anything outside the job's folder, so agy can't read even its own sign-in. If the gate itself fails or takes over 30 seconds, the call is refused too (agy on its own would let it through).

So a video or a description carrying hidden instructions has nothing to read and no way to send anything out except Gemini's answer itself. The network stays on only so agy can reach Google. If your agy settings file can't be read, or has no deny rules, agy isn't run and nothing is counted.

## How to open it

There is no window: the tools live in the sessions. The switch is in **Settings › Features**, in the **Add-ons** group: **Gemini images and video**. It starts off on a new server (where agy may not be installed or signed in). Turning it on reaches sessions started after that; turning it off stops the tools at once (a call says they are off).

## Walkthrough

### A picture

1. Ask Claude for a picture, say "make a logo of a lighthouse, flat style, 1:1".
2. Claude calls **make_image** with a full description, a shape (1:1, 16:9, 9:16, 4:3, 3:4, 3:2, 2:3, 4:5, 5:4 or 21:9) and a short file name.
3. CodeWorks has Gemini make it (about half a minute, sometimes a few minutes) and saves it in the project's **generated-images** folder, named like `lighthouse-logo-20261206-091500.jpg` (JPG or PNG, as Gemini made it).
4. Claude gets the file's path, opens the picture to check it, and asks again with a clearer description if it's wrong.

Open the picture yourself from the **Files** window, in the generated-images folder.

### A video

1. Put the video in the project (mp4, mov, webm, avi, mpeg, wmv, flv or 3gp, up to 500 MB), or have a public YouTube link.
2. Ask Claude what you want to know about it: "what goes wrong at the end of demo.mp4?", or just "summarise this video".
3. Claude calls **watch_video** with the file's path or the link, and your question (left out: a timestamped summary of what is shown, said and heard).
4. A YouTube link is downloaded first (with yt-dlp, at most 720p, two hours and 500 MB), into a scratch folder that is removed afterwards.
5. Gemini watches the picture and the sound together and writes its answer, with times like 01:15. Claude gets it as text. For a still of a moment Gemini names, Claude can cut that frame out with ffmpeg and look at it.

## What each part does

- **Daily caps:** each project may make 50 pictures and watch 20 videos a day (this server's day). They keep a stuck session from using up your Google allowance. A call is counted when agy is started for it: a refused call or a failed YouTube download is not counted. A call past the cap is refused and says so; the count starts again the next day.
- **One job at a time per project:** a second call while one is running is refused ("Gemini is already working on something for this project").
- **Google busy:** Google sometimes answers "503, no capacity". CodeWorks waits about 20 seconds and tries once more; if it's busy again, Claude is told to try later. A busy answer and its retry count once.
- **Allowance used up:** when Google says your subscription's allowance is used up, nothing is retried, and CodeWorks never switches to a paid key.
- **Exam mode and Second look:** a study session during an exam, and a Second look reviewer, can't use either tool.
- **Only this project:** a picture is saved only in the calling session's own project, and only that project's video files are read (no links out of it, no file with a second name). A session outside every project gets neither tool's help.
- **The picture is checked:** CodeWorks takes only a real JPG, PNG or WebP picture that agy made during this call, in this call's own conversation folder (or a helper's that it started), never a file anywhere else.
- **The timeline** of the session gets one line per picture or video.

## Tips and limits

- **Gemini's answer still goes back to Claude:** hidden instructions in a video could still shape what Gemini writes. Claude treats the answer as information from Gemini, not as orders.
- **Everything you send goes to Google:** the description, the video and the question go to Gemini under your Google account. Don't put keys, passwords or other people's private details in them.
- **Every Gemini picture carries Google's invisible SynthID watermark.** Google may refuse some requests (for example real people); Claude is then told what Gemini answered.
- **Only YouTube links** are fetched. For a video elsewhere, save the file into the project first and give its path.
- **Text only from videos:** Gemini describes the video; it doesn't send pictures back. If its run shows no sign it opened the file, the answer says so: check it against the video.
- **Time limits:** a picture gives up after about seven minutes in all, a video after about nine (download included).
- **The models are fixed in CodeWorks** (Gemini 4 Neon, low for pictures and high for videos). If Google retires them, the tools say Gemini gave no answer until CodeWorks is updated.
- **If agy isn't signed in** to Google any more, the tools say so: sign agy in again by running `agy` once in a terminal.
- A session started before the feature was turned on has no tools until it is restarted.
- The daily counts are kept 31 days in CodeWorks' own database; Delete project removes a project's counts and Take everything with me includes them. The pictures themselves are ordinary files in your project.

## Related

- [Settings](help:settings)
- [Files window](help:files)
