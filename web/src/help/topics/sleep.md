---
id: sleep
title: Sleep and wake
kind: feature
feature: sleep
covers:
  - server/src/features/sleep/
  - web/src/features/sleep/
keywords: sleep, wake, asleep, idle sessions, free memory, give back memory, ram, swapping, out of memory, pin, keep awake, sleep now, idle time, timer, close idle sessions, resume, wake and send, cold cache, re-reads the conversation, small server, four gigabytes
stamp: 8cd09417ead1
---
# Sleep and wake

A session that has sat idle can give its memory back. Sleep closes Claude Code in it the way the End button does and marks the session **Asleep**; the conversation stays on disk. When you answer it, press **Wake**, or a job you lined up in [Up next](help:upnext) comes due, CodeWorks starts the same conversation again with the same settings, and then delivers your message. It is meant for a small server where a few sessions left open all evening would otherwise use up the memory and make everything slow.

It is off until you turn it on (Settings › **Features**, under **Sessions and cost**, Sleep and wake). Turning the feature on only adds the buttons. The timer that puts idle sessions to sleep by itself is a separate yes, off until you turn it on in the feature's card.

## How to open it

- Settings › **Features** › **Sleep and wake**: the switch, and its card with the timer, the idle time and the optional memory test.
- On the [Home page](help:home), every running session of yours gets a **Sleep** button and a pin beside its other buttons; a sleeping one shows **Asleep** and a **Wake** button.

## Walkthrough

1. **Turn it on.** Settings › Features › Sleep and wake. Nothing sleeps yet.
2. **Try it by hand.** On Home, press **Sleep** on a session that is idle. A window says exactly what will happen, or why that session has to stay awake. Press **Sleep now** to go on, or **Cancel**.
3. **See it asleep.** Its row says **Asleep** with a **Wake** button, its worksheet tab says **· Asleep**, and its Conversation window shows a strip at the top.
4. **Wake it.** Press **Wake** on Home or in the strip, or write your message in the strip and press **Wake and send**: the conversation starts again first, then your message is typed once Claude is ready. Resume in History also works and clears the sleep.
5. **Let the timer do it (optional).** In the card, turn on **Put idle sessions to sleep by themselves**, set the idle time (30 minutes to start with) and press **Save**. Optionally set a memory share: then only the idlest session sleeps, and only while available memory is under that percent.

## What each part does

- **Sleep** (Home): checks the session, tells you what it will do, then closes it. Only you can press it; a Claude session cannot put anything to sleep.
- **Pin** (the pin beside Sleep): keeps that session awake. The timer and Sleep now both leave a pinned session alone until you unpin it.
- **Asleep** (Home row, worksheet tab): the session is closed to give its memory back. It is not ended: its tab stays, and Up next does not pause its jobs.
- **Wake** (Home row, Conversation strip): starts the same conversation again with the same model, mode, account and folder it was launched with.
- **The timer** (the card): once a session has been idle for the set time, the same checks as Sleep now are made and, if all pass, it sleeps. Turning the timer or the feature off takes effect at once, even partway through a round: no further session is put to sleep.

## Tips and limits

### What keeps a session awake

Sleep asks the same questions as [Helper sessions](help:helper-sessions) and leaves a session awake while any of these is true. A check that cannot be made keeps it awake.

- Claude is working, is asking you something, or its last turn failed.
- A background command, a helper or a scheduled wake-up is still running in it. (Closing it would stop that work.)
- It has an open item in Waiting On You, an unanswered Ask AI question, a console job, or a job waiting in Up next.
- A Terminal window or a real terminal is attached, there is unsent text in its message box, or a handoff is under way (or written and waiting for you).
- It is pinned, it is an always-on background session, it is a helper that Claude opened, it was not started by CodeWorks, or it has nothing said in it yet.
- Its screen shows a repeating or scheduled task such as a loop. This is a match on the screen's words and may miss one, so pin a session that runs a loop.

### What waking costs

Waking re-reads the whole conversation once, which uses some of your Claude usage, more if the pause was long. Sending a message to a session left open after the same break would cost the same, so Sleep adds little on top of a long pause; the cost is the reason the timer is opt-in. The Wake strip says so before you wake.

### What it cannot do

- Only three things wake a session: **Wake**, **Wake and send**, and a due Up next job that you lined up from your own browser. A due job that something else wrote (a Claude session, say) never starts anything: the session shows **Job waiting to wake it** on Home and in its strip, and nothing is sent until you press Wake yourself. Messages from other sessions cannot reach a sleeping one. An item waiting on you or a question card keeps the session awake in the first place, so those never need a wake.
- Writing in the normal message box does not wake a sleeping session (it has no terminal to type into): use the strip's **Wake and send**, or **Wake** first.
- The mark that says you lined a job up, and the record that a session sleeps, are kept in CodeWorks' own files, which a program running as the same user as the sessions could change. That is the same limit as the rest of CodeWorks; a wake runs the same start checks as any start.
- A job set for a later time or for a usage reset does not wake a sleeping session early: it wakes it when the job could go.
- A sleeping session is saved in CodeWorks' own database, so it stays asleep through a CodeWorks restart. If you turn the feature off while sessions sleep, they count as ended again: Resume in History starts them.
- The tab may get a new terminal name after a wake; it is still the same session and the same tab.
- How much memory an idle session holds was not measured here, so there is no promised saving.

### Assumptions this was built on

- Claude Code can resume a conversation from its saved file (the same thing Resume uses), so a closed session loses nothing it had written down.
- A session counts as idle when nothing has happened in it for the set time, from the last event, the last turn end or your last typing in it.

## Related

- [Helper sessions](help:helper-sessions)
- [Up next window](help:upnext)
- [The Home page](help:home)
- [Features and switches](help:features)
- [Sleep and wake](help:glossary#sleep-and-wake)
