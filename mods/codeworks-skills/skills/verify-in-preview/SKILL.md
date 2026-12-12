---
name: verify-in-preview
description: Start this project's dev server, check that the page answers, and tell the person which port to open in the Preview window. Type /cw:verify-in-preview.
disable-model-invocation: true
argument-hint: (nothing needed)
---

# Verify in the Preview window

1. Find how the project starts its dev server (a `dev` or `start` script in `package.json`, a Makefile target, a README line). If you cannot tell, ask in one line and stop.
2. Pick a port that nothing is using (check with `ss -ltnp`). Start the server in the background on that port, bound to 127.0.0.1 only (for example `--host 127.0.0.1`, `php -S 127.0.0.1:<port>`, `python3 -m http.server --bind 127.0.0.1 <port>`). This computer is on a local network, and a server left listening on every address would be open to it. If the server cannot be told which address to use, say so and stop. Write its output to a file inside the project's own scratch folder or the system temp folder. Reuse a server that is already running only if `ss -ltnp` shows its process was started from this project's folder; never send a request to any other port, because an unknown port may belong to something that a stray request breaks (a one-time sign-in, for example).
3. Wait a few seconds, then ask it for its main page with `curl -sS -o /dev/null -w "%{http_code}\n" http://127.0.0.1:<port>/`. Report the status code. If it fails, read the server's output file and report the last lines word for word.
4. Tell the person the port, and that they can open it in the CodeWorks Preview window. You cannot open that window yourself.
5. Say what you checked (the page answered with that status) and what you did not (how it looks, whether it works when clicked).

The server keeps running after this session ends. Leave it running unless the person asks you to stop it, and give them the exact command that stops it (for example `kill <pid>`, with the real process number from `ss -ltnp`).
