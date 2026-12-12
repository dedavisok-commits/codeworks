---
id: secret-scan
title: Secret scan on the way out: stop a key before it is committed or pushed
kind: feature
feature: secret-scan
covers:
  - server/src/features/secret-scan/
  - web/src/features/secret-scan/
keywords: secret scan, secrets, api key, password, private key, .env, key file, git commit, git push, leak, leaked key, burned key, allow, false alarm, fingerprint, gitignore, hook, security, error inbox, Security filter
stamp: 43e3c3becf7b
---
# Secret scan on the way out: stop a key before it is committed or pushed

A student pastes a live API key into `config.php`, and Claude commits and pushes it to a public repository. Once pushed, the key has to be treated as burned. CodeWorks hides secrets in what it shows, but until now nothing checked what Claude writes into a commit. With the Secret scan on, each time Claude runs `git commit` or `git push` in a session, CodeWorks first reads what would go out and **refuses the command** if it holds what looks like a real key, password or key file.

It is a Safety feature: on from the start (**Settings › Features**, under Safety, **Secret scan on the way out**). Turning it on reaches sessions started after that; turning it off stops the check at once. **This is a safety net, not a guarantee**: see "What this does not catch".

## How it works

1. Claude runs a command with `git commit` or `git push`. A part of CodeWorks' bridge reads the command (the same Bash command reader the other guards use) and asks CodeWorks to check it.
2. CodeWorks reads, inside its sandbox (bubblewrap, no network, the project read-only), everything a commit could take: the staged changes, the changed files, and the files git does not track yet and does not ignore (the check runs before an earlier `git add .` in the same command, so the staged list alone would be empty). For a push it reads every commit that no remote has on any ref that is not a remote's: the current commit (a detached one too), branches, tags and the rest. Every change but a deletion is read (a link that became a file included), and a file git, or a `.gitattributes` line, calls binary is read as text too, as is an untracked file that looks binary. The repository's own settings can't change how the file names are written. Only the lines being **added** are looked at, and a line of any length is read in overlapping pieces, so a key far along it is still seen (every match in a piece is looked at). Nothing is staged, committed or fetched, and git's index is never touched. If the command stages files first (`git add`, `rm`, `mv`), or CodeWorks cannot tell, a file git does not track yet that is over 4 MB, or one past 2,000 files or 8 MB in all, **refuses** the command, naming it; if the command stages nothing, such files could not be part of the commit, so they are skipped. A regular file that cannot be read (for example a second hard link to it) refuses a command that stages first, naming it; for a command that stages nothing it is skipped like the others. A commit can therefore be stopped for a secret in a file you did not mean to commit; stage and commit fewer files, or move the value out.
3. If nothing looks like a secret, the command runs as it would have.
4. If something does, the command is refused and Claude is told which rule fired, the file, the line and a **fingerprint** for each finding. **The value is never shown**: not to Claude, not in the Error inbox, not in a log. Claude is told to move the value into a file the project ignores (such as an `.env` listed in `.gitignore`) or the server's settings, and to commit again.
5. Each finding also becomes a row in the [Error inbox](help:errors) under **Security** (the Security lane's filter), with the usual buttons: **Fix with Claude** to have it moved, **Ignore**. A later commit or push of the same kind that goes through clean, in the same repository, marks those rows fixed (a clean commit in an own copy or a nested repository leaves the main checkout's rows open).

## What it looks for

Key formats (AWS, Google, Anthropic, OpenAI-style, GitHub, Slack and live Stripe keys), a private key block, a user name and password inside a web address, a password or secret written into the code as a quoted value (placeholders such as "changeme", "your key here", `${...}` and environment reads are let through, as are plain words and repeated characters), and key files being added to git by name (`.env`, `*.pem`, `*.key`, `id_rsa` and the like, but not `.env.example`). Lock files and SVG images are skipped; other images and binary files are read as text, so a key hidden in one is still found (and a run of bytes that happens to look like a key can stop the commit); minified files and source maps are checked for the strong key formats only.

## Which repository it reads

It reads the repository the session's folder is in, **and** the one a leading `cd`, `pushd`, `git -C` or `env -C` names (the session's own folder is always read too, because a `cd` inside a subshell does not last). A git folder, work tree or common git folder the command names (`--git-dir`, `--work-tree`, `GIT_DIR`, `GIT_WORK_TREE`, `GIT_COMMON_DIR`) is handed to git in the sandbox, which says which repository that is; its work tree and git folders must all be inside the project, or the command is **refused**. Each folder must be inside the session's project, and a `GIT_INDEX_FILE` is the index the staged changes are read from. **A session working in an own copy** of its project (the git worktree CodeWorks makes outside the project) **is scanned in its copy**: the copy's folder is where git is read, with the project's own git folder (which holds the objects, the branches and the copy's record) made readable to the sandbox, read-only. The copy must be one CodeWorks recorded and still a checkout of its project, or the command is **refused** with the reason. Other linked worktrees inside the project (under `.worktrees`) are scanned in their own folder too; a linked worktree whose git folders are anywhere else, or a folder outside the project and its copy, cannot be read by the sandbox, so the command is **refused**. A session that is in no project and no own copy is not scanned. Findings from a copy are the project's: they show under its Security filter and its Allow list.

