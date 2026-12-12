/**
 * The guided first project's starter: a small page with one bug, for a first session to fix and watch work in Preview.
 * These files are shipped code, so they are on the clean source's list without anything extra (the idea said not to put them in
 * deploy/dos). Served with `python3 -m http.server`, which the Preview window recognises and which every server has, so no
 * optional install is needed. Plain text only; nothing under .claude, .codeworks, .mcp.json or CLAUDE.local.md.
 */

export const STARTER_FILES: Readonly<Record<string, string>> = {
  'index.html': `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>My first page</title>
  <link rel="stylesheet" href="style.css">
</head>
<body>
  <main>
    <h1>My first page</h1>
    <p>Click the button to see a greeting.</p>
    <button id="greet-button">Say hello</button>
    <p id="greeting" aria-live="polite"></p>
  </main>
  <script src="script.js"></script>
</body>
</html>
`,
  'style.css': `body { font-family: system-ui, sans-serif; background: #f4f6fb; color: #1f2937; margin: 0; }
main { max-width: 36rem; margin: 3rem auto; padding: 0 1rem; }
h1 { color: #1d4ed8; }
button { font-size: 1.1rem; padding: 0.5rem 1.2rem; border: 0; border-radius: 0.4rem; background: #1d4ed8; color: #fff; cursor: pointer; }
button:hover { background: #1e40af; }
#greeting { margin-top: 1.5rem; font-size: 1.4rem; }
`,
  // The bug: the page's button is "greet-button", the script looks for "greetButton", so clicking does nothing.
  'script.js': `// Shows a greeting when the button is clicked.
const button = document.getElementById('greetButton');
const greeting = document.getElementById('greeting');

button.addEventListener('click', () => {
  greeting.textContent = 'Hello, world!';
});
`,
};

/** The line under Project notes in the starter's CLAUDE.md. */
export const STARTER_NOTE = "This is someone's first project, started from CodeWorks' guided first project: a small web page (index.html, style.css, script.js) with one bug. Explain things in plain words, one step at a time, and say what each command does before you run it.";

/** The session's first message. It asks for one multiple-choice question, so the person meets a question card on day one. */
export const STARTER_PROMPT = `This is my very first project, and I'm new to coding. The page in this folder (index.html) has a button that should show a greeting when I click it, but nothing happens.

Please do this, in plain words, one step at a time:
1. First ask me ONE multiple-choice question: what greeting should the button show? Offer three or four options and a way for me to type my own.
2. Then find out why the button does nothing, fix it, and tell me what was wrong and what you changed.
3. Start a small web server for this folder in the background (python3 -m http.server 8080 --bind 127.0.0.1, so it can be reached from this server only; use another port if 8080 is taken) and tell me how to see the page in the Preview window.
4. Ask me to click the button, and check with me that it works.`;
