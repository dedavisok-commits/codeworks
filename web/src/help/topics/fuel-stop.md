---
id: fuel-stop
title: Hard fuel stop
kind: feature
feature: fuel-stop
covers:
  - server/src/features/fuel-stop/
  - web/src/features/fuel-stop/
keywords: hard fuel stop, fuel stop, ceiling, usage ceiling, over budget, paused over budget, stop at, 5-hour limit, 5 hour window, usage limit, raise, lift, budget, run out, small plan, student, session ceiling, account ceiling, fuel pill, warn, 80 percent
stamp: 2801adf20b17
---
# Hard fuel stop

A ceiling you set on your own 5-hour usage, so a long job started before class doesn't leave you with an empty window. It is "no more than 90% of this 5-hour window" for a whole account, or "this session may use 10 points" for one session. Near the ceiling the top bar warns you. At it, work pauses between steps, never in the middle of a command: Up next holds its jobs, the next message you (or a helper) send is blocked with a plain reason, and a turn that is still running is asked to finish the step it is on and then stopped after it. A session that is paused shows on **Needs you** as **Over budget**, until you raise the ceiling or the window resets.

**What it is, and is not.** It is a local stop on your own numbers: CodeWorks reads the percent of the 5-hour window that Claude Code reports about your account, and compares it with the ceiling you set. It is not a cap set by Claude's servers. Nothing here changes what your plan allows, and it never gives you more usage.

## How to open it

- The switch is in Settings › **Features**, under **Safety** (Hard fuel stop). It starts on. Turning it off stops it at once; turning it on reaches sessions started after that for the part inside a session (the other parts start at once).
- The account ceilings are on the card under the switch, in Settings › Features.
- The **top bar** shows a pill only when a ceiling is within 20% of being reached ("Fuel: 5h 75% of 90% ceiling") or has been ("Paused: over budget"). Click it for the readings and the Raise buttons.
- The **Up next** window has a **Fuel stop** section for the session: the account's and the session's ceilings, Raise, and a box to set or remove this session's own ceiling.
- The **New session** dialog has a **Stop this session after it uses** box, blank unless you want one.

## Walkthrough

1. Open Settings › Features, switch **Hard fuel stop** on, and look at the card: each account has a ceiling in percent of its 5-hour window, 90 until you change it. Type a number and press **Save**, or **No ceiling** to take it off.
2. Work as usual. Nothing shows while you are well below it. At 80% of the ceiling the pill appears in the top bar.
3. At the ceiling: Up next holds ("j2 waits: over budget. …"), a message you send in that session is refused with a reason (Claude Code keeps what you typed in the box), and a turn that is still running gets a note first ("finish the step you are on and stop"), then is stopped after its step if it carries on (after a few more tool calls or 90 seconds from when the session was first seen over). The pill turns red and the session appears on Needs you.
4. To go on, press **Raise by 10 points** (the ceiling goes up ten, to at most 100) or **Lift until the window resets** (no stop from this ceiling until the window ends, then it is back; at a ceiling of 100 there is nothing to raise, so use Lift or No ceiling), in the pill's card, in the Up next section or after a click on the Needs you row. Then send your message again.
5. When the 5-hour window resets, the account is back to empty and the stop lifts by itself.

## What each part does

**Account ceiling.** Percent of the 5-hour window at which everything on that account stops. With two Claude accounts, each has its own, and a session counts against the account it runs on.

**Session ceiling.** Points of the 5-hour window one session may use, measured as how far the account's percent has risen since the ceiling began. If two sessions run on one account, each one's rise includes the other's use, so a session ceiling stops early rather than late. The screen says so. A restart keeps the ceiling and where it began from; a new window measures from empty.

**The warning.** Shown when a ceiling is 80% reached. It is for you, not for Claude.

