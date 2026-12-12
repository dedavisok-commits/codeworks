---
id: dep-updates
title: Dependency updates
kind: feature
feature: dep-updates
covers:
  - server/src/features/dep-updates/
  - web/src/features/dep-updates/
keywords: dependency updates, outdated packages, npm outdated, composer outdated, update one package, one dependency at a time, plan this update, planning session, type go, package.json, composer.json, lock file, major minor patch, release notes, weekly check
stamp: ecd07ee38f6d
---
# Dependency updates

A list of the packages your project depends on that have a newer release, one row each, and a careful way to update them: one package at a time, a plan first, and the update itself only when you type go. The usual answer to a pile of old packages is "update everything", which ends in one broken test with fourteen possible causes. Here each step stays small enough to read.

**CodeWorks never installs or fetches a package.** It reads your project's package lists and asks the public registries (npm, Packagist) for each package's newest release by name. The update is done by a Claude session you choose, as a job in that session.

## How to open it

- The switch is in Settings › **Features**, under **Engineering** (Dependency updates). It is on to start with; nothing is looked up until you press **Check now**.
- The list is the **Dependency updates** section of the [Up next window](help:upnext). It belongs to the project: every session of the project shows the same rows. The jobs go to the session whose Up next window you are in.

## Walkthrough

1. In the Up next window, find **Dependency updates** and press **Check now**. Each check asks the registries afresh (an answer the [New-package check](help:package-check) kept for a day is not reused), so "Checked" means the newest versions as of that time. The project is then checked again once a week while CodeWorks runs.
2. Each row shows the package, the version in your project now, the newest version and whether the step is a **patch**, a **minor** or a **major** step. A row for an npm package notes a known security advisory for the newest version, where one is listed (checked at OSV.dev). A Composer row never shows one: Packagist lists advisories without saying which versions they cover, so they are not matched to the newest release.
3. Press **Plan this update**. A plan-only job is lined up in this session: Claude reads the release notes, says what could break in your project, lists the exact commands and stops. Or press **Start a planning session**: a new session in plan mode, where Claude Code cannot edit files at all (a job typed into a running session is a request to Claude; plan mode is the lock).
4. Read the plan in the session. Then, in the row, type the word go in the box and press **Line up the update**. That lines up one job in the same session: update only this package (install scripts off where the project allows), run the tests, show what changed and stop.
5. When you have looked at the result, press **Finished** on the row. Only then can another package be updated. A new check removes the row once the package is up to date.

## What each part does

**Now and newest.** "Now" is the version your lock file pins (package-lock.json, composer.lock). With no lock file it is the lowest version the range allows, and the row says so. "Newest" is the registry's latest plain release; pre-releases and branches are never offered.

**Could not check.** A package the registry could not answer for (it was down, it does not exist) or that must not be asked about is listed under "could not be checked" with the reason, and its name is not sent. That covers: an npm package whose package-lock.json entry is a link or was not fetched from registry.npmjs.org; a scope or default registry that your .npmrc or .yarnrc.yml sends elsewhere; a Composer package whose composer.lock entry does not come from packagist.org; and, with no composer.lock, every Composer package when composer.json lists package sources of its own. These are the packages that may be private, whose names should not leave your server. Nothing in this list is ever shown as up to date: when nothing is behind but some packages could not be checked, the section says "Nothing that could be checked is behind". A popular npm package whose full registry record is too large to read (over 2 MB) is checked against npm's small record of its newest version instead. Packages from git, a web address, a file or a workspace are left out and counted in a note. At most 60 packages are looked at in one check.

**The typed go.** The update is lined up only when you type the word go yourself, in the row's box, from your own browser; a button alone is not enough. The request carries exactly the row you saw (its package and both versions): if a new check changed the row meanwhile, even while the update was being lined up, it is refused, nothing is lined up and you look again. The same holds for **Start a planning session**: if a check changes the row while the session starts, the session still opens (with the plan for the versions you saw) but the row is not marked planned, and the message names the session. A Claude session cannot call any of this.

**One at a time.** While one package is being updated, the others' boxes are off. The mark clears when you press Finished, or after 6 hours.

**Safety checks before the update.** The update is refused if the package files (package.json, composer.json and their lock files) have changes that are not committed, so git can undo it. Where the project has restore points turned on, one is taken first. A project with neither git nor restore points is refused, since there would be no way back.

**Where it is kept.** The rows are kept in CodeWorks' own database, never in the project, so a session cannot hand itself a row.

## Tips and limits

- **Network.** A check sends package names (and, to the advisory service, the newest version's number) to the public registries. No file, path or project name leaves the server. It works over the public internet only; a project that needs a login to its registry shows "could not check".
- **Usage.** Checking costs no Claude usage. Each plan and each update is a Claude turn on your plan's usage; rows never line up jobs by themselves.
- **A new release can be hostile.** Read the plan before you type go; the update job asks for install scripts off where the project allows. Consider waiting a few days after a release.
- **Not covered.** Python and other package systems, packages in sub-folders, and the packages your packages depend on (only what your two package files name).
- **The weekly check** looks only at projects where you pressed Check now. It runs on CodeWorks' own timer, with no cron entry. Switching the feature off stops it: a project being checked at that moment finishes (within 90 seconds), and no other project is looked at.
- **When the list can't be refreshed** (the server is down, or the folder was moved or locked), the section says so. A folder the server no longer allows drops its rows; for other failures the rows stay, marked as possibly out of date.

## Related

- [Up next window](help:upnext)
- [New-package check](help:package-check)
- [Changes window (restore points)](help:changes)
- [Features and switches](help:features)
