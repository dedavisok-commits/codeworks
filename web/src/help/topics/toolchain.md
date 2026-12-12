---
id: toolchain
title: Toolchain file (mise)
kind: feature
feature: toolchain
covers:
  - server/src/features/toolchain/
  - web/src/features/toolchain/
keywords: toolchain, toolchain file, mise, mise.toml, language versions, node, python, version, lock file, mise.lock, mise install, identical environments, students, check, tool-versions
stamp: c258df8ef82d
---
# Toolchain file (mise)

A toolchain file is a small file in a project, `mise.toml`, that says which language versions the project uses (for example Node 24 and Python 3.13). [mise](help:glossary#mise) is a free tool that reads it and installs those versions for whoever works in the folder, so a whole class, or you on a new server, gets the same ones without containers. This feature has two parts: a **Toolchain** choice in [New project](help:new-project), and a **check** in Settings › Features that compares a project's file with what the server has. Settings › Features has a switch for it (Engineering group). Turning it off hides both at once; files already in projects stay.

## How to open it

- **Write one:** Home › **New project** › **Toolchain** (under the folder fields).
- **Check one:** Settings › **Features** › **Toolchain file (mise)** › **Check a project's toolchain file**.

## Walkthrough

1. Click **New project**. **Toolchain** starts on **None**, which writes nothing. Pick **Node 24**, **Python 3.13** or **Node 24 and Python 3.13**.
2. Type a folder name and click **Create and start** as usual. The project gets a `mise.toml` in its first commit, with the versions you picked and a lock file setting, and a line under Project notes in its CLAUDE.md that says where the versions are, so Claude knows.
3. On a server that has mise, run `mise trust` once in the project, then `mise install`. mise stops on a file it has not been told to trust, because a trusted file can run code (tasks, hooks, templates). The file CodeWorks writes holds only versions and a lock setting, so trusting it is safe; for anyone else's file (a course folder, a recipe, a project you cloned), read it first. mise installs the versions into your own folder (not the system Node CodeWorks runs on) and writes `mise.lock`, which records the exact versions "24" meant. Commit `mise.lock`: with it, every server gets identical versions.
4. To see whether a server has what a project's file names, open Settings › Features, find **Toolchain file (mise)**, pick the project under **Check a project's toolchain file** and click **Check**.
5. The result lists the differences in plain words, for example "Wants Node 24; mise has installed 22.11.0 but not that. Run mise install in the project." or "mise is not installed on this server." **Copy a fix request for Claude** puts the list in a message you can paste to a session. The request quotes each difference, marked as data from the project's files, so nothing a file says is taken by Claude as an instruction.

## What each part does

- **The three choices** write fixed text: plain tool versions and `lockfile = true`, nothing else. A choice can never write code, tasks or settings that run commands.
- **The check** reads, as text, every toolchain file mise looks for in a project, the more specific one winning: `.tool-versions`, `mise.toml`, `.mise.toml`, `mise/config.toml`, `.mise/config.toml`, `.config/mise.toml`, `.config/mise/mise.toml`, `.config/mise/config.toml`, and the `.local` companion of each (`mise.local.toml`, `.config/mise/config.local.toml` ...). It compares them with the versions mise has installed in its own folder. It says when the file is missing, can't be read (a file that isn't valid TOML is not read at all, and the check names the line that stopped it), when a tool's version is a moving one (`latest`, `lts`, a path) it can't judge, and when `lockfile = true` is set but `mise.lock` is not there yet. A green check means the versions are there, not that the project works. Files mise reads from parent folders or your own settings are not checked: they belong to the server, not the project.
- **Plain or not.** CodeWorks calls a project's toolchain *plain* only when it holds nothing but versions: `[tools]` with mise's built-in tools (Node, Python, Go, Ruby, Java, Rust, Bun, Deno, Erlang, Elixir) each set to a fixed version number (`24`, `3.13`, `24.22.2`, written as `"24"` or `{ version = "24" }`), and `[settings]` with only `lockfile = true`. Anything else is not plain: another tool (an `npm:`, `cargo:`, `github:` or other add-on tool, or PHP, which mise installs through a downloaded plugin), a version that names a download, a branch or a path, a tool option, any other table (`[env]`, `[tasks]`, `[hooks]` ...), a setting, a file that isn't valid TOML, another mise file CodeWorks doesn't read (`conf.d` folders, `mise.<env>.toml`, `.miserc.toml` ...), or a `mise.lock` that downloads from anywhere but the language's own site (each address must be exactly an https address on that site: no other port, no user name, no encoded characters). The check lists what made it not plain. A project is also not plain when its own Claude Code settings (`.claude/settings.json` or `settings.local.json`) set any `MISE_` variable for the commands a session runs, or can't be read, or when its `.config` folder is a link or can't be listed.
- **mise itself.** The check asks mise only for its own version, in a sandbox with no network and none of the server's other files. It never gives mise a project's file: a `mise.toml` can carry code (tasks, templates, hooks), mise refuses a file it was not told to trust, and CodeWorks never marks one trusted. Install and `mise install` are yours to run, in the project, when you have read the file.
- **Sessions.** In a project whose toolchain is plain, on a server with mise, a new session is told that the versions are pinned and to run mise only from the project's top folder, never from a subfolder (a subfolder could hold a toolchain file the check never read): `mise -C <the project's folder> exec -- <command>` and `mise -C <the project's folder> install`. It is shown mise's installed-tools folder (read only). It is also told that if mise says the file isn't trusted it must not run `mise trust` itself but tell you, because trusting lets the file run code. If the file is not plain (see **Plain or not**), the session is told not to run mise in the project at all, and the check says to read the file first. Nothing is installed or run by CodeWorks for it.

## Tips and limits

- **Other tools' version files** (`.nvmrc`, `.node-version`, `.python-version`, `.ruby-version` and the like) are read by mise only when it is told to (a setting a project can't set). The check doesn't read them, and says so when one is there.
- **Not every install is a download of a ready-made build.** For Node, Go, Bun, Deno and most Python versions mise downloads the language's own release, and `mise.lock` records exactly what. Some built-in tools run their own installer instead (Ruby builds from source with ruby-build, Erlang with kerl, Rust with rustup, and Python falls back to building from source when there is no ready-made build); what those fetch and run is not pinned by the lock.

- Presets cover Node and Python. PHP comes from the server's own packages (the LAMP option), not from mise.
- A `mise.toml` that arrives with someone else's project (a course folder, a recipe) runs code when you run `mise install` in it, so read it first, like any file from a course repository.
- A tool name like `npm:prettier` is looked up under mise's folder `npm-prettier`, where mise keeps it; such a tool makes the file not plain, because installing it runs that package's code.
- Fetching language builds from the internet on a fresh server can be slow, and many students starting together may hit download limits.
- Dev containers are not part of this.

## Related

- [New project](help:new-project)
- [Features and switches](help:features)
- [Project recipes](help:recipes)
