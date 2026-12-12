---
id: watch-my-site
title: Watch my site
kind: feature
feature: watch-my-site
covers:
  - server/src/features/watch-my-site/
  - web/src/features/watch-my-site/
keywords: watch my site, uptime, site down, website down, ping, check a site, heartbeat, cron job did not run, scheduled job, late job, backup did not run, dead man's switch, monitor, status, not answering, alert
stamp: 96f0107ee054
---
# Watch my site

Two things that fail without a sound: a website that stops answering, and a scheduled job (a nightly backup, say) that quietly stops running. This feature watches for both and tells you in the top bar. It is a switch in [Settings](help:settings) › Features, in the **Server** group, on to start with. It only tells: it restarts nothing, and it sends nothing off this server (no email, no phone message).

## How to open it

- **The Watch my site card** is in the System pane of the [Activity page](help:activity-page), under the History and Memory headroom cards.
- **The alerts** come to you: a button in the top bar ([The top bar](help:top-bar)), only while a site is down or a job is late.

## Walkthrough

1. **Watch a site.** In the card, type the web address (like `https://example.com/`), pick how often to ask (1 to 60 minutes, 5 to start with) and press **Watch this address**. Nothing is asked until you add it.
2. CodeWorks asks the address with a plain GET, with no cookies and no login. The site counts as **answering** when it replies with anything below 500 (a 404 still means the server is there; a redirect is an answer and is not followed).
3. After **3 failed checks in a row** (an error, no answer in 10 seconds, or a 500 or above) the site is **down**: a red button appears in the top bar, "<name> is not answering", with when it began and why. At the first good answer it is up again and the button goes.
4. **Give a job a heartbeat.** Type the job's name, pick how often it runs (hour, 6 hours, day, week) and press **Give it a heartbeat**. The card shows one line, once: add it to the end of the job's command in its crontab. It starts with `&&`, so it calls CodeWorks on this server only when the job succeeded; a job that fails stays silent and shows up as late.
5. If the call does not arrive within the job's period plus a grace time (a tenth of the period, at least 5 minutes), the job is **late**: "<name> did not check in". When the next call arrives, it clears.
6. In the top bar's list, **Dismiss** is **Not now**: the alert stays hidden until that trouble clears, on every device. Only an alert that is showing can be set aside.

## What each part does

- **Which addresses:** only http and https, written in full, with no user name or password in them. Never one of CodeWorks's own ports, and never a link-local address (the range cloud servers keep their private settings in). A name that points to such an address when it is asked is refused too, and so are IPv6 forms that hide one.
- **Limits:** at most 20 sites and 20 jobs; a site is asked at most once a minute.
- **The heartbeat:** the token is the key: it is long and random, sent in a header (`X-Heartbeat`) and never in the address, so it doesn't land in logs. CodeWorks keeps only a fingerprint of it, so a copy of its database does not reveal it, and it is shown once. The Scheduled jobs card on the Control page hides it as it hides other secrets. As a second layer, only a program on this server can call: a call that came through the web server, or from another address, is refused. A right token is always accepted; after 30 wrong ones in a minute from one calling address, a wrong one from that address waits a minute, so junk can't block a real job.
- **A restart of CodeWorks:** a late mark is cleared only by the job's next heartbeat, never by a restart, so a job that has stopped is still reported when CodeWorks restarts every day. CodeWorks notes when it last ran; a job whose call was due while CodeWorks was off, and so could not be heard, gets a fresh window from the restart (start plus its period and grace). That window is written down, so another restart before it ends doesn't take it back; the job's next heartbeat replaces it.
- **Kept:** the list and its states, and a log of ups, downs and late jobs for 30 days.

## Tips and limits

- **Self-signed or expired certificates.** An https site whose certificate this server doesn't trust (self-signed, expired, wrong name) is checked as down, with "Certificate not trusted" as the reason. Fix the certificate, or watch its plain http address.
- **Not an outside check.** The asking is done from inside this server. A site behind a tunnel can answer here and still be unreachable for visitors, and if the whole server or CodeWorks is down nothing is asked and nothing is told. For that, use a service outside the server.
- **Alerts reach a browser with CodeWorks open.** With notifications on in [Settings](help:settings) and allowed by the browser, each new alert also shows as a desktop notification. A 3 a.m. outage waits until someone opens CodeWorks.
- Jobs on other machines can't call in: a heartbeat is for jobs on this server only.
- Turning the feature off stops the asking and the alerts and makes the heartbeat address answer "not found"; your list is kept.

## Related

- [Server health history and alerts](help:server-health): the server's own numbers over time.
- [Activity page](help:activity-page): where the card sits.
- [The top bar](help:top-bar): where alerts show.
- [Settings](help:settings): the switch.
