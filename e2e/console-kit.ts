import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { SERVER, keyFor } from './helpers';

// Shared by e2e/v2-console.spec.ts and e2e/marks-devconsole.spec.ts (the console helper).
// A small fake developer console served from the spec's own process, and Claude's side of the bridge: the spec plays the
// session as the codeworks-bridge mod would (POST /api/mod/console/* with the session's own key and its id), so the
// checks hold whatever the real Claude in the haiku test session does. Nothing here touches ~/.codeworks files.

/** One of the bridge's calls, as the mod sends it. `tmux` is the pane it speaks for (that pane's own key goes); without it the shared hook token goes. */
export async function bridge(route: string, body: Record<string, unknown>, tmux?: string) {
  const r = await fetch(`${SERVER}${route}`, { method: 'POST', headers: { authorization: `Bearer ${keyFor(tmux)}`, 'content-type': 'application/json' }, body: JSON.stringify(body) });
  return { status: r.status, json: await r.json().catch(() => null) as Record<string, unknown> | null };
}
export const textOf = (r: { json: Record<string, unknown> | null }): string => String(r.json?.text ?? '');

export interface FakeConsole { url: string; key: string; close(): Promise<void> }

/**
 * The fake console: a home page with nested menus ("APIs & Services" > "Credentials"), a Credentials page with a "Create
 * key" button that shows a key once in a box and a "Delete" button that asks with confirm(). The home page prints
 * navigator.webdriver, window.chrome and the user agent into its text, for the check that the job's browser is a normal
 * Chrome. A teal page, so the live picture is easy to tell from a blank one.
 */
export async function startFakeConsole(run: string): Promise<FakeConsole> {
  const key = `FAKE-KEY-${run}-7f3a91`;
  const style = `<style>html{background:#0b6e6e}body{background:#0b6e6e;color:#fff;font:26px system-ui,sans-serif;margin:36px;max-width:1300px}
    button,a{font:inherit;color:#0b2e2e;background:#ffe9a8;border:3px solid #fff;border-radius:10px;padding:8px 16px;margin:6px 6px 6px 0;text-decoration:none;display:inline-block;cursor:pointer}
    ul{list-style:none;padding:0 0 0 28px}.box{background:#073b3b;border:4px dashed #ffe9a8;padding:14px 20px;margin:14px 0;font-family:monospace;font-size:30px}</style>`;
  const home = `<!doctype html><html><head><meta charset="utf-8"><title>Fake Developer Console</title>${style}</head><body>
    <h1>Fake Developer Console</h1>
    <p id="wd">webdriver=?</p><p id="chrome">window.chrome=?</p><p id="ua">ua=?</p>
    <nav aria-label="Main menu"><button id="m" aria-expanded="false">APIs &amp; Services</button>
    <ul id="sub" hidden><li><a href="/credentials">Credentials</a></li><li><a href="/library">Library</a></li></ul></nav>
    <script>
      document.getElementById('wd').textContent = 'webdriver=' + String(navigator.webdriver);
      document.getElementById('chrome').textContent = 'window.chrome=' + typeof window.chrome;
      document.getElementById('ua').textContent = 'ua=' + navigator.userAgent;
      var m = document.getElementById('m'), sub = document.getElementById('sub');
      m.addEventListener('click', function () { var open = sub.hidden; sub.hidden = !open; m.setAttribute('aria-expanded', String(open)); });
    </script></body></html>`;
  const credentials = `<!doctype html><html><head><meta charset="utf-8"><title>Credentials - Fake Developer Console</title>${style}</head><body>
    <h1>Credentials</h1>
    <button id="create">Create key</button> <button id="delete">Delete</button>
    <div id="keyarea"></div><p id="result"></p>
    <script>
      var shown = false;
      document.getElementById('create').addEventListener('click', function () {
        var a = document.getElementById('keyarea');
        if (shown) { a.innerHTML = '<p>The key was shown once and cannot be shown again.</p>'; return; }
        shown = true;
        a.innerHTML = '<p>Your new key (shown once):</p><div class="box" id="keybox"></div>';
        document.getElementById('keybox').textContent = ${JSON.stringify(key)};
      });
      document.getElementById('delete').addEventListener('click', function () {
        document.getElementById('result').textContent = confirm('Delete this key?') ? 'Result: key deleted' : 'Result: key kept';
      });
    </script></body></html>`;
  const server = http.createServer((req, res) => {
    const p = (req.url ?? '/').split('?')[0];
    const body = p === '/' ? home : p === '/credentials' ? credentials : p === '/library' ? `<!doctype html><html><head><title>Library</title>${style}</head><body><h1>Library</h1></body></html>` : null;
    if (body === null) { res.writeHead(404, { 'content-type': 'text/plain' }); res.end('not found'); return; }
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });
    res.end(body);
  });
  await new Promise<void>((ok) => server.listen(0, '127.0.0.1', ok));
  const port = (server.address() as AddressInfo).port;
  return {
    url: `http://127.0.0.1:${port}/`, key,
    close: () => new Promise<void>((ok) => { server.closeAllConnections(); server.close(() => ok()); }),
  };
}

/** The ref (like e12) of the element a look shows as `<role> "<name>"`, or throws with what the look showed. */
export function refOf(look: string, role: string, name: string): string {
  const esc = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const m = new RegExp(`- ${role} "${esc}"[^\\n]*?\\[ref=([A-Za-z0-9_.-]+)\\]`).exec(look);
  if (!m) throw new Error(`No ${role} "${name}" in the look:\n${look.slice(0, 1500)}`);
  return m[1];
}

/** CodeWorks' own test sessions can't be opened from a Needs you row (they are never the owner's). So the row can be clicked as it
 * would be for a real session, the browser's copy of the app state (the e2e hook window.__cwStore) says this session is not a
 * test session, now and after every later update; nothing on the server changes. */
export async function asRealSession(page: import('@playwright/test').Page, sessionId: string) {
  await page.evaluate((id) => {
    const w = window as unknown as Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
    const store = w.__cwStore;
    if (!store) throw new Error('the e2e hook window.__cwStore is missing');
    const apply = () => store.setState((s: any) => ({ sessions: s.sessions.map((x: any) => (x.id === id ? { ...x, test: false } : x)) })); // eslint-disable-line @typescript-eslint/no-explicit-any
    if (!w.__cwOrigAsReal) w.__cwOrigAsReal = store.getState().onMessage;
    store.setState({ onMessage: (m: unknown) => { w.__cwOrigAsReal(m); apply(); } });
    apply();
  }, sessionId);
}
