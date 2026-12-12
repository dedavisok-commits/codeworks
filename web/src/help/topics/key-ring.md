---
id: key-ring
title: Key ring: the keys your console jobs made
kind: feature
feature: key-ring
covers:
  - server/src/features/key-ring/
  - web/src/features/key-ring/
keywords: key ring, keys, keys tab, api key, service account, oauth client, signing key, upload key, where is my key, which keys, rotate, rotate by, rotation, old keys, overdue, expired key, leaked key, secret, credentials, console key, console_key, dev console, handover
stamp: 6841240c5498
---
# Key ring: the keys your console jobs made

After a few months of [console jobs](help:devconsole), a project can hold a Maps key and a mail key, each saved in a different file by a different job. The Key ring answers "which keys does this project hold, where are they, and which are getting old?" in one list: a **Keys** tab in the Dev Console window.

Each card says what the key is, which site and console project made it, where it was put, what it can do, and its [rotate-by day](help:glossary#rotate-by-day). **A key's value is never kept on a card or in the History**: CodeWorks refuses any card that looks like it holds one. (What the helper sent in a refused call still stays in that session's own conversation log, as everything a session types does.)

It is a Safety feature: on from the start (**Settings › Features**, under Safety, **Key ring**). Turning it on reaches sessions started after that; turning it off hides the tab at once and the helper's tool says it is off. The cards already recorded are kept either way.

## How to open it

Open the **Dev Console** window for a session of the project ([Dev Console window](help:devconsole)). With the Key ring on, the window has tabs along its top: **Console** (the live browser and the History, as before) and **Keys**. Click **Keys**.

## Walkthrough

1. A session's console job makes a key and puts it where the project needs it (a file, or a named store such as the project's `.env`).
2. Right after, the helper records the key with its `console_key` tool: a short name, the kind (API key, Service account file, OAuth client, Signing key or Other), the console site and project, where the key is kept, and one line on what it can do. The job's History gets one line too: "Key recorded in the Key ring: Maps API key (API key), kept in …".
3. Open the **Keys** tab. The keys are listed newest first. Each card shows its name, kind and state (**In use**, **Rotated** or **Deleted**), the site and console project, **Kept in**, **Can**, its **Rotate by** line, and which console job recorded it and when.
4. A key in use whose rotate-by day has gone by is marked **Past its rotate-by day**, and a line above the list counts them.
5. To change the day, pick a date in the card's date box and press **Save day**; **Clear day** sets it back to "not set". When you have replaced a key, press **Mark rotated**; when you have removed it from the console, **Mark deleted**. **Mark in use** undoes either. Nothing is rotated or deleted for you: these buttons only change your record.

## What each part does

- **Rotate by:** the helper gives a day only when it can say why (the provider's own advice, or what you asked for), and the card shows its reason. Otherwise it says **not set**. A day you set says "(set by you)". A rotated or deleted key is never marked as due.
- **Kept in:** where the helper says it put the key, as it said it. CodeWorks does not open or check that file.
- **Only you see the list.** The Keys tab's calls work only from your own browser, signed in, through Apache from one of your devices (on a server, with your Cloudflare Access sign-in); a Claude session's own programs are refused. The cards are kept in CodeWorks' own private state folder, never in the project, so a session can't forge or erase one.

## What is refused

- A card any of whose fields looks like a key or a password (a key format, `NAME=value`, a long random string, a password-like word, also when it is split over two fields or broken up by invisible characters) is refused whole, with a reason naming what tripped the check, and nothing of it is saved. The check over-hides on purpose: an odd-looking name may need rewording. A card that is accepted is always listed.
- The helper can record a key only during its own approved console job, before it finishes.
- Whether or not the Key ring is on, the console job's own text is checked too: its title and plan, its History lines, its summary and its notes per site (key formats, `NAME=value`, a value after Bearer, Basic or Token, a password in an address, long random-looking strings, also a key split up by hidden characters). Such a text is refused, with what tripped the check, and the helper is told to say where the key is instead. A step or error line the browser itself reports is kept as "not kept here" instead. A few everyday forms are let through: "Turned on Basic authentication", "Token: refreshed", OAuth client ids, and dashed names such as my-app-assets-2026-11-02-production. A UUID, a long commit hash or id ("commit …", "sha256: …") and a service account's "Key id …" pass only in a text that names no key, secret, token, API, webhook, password or the like anywhere (so "Heroku API key <UUID>" or "New webhook secret. id …" is refused). A text over 64 KB, or with one unbroken run over 1,024 characters, is refused as too long to check. A refused summary leaves the job open; refused notes leave the site's earlier notes as they were.

## Tips and limits

- **Recorded by console jobs only:** a key made by hand, or outside a console job, is not listed. The tab says so.
- **A card is what the helper recorded,** not a check that the key is safe, still exists, or was never leaked.
- **The check reads one word at a time** (and the whole text for the known key formats): a key cut into pieces by spaces may get through, and so may a weak password written inside a sentence. It catches what a helper writes by mistake; it is not a lock against one trying to hide a key.
- A session started before the Key ring was turned on has no `console_key` tool until it is restarted; its keys show only as History lines.
- If the project's Key ring file can't be read (changed by hand and no longer valid, or a read that fails), the tab lists nothing and a new card is refused, so the file is never written over and its cards are never lost. The helper tells you; the file is in CodeWorks' private state folder, under `console-keys`.
- Up to 500 keys per project are kept; past that, the oldest rotated or deleted ones go first. With 500 still in use, a new card is refused and the helper tells you to mark old ones.
- Cards are kept until you remove the project's record: the planned Delete project will remove them, and the planned Take everything with me will include them (still no values).

## Related

- [Dev Console window](help:devconsole)
- [Settings](help:settings)
