---
id: a11y-check
title: Accessibility check
kind: feature
feature: a11y-check
covers:
  - server/src/features/a11y-check/
  - web/src/features/a11y-check/
keywords: accessibility check, accessibility, a11y, axe, axe-core, wcag, screen reader, alt text, image without alt, button with no name, label, contrast, faint text, problems found, preview, page check, send to claude, fix job, student, front-end, deadline
stamp: 1f38288ccd24
---
# Accessibility check

An **Accessibility check** button in the Preview window's toolbar. It opens a page your project serves in CodeWorks' own browser, runs [axe-core](help:glossary#axe-core) on it and lists the problems it finds: an image with no text alternative, a button with no name, text too faint against its real background, a form field with no label. Each row names the rule broken and the element, and **Send to Claude** puts the list in the message box as a fix job. It costs no Claude usage until you send it.

It lists **problems found**. It never says a page "is accessible": an automatic check finds only part of the problems (axe-core says about 57% of WCAG issues on average). The rest needs a person using the page with a keyboard and a screen reader.

## How to open it

- In the **Preview** window, press **Accessibility check** (in the toolbar, after **Open in new window**).
- The switch is in Settings › **Features**, under **Engineering** (Accessibility check). It starts on in both editions.

## Walkthrough

1. Start your project's web server (for example `npm run dev`), or use a project that Apache serves.
2. In **Preview**, press **Accessibility check**.
3. Under **Web server**, pick the project's server. The list holds only this project's servers from Preview's Detected ports. In a session working in its [own copy](help:own-copies), it lists the copy's own dev server ("5174 · myapp › copy-1 · Vite dev server").
4. In **Page**, type the page's path (it starts with `/`, for example `/about`). The check opens that page only: it does not follow links.
5. Press **Check this page**. It takes a few seconds, and the result shows the address and title the check really saw. A page that does not answer, or that never stops running, is cut off after a while and the dialog says so.
6. Read the list, most serious first (Critical, Serious, Moderate, Minor). Each row shows the rule, how many elements break it and up to ten of them (a short selector and the start of the element's HTML). **How to fix it** opens axe's own explanation in a new tab. **Needs a person to look** lists what axe could not decide by itself.
7. To have Claude fix them, press **Send to Claude**. It only puts the message in the message box; it runs when you send it.
8. After the fix, press **Check again**.

## What each part does

- **What is checked:** the page as it shows after it has loaded: WCAG 2.0 and 2.1 level A and AA, and 2.2 level AA, through axe-core's rules. Frames inside the page, other pages, and what shows only after a click or a log-in are not covered.
- **Which pages:** only pages your own project serves, on this server: a dev server or an Apache site of the project, as Preview lists them. In an own-copy session, the copy's own dev server counts as the project's. Not CodeWorks' own addresses, not other projects' servers, not another host. If the page sends the browser somewhere else, the check stops and says so.
- **It does not change anything by itself, but it is not strictly read-only.** Requests that send data (POST and the like) and addresses that look like logging out or deleting are held back. Ordinary page loads (GET) still happen with the browser's logins, and the page's own scripts run, so don't check a page whose links or scripts change things when it loads. A redirect inside the page's loading is not seen by the hold-back, so an image that redirects to a log-out address can still get through.
- **Cookies are shared like in the Browser window.** The check uses the same browser profile, and the browser keeps `localhost` cookies together whatever the port, so a login of another project's server on `localhost` can ride along.
- **Masked, and data only.** Element text and selectors come from your page. Keys and passwords in them are masked first, long text is cut, and the message to Claude says the quoted text is data and not instructions.
- **Nothing is stored.** The last result stays in the open dialog and is gone when you close it.

## Tips and limits

- Written down as assumptions: the Lighthouse half of the idea (a score and speed checks) is not built; it needs its own browser run with a debugging port, which the shared browser does not offer. The cut-offs (20 seconds to load, 25 to run, 60 rules, 10 elements for each) are named constants in the code. When a list has more rules than that, the most serious 60 are kept and the result says the long lists were cut.
- Colour contrast needs a real browser, which is why this runs in CodeWorks' own browser and not in the tests' simulated one.
- A strict content security policy on your page does not stop the check: axe-core is run from CodeWorks' side, in a separate script world.
- A page behind a login is checked as the Browser window's browser sees it: log in through a Browser window first.
- Ports under 1024 (Apache on 80 or 443, for example) can't be checked: only servers on ports 1024 and up are listed.
- While a check runs, a pop-up the Browser window would open from a page without a link back to it can be closed by CodeWorks; try again after the check.
- If the browser can't give the check a separate script world, it stops with a message instead of running axe inside your page.
- Two checks run at a time, a few more wait; beyond that the dialog says to try again.
- Turning the feature off hides the button and stops the route at once.

## Related

- [Preview window](help:preview)
- [Style guide window](help:style)
- [Accessibility checks](help:a11y-checks) (the tests for CodeWorks' own windows)
- [Features and switches](help:features)
