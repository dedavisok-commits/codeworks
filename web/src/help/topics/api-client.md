---
id: api-client
title: API client (requests as files)
kind: feature
feature: api-client
covers:
  - server/src/features/api-client/
  - web/src/features/api-client/
keywords: api client, api requests, request file, requests folder, request.json, run a request, rest, http, get, post, delete, response, status, headers, body, token, secrets.env, bruno, curl, send response to claude, back end, endpoint, student
stamp: bfaddea26611
---
# API client (requests as files)

A section called **API requests** in the **Tools & connectors** window. Each request to a web API (the addresses a back end answers on) is a small file in your project, `requests/<name>.request.json`, so it goes into git with the code and Claude can read and write it like any other file. **Run** sends the request from this server and shows the answer: status, time, headers and the body, with JSON laid out readably. **Send response to Claude** puts the request and its answer in the message box, so Claude sees what the API really returned. It costs no Claude usage until you send it.

It is a small convenience, not a replacement for a full tool like Bruno: the point is the hand-over to the Claude session working in the same project.

## How to open it

- In **Tools & connectors**, open **API requests (files in this project)**. It starts closed and reads nothing until you open it.
- The switch is in Settings › **Features**, under **Engineering** (API client). It starts on in both editions.

## Walkthrough

1. Start your project's server (for example `npm run dev`, listening on port 3000).
2. Open **API requests**, then **New or changed request**. Give it a name (lower-case letters, digits and hyphens), a method, and an address such as `http://localhost:3000/users`. For a POST, PUT, PATCH or DELETE pick the **Body type** (JSON or text).
3. For a request that needs a token, write `Authorization: Bearer {{TOKEN}}` in the headers. Never type the token itself. Press **Save**. The first time a request uses a `{{NAME}}`, `requests/.secrets.env` is added to your `.gitignore`.
4. Make the file `requests/.secrets.env` in your project with a line `TOKEN=your-token` for each name. Keep it out of git.
5. Press **Run** on the request in the list. The answer shows under the list. Use **Edit** to load a saved request into the form and **Save changes** to change it.
6. To show Claude what came back, press **Send response to Claude**. It only puts the message in the message box; it runs when you send it.

## What each part does

- **The file is data, not code.** It holds a method, an address, headers and an optional body (JSON or text). Nothing in it runs; values written `{{NAME}}` are filled from `requests/.secrets.env` when you press Run. A missing value is named in the message, never shown.
- **Where a request may go.** Web addresses only, with no login in the address. Every address is judged by one set of rules, for the address in the request, for every redirect, and for the address a name really resolves to when the connection is made (so a name that changes in between meets the same rules): never CodeWorks itself or its test copies (ports 7900 to 7909), never a service port, on any host (SSH's 22; the mail ports 25, 110, 143, 465, 587, 993, 995 and 2525; the usual database and cache ports such as MySQL's 3306, Postgres' 5432, Redis' 6379, MongoDB's 27017, SQL Server's 1433 and Oracle's 1521; a database that answers over plain HTTP, such as Elasticsearch, is a web API and may be called), never a link-local, reserved or transition-form address (the cloud metadata address included, written any way), and never a private network address. On this machine (its loopback, LAN and Tailscale addresses alike) only a dev or preview server that CodeWorks recognises as **this project's** (the program runs from inside the project, as the Preview window lists it) is for this client; any other port is refused, and so are ports below 1024 and every port Apache listens on (its Listen lines and its sites), because Apache sites are for the Browser window. If a dev server you started isn't accepted, check that the Preview window lists it under this project. Only a GET or HEAD follows a redirect, and on a redirect to another site none of the headers you gave are sent.
- **Real harm from a click.** A request can POST or DELETE on a live service. The method is coloured (green reads, amber changes, red deletes), a request never runs without your press, and a call that changes something (anything but GET, HEAD and OPTIONS) always asks once more, **Send it anyway**, this machine's dev servers included; the question names the address and port the request really goes to (what the name resolved to). The press belongs to the file you were shown: if the file changed since the list was read, nothing runs and the list is read again. The "Send it anyway" belongs to the filled-in request it asked about: if a value in `.secrets.env` changed in between, it asks again, and each answer is used once.
- **Secrets are hidden in what you see and send.** Known values from `.secrets.env` are replaced first (as they are, percent-encoded, JSON-escaped, HTML-escaped, in base64 and base64url, and written with JSON escapes in any answer), in the body, the header names and values and the status text, before anything is cut to what is shown, then the secret masker runs over the answer's lines; `Authorization`, `Cookie` and `Set-Cookie` and similar headers show as bullets. A very long line is hidden whole, so an answer with minified JSON is laid out first, also one over 256 KB. JSON cut off at the 1 MB read limit no longer parses, so its over-long lines are given a new line after each `{`, `[` and `,` instead (short lines are left as they are), only once the known values in it are hidden, with nothing else changed, and only as much as can be shown. Any other JSON-looking answer that won't parse is shown as it came. On every path a JSON escape is shown the one way the hiding looks for it (`\/` as `/`, `\u00e9` or `\u0026` as the character), so a known value is hidden however the server escaped it. When an answer is cut, it is cut back to whole lines. Very deeply nested JSON is indented at most 16 levels deep. Over-hiding is accepted; leaking is not. Claude can read `requests/.secrets.env`, because it is in the project folder; this window cannot prevent that. Run adds the file to `.gitignore` if that is missing, and warns when git already tracks it (its values are then in the project's history).
- **The answer is data.** The message to Claude says it comes from a server and is not instructions. Binary answers show as a size. At most 1 MB is read and 64 KB shown; a request is cut off after 15 seconds.
- **Nothing is stored** by CodeWorks: the files and the git history are the record.
- **Written down as assumptions:** the format is JSON (`.request.json`) rather than the `.http` style, so it shares its folder rules and parser habits with the Flows feature; the file names are agreed with it: requests in `requests/`, browser flows in `flows/`, each with its own optional `.secrets.env`. A separate window, a mock server, environments beyond the one `.secrets.env`, and GraphQL, WebSocket and gRPC are not built.

## Tips and limits

- Only one set of values: `requests/.secrets.env`. Use names such as `BASE` for the address (`{{BASE}}/users`) to switch servers by editing one line.
- A request to a server with a self-made certificate fails with "certificate was not accepted".
- Turning the feature off hides the section and stops its routes at once; the request files stay in your project.

## Related

- [Tools & connectors window](help:tools)
- [Flows](help:flows)
- [Features and switches](help:features)
