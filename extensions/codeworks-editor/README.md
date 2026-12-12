# CodeWorks editor add-on

An extension for the code-server editor in CodeWorks' Code window. It lets the project's Claude session in CodeWorks
see what you are looking at, so you can say "this error" or "where it stopped" and Claude knows what you mean.

## What it sends

When something changes (and once a minute while the window is open), it sends CodeWorks on this server a small report:

- the workspace folders, and whether the editor window has focus;
- the open file's path, language, line count, whether it has unsaved changes, and which lines are on screen;
- the selected text (at most 4000 characters; from an unsaved document or a key file, only where the selection is);
- the errors and warnings of files in the workspace (at most 100, errors first);
- the breakpoints (at most 100);
- the debug session's name and, when it is stopped, why, the call stack (at most 20 frames) and the top frame's local
  variables (at most 30, one level, values at most 200 characters).

The text of files that hold keys or passwords (`.env` files in any case, `*.pem`, `*.key`, `*.ppk`, key stores,
`id_rsa`, `id_dsa` and the like, `.npmrc`, `.pgpass`, `.my.cnf`, `.netrc`, `credentials*`, and anything in `~/.ssh`,
`~/.gnupg`, `~/.aws`, `~/.kube`, `~/.docker/config.json` or CodeWorks' own data folder) is never sent. CodeWorks checks again and hides anything that looks
like a key. Reports are kept in CodeWorks' memory only, and Claude reads them only when it asks.

"Ask Claude about this" (right-click a selection, or the command list) sends the selected code and your question to a
running Claude session of the same project in CodeWorks (at most 3000 characters of the selection); its answer shows in
that session's Ask AI window. A report goes first, so CodeWorks knows the window and its project; with sharing off
that report holds only the window's folders.

## What it never does

- It only talks outward, to CodeWorks on this same server (`http://127.0.0.1:<port>` only: not `localhost`, which can
  mean `[::1]`, where another user of the server could listen). It never listens on a port.
- It never runs anything. From the debugger it only reads the call stack, the scopes and the variables, the same things
  the Call Stack and Variables views read. It never evaluates expressions, changes variables, steps, continues, pauses,
  restarts, or sets or removes breakpoints, and it never starts or stops a debug session.
- It acts on nothing CodeWorks replies except a message to show you.

## Turning sharing off

Click "CodeWorks" in the status bar (bottom left) and confirm, or set `codeworks.share` to `false` in the settings.
CodeWorks forgets the window at once, and nothing more is sent until you turn it on again.

## Settings

- `codeworks.share` (default `true`): let Claude see this editor.
- `codeworks.url` (default empty): where CodeWorks runs. Empty means `$CODEWORKS_URL`, or `http://127.0.0.1:7600`.

Both are machine settings: only your own (user) settings count. A folder's `.vscode/settings.json` (a cloned repo's,
say) can't change them, and in a folder you haven't trusted they are restricted too.

The key that lets the editor in is read only from the file `$CODEWORKS_DATA_DIR/editor-token`, else
`~/.codeworks/editor-token`, each time it is needed. Never from an environment variable (every terminal, task and
program the editor starts would inherit it), never stored in the settings or shown.

## Installing it (Code window, step 1)

The CodeWorks package carries the built extension at

    codeworks/extensions/codeworks-editor/build/codeworks-editor-<version>.vsix

(in a CodeWorks checkout, `scripts/build-editor-extension.sh` builds it at
`extensions/codeworks-editor/build/codeworks-editor-<version>.vsix` and prints the path). Install it into the
code-server the Code window runs, with that code-server's own folders:

    code-server --user-data-dir <user data> --extensions-dir <extensions> --install-extension <path to the .vsix>

Start code-server the way the real test (`test/real/run.sh`) found it must be started:

- **A clean environment**: `env -i` plus only what it needs (`HOME`, `PATH`, and the two below). Everything in
  code-server's environment reaches every terminal, task and program it starts, so a session's own variables or keys
  must not be in it.
- **`CODEWORKS_DATA_DIR`** set to CodeWorks' data folder (where `editor-token` is), unless that is `~/.codeworks`; and
  **`CODEWORKS_URL`** (`http://127.0.0.1:<port>`) unless CodeWorks runs on port 7600.
- **One window per folder**: open the project folder once (`code-server ... <folder>`, or `?folder=<folder>`). Every
  browser connection starts its own editor host, and code-server keeps the old ones running after the tab closes.
- **A short `--reconnection-grace-time`** (such as `60` seconds, not the 3-hour default), so the editor host of a closed
  browser tab goes away soon instead of lingering and reporting.
- **For Anthropic's Claude Code extension** (optional, installed by the user): code-server's `CLAUDE_CONFIG_DIR` must
  be the same as the session's Claude account folder, and exactly one editor window (one lock file) may be open for
  the folder, or the session's `/ide` connects to none.

## License

MIT. See LICENSE.