## The Secret scan button: false alarms

The **Secret scan** button is in the Error inbox's top row. It opens a list of what the scan stopped lately in this project, each with its fingerprint (a code that names that exact finding and tells nothing of the value), the key files git already tracks (the first 20 by name; when there are more, it says how many more, and `git ls-files` in the project lists them all), and what you have allowed.

- A test value or other false alarm can be allowed **only by you**: type the finding's fingerprint into its box (the **Allow this finding** button stays off until it matches exactly) and press it. The allowance is for that file and that value only; a different key in the same file still stops the commit.
- The allow list is kept in CodeWorks' own database, not in the project, so a Claude session can't edit a file to let itself through, and the Allow call works only from your own browser, signed in, through Apache from one of your devices (on a server, with your Cloudflare Access sign-in).
- **Stop allowing** puts a finding back under the scan.
- Two findings of the same kind on the same line of a file share one Error inbox row. Allowing one moves that row to **Ignored** only once every finding it holds is allowed, and a later clean commit or push marks it fixed only when none of them is still there.
- If the list can't be loaded, the dialog says so and gives the reason in place of the list.

## What this does not catch

- **It reads command text.** A script that runs `git commit`, a command put together from variables, a commit made by another program or by you in a terminal, or a different tool (`gh`, an IDE) all get past it. A git command that git does not ship (`git ci`, `git save`) is looked up as an alias in the repository's config; an alias for a commit, a push or a shell command, and a name that is no alias there (a typo, or a command git does not ship), is scanned as both a commit and a push. The reader looks through `if`, `for`, `{ }`, functions, `sudo`, `doas`, `env`, `flock`, `watch`, `script -c`, `find -exec`, `xargs` and shells; whatever it still cannot follow is **refused**, never waved through or guessed at: a variable for the program (`$g push`), a command that nests too deeply or is too long to read, git's own ways to run a command (`git submodule foreach`, `git rebase -x` or `--exec`, `git bisect run`), a program it doesn't open that is given `git … commit` or `git … push` to run (`python -c "…git push…"`, `ssh host 'git push'`, `echo "git push" | sh`), a variable or setting whose value holds `git … commit` or `git … push` (`x="git push"; $x`, `GIT_EDITOR`, `git -c core.editor=…`, `git config core.editor …`; so `msg="git push later"; git commit -m "$msg"` is refused too), a hooks folder or file-system monitor given to git (`-c core.hooksPath`, `core.fsmonitor`), or more than 8 commits and pushes in one command. A lone `cat` that gives `git commit -m` its message (`-m "$(cat <<'EOF' … EOF)"`) is read as the message. Read-only git commands (`git stash push`, `git log --grep commit`) and the words of a commit message are not counted. A git command it doesn't know (`git subtree push`) is looked up as an alias, as above. Write such commands as plain git commands instead.
- **A short list of patterns.** It finds key formats it knows and passwords written as `name = "value"`; a key in an odd format, or a secret split over two lines is not seen. A key in a format the list does not know is not seen, however it is hidden.
- **Only the commit or push in front of it.** A secret already in git's history, or already pushed, is not found by this. Treat any key that reached a remote as exposed and replace it.
- **Not a git repository inside the project:** nothing is read and the command goes as it would have. If the project is only a part of a bigger repository whose `.git` is above it, nothing is found to read.
- **No sandbox, no scan.** Git is read only inside the sandbox; where bubblewrap is missing, or git takes too long, or the changes are too large to scan (about 8 MB; a first push of a big history may be, so push one branch at a time), or a push's commit list fails (but not in a repository with no commit yet), the command is **refused** with the reason rather than let through. Commit fewer files at a time, or turn the feature off in Settings.
- **Not built yet:** a one-press "strip this and continue" (use **Fix with Claude** on the row), a scan of the clipboard and of uploads, an optional git pre-commit hook for commits made outside a session, and an outside scanner (such as gitleaks) in place of the built-in list.

## Tips and limits

- At most 50 findings are reported for one action, and a project holds at most 100 open Security rows (shared with the [Security lane](help:security-lane)).
- A finding is kept in the list for a project's last 30 stops (every finding of each, at most 300 in all); Allow works on those.
- The fingerprint is made with a secret key CodeWorks keeps for itself, so even a weak password can't be worked back from it.
- Assumption (written down because no one could be asked): the built-in pattern list is the scanner, so nothing extra is installed; an outside scanner can be added later behind the same check.

## Related

- [Security lane](help:security-lane)
- [Error inbox window](help:errors)
- [Settings](help:settings)
