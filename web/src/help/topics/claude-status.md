---
id: claude-status
title: Is it me or the service?
kind: feature
feature: claude-status
covers:
  - server/src/features/claude-status/
  - web/src/features/claude-status/
keywords: is it me or the service, service status, is it me or anthropic, anthropic status, status page, outage, api error, overloaded, claude is down, claude having a problem, retrying, 529, rate limit, usage limit, billing, account, status.claude.com, failed turn, stopped with an error, check status
stamp: e83b10ad0b03
---
# Is it me or the service?

A session stops with "API Error" and you can't tell whether something is wrong at Anthropic, with your account, or with your own work. After such a failure CodeWorks reads Anthropic's public status page and adds one plain line saying what it reports. It is a switch in [Settings](help:settings) › Features, in the **Sessions and cost** group, on to start with.

## How to open it

It comes to you; there is nothing to open:

- **In the Conversation window**, a grey (or amber) line under the window's header while that session ended in an error: "Claude stopped with an error" is shown further down by the window itself ([Conversation window](help:conversation)).
- **In the top bar**, a button next to the "may be stuck" alert while a session sits on an "API error, retrying" line ([When a session may be stuck](help:stuck)).

## Walkthrough

1. A session ends with an API error, or its screen shows "API Error … Retrying in … (attempt …)" for a minute.
2. CodeWorks looks at what kind of error it was. Claude Code names its errors, and the name decides:
   - **overloaded, server_error, unknown** (or an error with no name, or a retry line): it could be Anthropic's service, so CodeWorks reads the status page.
   - **rate_limit, billing_error, authentication_failed, oauth_org_not_allowed, account_on_hold**: an account matter (a usage limit, billing or signing in). The line says "Claude Code named this an account error (rate limit); that usually isn't an outage." and the status page is not asked at all.
   - **invalid_request, model_not_found, max_output_tokens, cloud_credential_error**: neither an outage nor a limit, so there is no line.
3. The line, when the page was read, is one of:
   - "Anthropic reports a problem right now: *the incident's own title*, since 2:02 PM." (with the date when it began on another day) and, only when the incident began before this failure, "A failed turn like this one matches that report."
   - "Anthropic's status page reports no problem with Claude Code or the Claude API right now (a status page can lag a few minutes behind)."
   - "Anthropic's status page could not be reached, so nothing can be said about an outage."
4. In the top bar the button says "Anthropic reports a problem" (amber). **Dismiss** in its list hides it until that retry line goes away or its wording changes; the check every minute does not bring it back by itself.

## What each part does

- **What is read:** `https://status.claude.com/api/v2/summary.json`, Anthropic's public status feed (Atlassian Statuspage). Only the Claude Code and Claude API components and their open incidents are looked at: an incident that lists only claude.ai, or one already resolved, is not a problem for this.
- **What it says and doesn't:** it says what Anthropic *reports* and *since when*, with the incident's own title; it never says an incident *caused* your failure (a minor incident about another product can list Claude Code among its components), and it never says your own server is fine, because CodeWorks can't know that.
- **Which failures:** an error that ended the session in the last 30 minutes (an older one says nothing about now), or the retry sign. In the top bar, the same sessions the "may be stuck" alert shows (not hidden ones, test sessions or ones on a box that is down), and the page is asked about that one session. A session that failed later for another reason (a crash, a failed restart) is not judged by an older error.
- **When it looks:** only after a failure is on screen, at most once a minute (the answer is kept for a minute), and the browser asks again every minute only while a failure is on screen: in the Conversation window, for as long as the session shows as failed (even when its error draws no line, or is too old to say anything); in the top bar, while the retry sign shows. A check that fails (CodeWorks restarting, a network blip) keeps the last answer. A quiet day sends nothing.

## Tips and limits

- **What is sent.** One plain request to the address above: no project data, no session id, no key, no cookies, nothing of ours that names this server (the request carries an Accept header and the web library's own default headers, such as its name). The site can still see this server's address, as with any web request. Turn the switch off to never send it.
- **If the address changes.** If Anthropic moves its feed the line says the page could not be reached (the page's shape is also checked: an unexpected shape, or a page that no longer lists both Claude Code and the Claude API, reads as "could not be reached", never as "no problem"). The address is in `server/src/features/claude-status/status.ts`.
- **A short outage** can be over before the page shows it, and a page can lag behind a real one by a few minutes: "no problem reported" is not "no problem".
- It only tells. Nothing is paused, restarted or refused because of it.

## Related

- [When a session may be stuck](help:stuck): the "API error, retrying" sign.
- [Conversation window](help:conversation): the "Claude stopped with an error" row.
- [Settings](help:settings): the switch.
