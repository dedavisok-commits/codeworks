---
id: fuel-forecast
title: Fuel forecast
kind: feature
feature: fuel-forecast
covers:
  - server/src/features/fuel-forecast/
  - web/src/features/fuel-forecast/
keywords: fuel forecast, forecast, burn rate, at this rate, 5-hour limit, runs out, run out, running out, pause which, hold its queue, stop it now, how was this worked out, usage limit, pace, range, estimate, share, who is using
stamp: 50ed1e641ba4
---
# Fuel forecast

A look ahead at your 5-hour limit. The meters say "5h 82%" and when it resets; they don't say whether that is a comfortable 82% or one that will be 100% in ten minutes. When the work in progress would use the limit up before it resets, the top bar shows a pill such as **5-hour limit in ~25 to 60 minutes**, and its card says it in full: "At this rate the 5-hour limit runs out in about 25 to 60 minutes and it resets in 2 h. 3 sessions are working: alpha 55%, beta 30%, gamma 15%." Then it asks **Pause which?** and leaves the decision to you. When the limit would not run out before the reset, nothing shows at all.

It only warns and offers. It never stops anything by itself. Stopping at a ceiling you set is the [Hard fuel stop](help:fuel-stop).

## How to open it

- The switch is in Settings › **Features**, under **Sessions and cost** (Fuel forecast). It starts on, and is quiet unless a limit is near.
- The amber pill is in the **top bar**, among the alert buttons. Click it for the card.

## Walkthrough

1. Work as usual. Nothing shows while the limit is far away or the window resets first.
2. When the pill appears, click it. The card gives the range and the reset, and lists the sessions using the fuel with their share of the last hour.
3. For a session you want to slow down, press **Hold its queue (N)**: its waiting Up next jobs are paused, so none goes until you resume them in its [Up next window](help:upnext). Or press **Stop it now**: it sends Esc to the session, like the Conversation window's Stop button. That can cut a step short, so use it when you mean it. It is offered only while Claude is working (Esc would close a waiting question unread), and is checked again when you press it.
4. **How was this worked out?** shows the readings and the time spans the range came from.

## What each part does

**The range.** CodeWorks keeps a short history of your readings for the current window and works out how fast the percent is rising over the last 15, 30 and 60 minutes. The fastest rate gives the early end of the range, the slowest the late end. The range is kept at least half as wide again as its early end, because readings come when a turn ends and the percent moves in steps, and its late end is never after the reset (then the card says "or it resets first"). Both ends are rounded to 5 minutes, except close to the reset, where they show the whole minutes left before it. A single stretch of readings is widened the same way, and the working says so.

**What it will not say.** Nothing shows when there is no reading, only one reading in the window, a newest reading more than 30 minutes old, usage that has not risen, a limit already used up, when the early end falls after the reset, or when the reset is less than a minute away. "How was this worked out?" says which.

**Which readings count.** The same trusted record as the [Hard fuel stop](help:fuel-stop): the highest percent seen in the window, so one odd low reading from a session adds nothing to the history, and a new window that only a session's reading opened is left out until a check CodeWorks runs itself agrees. A new window starts the history afresh.

**Who is using it.** Each session's share is its new tokens (input, cache writes and output; not cached re-reads) in the last hour, among the sessions running on that account. It is an estimate: how Anthropic weighs cached re-reads against new tokens in the limit is not verified. A helper agent's tokens count for its session (checked in Claude Code's transcripts, where a helper's lines carry its parent's session id). Each row is named as the session is everywhere else in CodeWorks, so two sessions in one project can be told apart. Sessions you hid are left out unless hidden ones are shown, and the automatic desks are listed for their share but get no buttons. A session moved between accounts counts under the account it is on now.

**Only you.** Holding a queue needs proof that it came from your own browser (the same check as approving in the Done gate): a Claude session's call is refused. Stop it now is the Conversation window's own Stop key press.

## Tips and limits

- It is a forecast: it assumes the work goes on at the same pace, and a long quiet spell followed by a burst can fool it. It shows a range for that reason.
- With two Claude accounts each has its own forecast, counting only its own sessions.
- It needs readings: they come after each turn and from a check about every 5 minutes when an account has been quiet. On plans where the 5-hour figure isn't given (not checked on Team, Enterprise or an API key) nothing shows.
- Holding a queue doesn't stop a turn already running; use Stop it now for that.

## Related

- [Hard fuel stop](help:fuel-stop)
- [Up next window](help:upnext)
- [Top bar](help:top-bar)
- [Features and switches](help:features)
