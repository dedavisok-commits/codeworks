---
id: connector-recipes
title: Connector recipes: ready-made connectors with the safe settings chosen
kind: feature
feature: connector-recipes
covers:
  - server/src/features/connector-recipes/
  - web/src/features/connector-recipes/
keywords: connector recipes, recipe, mcp, connector, github read only, sentry, context7, pinned, version, add connector, safe settings, read-only, control page
stamp: 67d9e6dd34bf
---
# Connector recipes: ready-made connectors with the safe settings chosen

A [connector](help:glossary#connector) gives Claude extra tools. The Add connector form on the [Control page](help:control) takes any command, and a tutorial's command often gives more than you meant to give (write access to every repository a token reaches, or "whatever was published this morning"). **Connector recipes** add a short list at the top of that form, **Start from a recipe**. Each recipe fills the form with an exact, checked command or address, with the safe switches chosen.

It is an Add-ons feature, on from the start (**Settings › Features**, under Add-ons, **Connector recipes**). Turning it off removes the list at once; the form works as before and connectors already added stay.

## How to open it

Open the **Control page**, find the **Connectors** card and press **Add connector**. With the feature on, the form starts with **Start from a recipe**.

## Walkthrough

1. In the form, at the top, open **Start from a recipe** and pick one: **Context7**, **GitHub, read only** or **Sentry, scoped to one project**.
2. Read what it shows: the safe settings, what it can still do, what it does not stop, what leaves this computer, how it is pinned, what it needs first, its cost line, and when it was last checked.
3. For Sentry, type your organization and project slug into the two boxes. Press **Use this recipe**.
4. The form below fills in. Check it. If the recipe has a key (GitHub's token), type it into the form's secret row: it shows as dots and is never shown again.
5. Press **Preview**. The preview shows the exact command, with secrets hidden, and where it will be written. Nothing is added until you press **Apply**, exactly as for any connector.
6. To undo it, use the bin on that connector in the card (the preview shows the exact remove command first).

A recipe never adds anything by itself, and a Claude session cannot use the list: only you, from your own browser.

## What each part does

The recipes:

- **Context7:** looks up current library documentation. Runs a local program at one exact version. No key.
- **GitHub, read only:** runs GitHub's own server from a container image named by its content hash, with its read-only switch, only the repository, issue and pull request tools, and its lockdown mode (a best-effort filter on text from strangers, not a security boundary). Docker must be installed (check with `docker --version`). Read-only is the server's own switch: your token still has the rights you gave it, so make it a fine-grained, read-only token.
- **Sentry:** a remote server whose address names one organization and one project. Its tools can change things in Sentry: the address limits which organization and project, it does not make the connector read-only. It runs on Sentry's side, so nothing is pinned there. You sign in to Sentry from a Claude session the first time; CodeWorks never stores that login.

### Pinned, and what that means

- **Version:** the top package is an exact version instead of "latest"; the packages it depends on are picked when it first downloads and can be newer. So it limits change under you but does not freeze everything, and the download still happens the first time it starts.
- **Image hash:** a container image named by its content hash, so a re-published tag cannot swap it.
- **Remote:** a web address. The code runs on the vendor's side and can change without you knowing. The recipe says so.

### Where keys go

A recipe holds no key. A key you type goes where any connector's key already goes: Claude's own owner-only file for "all projects" or "one project, only for you". A recipe that needs a key cannot be previewed while "one project, shared in its .mcp.json" is picked (the form says why), because that file is shared with everyone who uses the repo. Your scope and project are kept when you pick a recipe. A key made by a [console job](help:devconsole) is listed in the [Key ring](help:key-ring), if that is on.

## Tips and limits

- The list is fixed and short (three). Playwright was left out: its run-any-JavaScript tool is on by default and CodeWorks cannot yet offer the refusal rule as a previewed step. It suggests; the free form stays and takes any command.
- **The cost line** says "not measured yet" until a person measures it with `/context` in a test session and writes the number, the date and the Claude Code version into the recipe. CodeWorks never works the number out.
- **Checked** is the date and sources a recipe was last read against. Servers change their switches; a stale recipe should be re-checked.
- If Claude Code refuses the add, its own message is shown in the preview box.


## Assumptions (written down because nobody could be asked)

- Three recipes. The list lives in CodeWorks' code, not a download.
- Remote connectors are included, marked "not pinned", and the person decides.

## Related

- [The Control page](help:control)
- [Tools & connectors](help:tools)
- [Key ring](help:key-ring)