**The stop, in three layers.** (1) Up next: a `fuel` hold, the same shape as the hold for the 5-hour reset; this covers a queue you leave overnight. (2) The next message: blocked by CodeWorks' bridge in the session, so it never reaches Claude. (3) A running turn: after a tool finishes, Claude gets a note to finish the step, then the turn is ended after a step if it goes on. It applies to helper agents' steps too, since stopping only the main thread leaves them running (tried on Claude Code 2.1.316: a stop inside a helper ends that helper, and the main thread carries on).

**Readings it trusts.** (The record is shared with the [Fuel forecast](help:fuel-forecast).) Any session on this server can post a usage reading, so the stop keeps the highest percent seen in each account's current 5-hour window: a lower percent in the same window never lowers it, and a different reset time counts as a new window only once the old window has really passed and the new reset time is a little under 5 hours ahead at most. A new window that a session's reading opened is only a candidate until CodeWorks' own check of your usage (it runs one when readings go quiet) agrees; if that check disagrees, it replaces the candidate, and between two session readings that disagree the higher percent wins. So one odd low reading right after a reset can lift a stop only until the next real reading arrives. A session can still post a false high reading, which stops the account until the window resets or you lift the ceiling.

**Moving and clearing.** A session ceiling follows the session when it carries on under a new id (/clear), with what it used and its pause. Moving a session to the other Claude account never gives points back: what it used on the first account stays spent against the ceiling until that account's window ends. If the session's new id already had a ceiling, the two are merged so that the smaller allowance and the earlier start count: nothing is given back.

**Repeating jobs.** A [repeating job](help:repeats) checks the account's ceiling before it opens a session: while the account is over its ceiling, the run is skipped and its line says so. Only the account's ceiling applies, since the session doesn't exist yet.

**End of turn.** While a session is over its ceiling, the end of its turn cannot be turned into more work: the Done gate's send-back, an Ask AI question and the checklist's nudge are all passed over.

**Only you.** Setting, raising and lifting a ceiling need proof that they came from your own browser, the same check as the Done gate's approve (your signed-in login and its token, through Apache, not from a Claude session's programs). A Claude session cannot raise its own ceiling. The switch in Settings › Features is a different route and does not have that check yet.

## Tips and limits

- **Readings are minutes old.** The percent comes after each turn and from a poll about every 5 minutes for an idle account. One long turn can pass the ceiling before a new reading arrives: it may run over by what one turn uses.
- **No reading, no stop.** If CodeWorks has no reading of the 5-hour window (the limits are documented for Pro, Max and Ultra plans; they were not checked on Team, Enterprise or an API key), the card says "No reading of your 5-hour limit yet, so this ceiling can't act". It never shows a false 0%. If your plan has no 5-hour limit (the latest reading has only the weekly window), the card says "Your plan has no 5-hour limit, so there is nothing for this ceiling to act on", and nothing is ever stopped for it. If a later reading has a 5-hour window again, the ceiling starts acting again by itself. A reading with no 5-hour window never lowers a real 5-hour window still going: that window's highest percent is kept until its reset time passes. Once that reset time has passed, a kept window from before no longer counts, and the card says your plan has no 5-hour limit (never "0%" with a reset time already gone).
- **It fails open.** A net against slips, not a guarantee. If CodeWorks is down or slow, the session carries on. A turn made only of failing tool calls, or one very long command, runs on until the next message.
- **Background helpers.** A stop on the main thread may not stop helpers running in the background, such as a coordinator's coder. Each helper's own steps are stopped when the stop reaches them, but the screen does not claim "everything stopped".
- **Claude Code's own wait.** Claude Code can wait out its own usage limit and carry on by itself (a setting called autoContinueAtUsageLimit). How that behaves with a block here has not been checked.
- **Percent, not dollars.** Figures are shares of your limit. The money figure Claude Code shows does not apply to a subscription.
- **Job ceilings.** A ceiling on one Up next job is not built; use the session ceiling.

## Related

- [Up next window](help:upnext)
- [Everything waiting on you](help:waiting)
- [Top bar](help:top-bar)
- [Done gate](help:done-gate)
- [Features and switches](help:features)
