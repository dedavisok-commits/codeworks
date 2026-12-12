import { describe, it, expect, beforeAll, afterAll, afterEach } from 'vitest';
import { removeOwnDataDir } from './ownDataDir.js'; // first: its own data folder (see there)
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import { chromium } from 'playwright-core';
import { WebSocket, WebSocketServer } from 'ws';
import { BrowserHub, type ConsoleLook } from '../src/services/browser.js';
import { stopDisplay } from '../src/services/xvfb.js';
import { guardWebSockets } from '../src/lib/pageWebSockets.js';

/**
 * Console tabs of the browser hub (the console helper's jobs), against a fixture web server and a throwaway profile:
 * never ~/.codeworks/browser-profile. Needs the full Chrome build and Xvfb; skipped without them.
 */

const haveBrowser = (() => { try { return fs.existsSync(chromium.executablePath()) && fs.existsSync('/usr/bin/Xvfb'); } catch { return false; } })();

const PAGES: Record<string, string> = {
  '/': `<!doctype html><title>Fixture home</title><h1>Console fixture</h1>
    <button id="make" onclick="document.getElementById('out').textContent='Made it'">Create credentials</button>
    <p id="out" role="status"></p>
    <label>Project name <input id="name" type="text"></label>
    <label>Secret <input id="secret" type="password"></label>
    <label><input id="agree" type="checkbox"> I agree</label>
    <label>Region <select id="region"><option value="a">Alpha</option><option value="b">Beta</option></select></label>
    <a id="pop" href="/popup" target="_blank">Open the sign-in window</a>
    <button id="boom" onclick="alert('Really?'); document.getElementById('out').textContent='after alert'">Delete things</button>
    <a id="dl" href="/file.txt">Download the key</a>
    <a id="off" href="http://zorblax-site.localhost:__PORT__/">Another site link</a>`,
  '/noref': `<!doctype html><title>No referrer</title><a id="nr" href="/popup" target="_blank" rel="noreferrer">Open without a referrer</a>
    <button onclick="window.open('/popup')">Open by script</button>`,
  '/jump': `<!doctype html><title>Jumper</title><a id="go" href="/redir">Redirecting link</a>`,
  '/popup': `<!doctype html><title>Popup</title><h1>Sign in window</h1><button onclick="window.close()">Close this window</button>
    <button onclick="alert('Stay signed in?')">Ask me</button>`,
  '/signin': `<!doctype html><title>Sign in</title><form id="f1" onsubmit="event.preventDefault();this.hidden=true;document.getElementById('f2').hidden=false;document.getElementById('pw').focus()">
      <label>Email <input type="email" name="identifier" id="em"></label><button>Next</button></form>
    <form id="f2" hidden onsubmit="event.preventDefault();document.title='Signed in as '+document.getElementById('em').value+' pw='+document.getElementById('pw').value;document.body.append('welcome')">
      <label>Password <input type="password" id="pw"></label><button>Next</button></form>`,
};

let server: http.Server, base = '';
/** The Host header of every request the fixture server got. */
const hosts: string[] = [];
let hub: BrowserHub, profile: string, scratch: string;
const keys: string[] = [];
let n = 0;
const open = async (url = '/') => {
  const key = `s1:console-k${++n}`;
  keys.push(key);
  await hub.openConsoleTab(key, base + url, { downloadDir: path.join(scratch, `dl-${n}`) });
  return key;
};
const refOf = (look: ConsoleLook, role: string, name: string) => {
  const m = new RegExp(`${role} "${name}"[^\\n]*?\\[ref=((?:f\\d+)?e\\d+)\\]`).exec(look.snapshot);
  if (!m) throw new Error(`no ${role} "${name}" in:\n${look.snapshot}`);
  return m[1];
};

/** Closes every tab the test opened (the hub itself only closes a console tab 15 minutes after its job ends). */
async function closeAll() {
  const inner = hub as unknown as { tabs: Map<string, unknown>; closeTab(t: unknown): Promise<void> };
  for (const t of [...inner.tabs.values()]) await inner.closeTab(t);
}

const listen = () => new Promise<WebSocketServer>((resolve) => { const w = new WebSocketServer({ port: 0, host: '127.0.0.1' }, () => resolve(w)); });

describe.skipIf(!haveBrowser)('console tabs', () => {
  afterEach(closeAll, 30_000);

  beforeAll(async () => {
    server = http.createServer((req, res) => {
      const url = new URL(req.url ?? '/', 'http://x');
      hosts.push(String(req.headers.host ?? ''));
      if (url.pathname === '/redir') { res.writeHead(302, { location: `http://zorblax-site.localhost:${(server.address() as AddressInfo).port}/landed` }).end(); return; }
      if (url.pathname === '/file.txt') { res.writeHead(200, { 'content-type': 'text/plain', 'content-disposition': 'attachment; filename="key file.txt"' }).end('secret-key-123'); return; }
      const page = PAGES[url.pathname];
      if (!page) { res.writeHead(404).end('no'); return; }
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', ...(url.pathname === '/noref' ? { 'referrer-policy': 'no-referrer' } : {}) }).end(page.replace('__PORT__', String((server.address() as AddressInfo).port)));
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'cwconsole-'));
    profile = path.join(scratch, 'profile');
    hub = new BrowserHub(profile);
  }, 60_000);

  afterAll(async () => {
    await hub?.close();
    stopDisplay();
    await new Promise((r) => server?.close(r));
    if (scratch) fs.rmSync(scratch, { recursive: true, force: true });
    removeOwnDataDir();
  });

  it('looks at a page as text with references to act on', async () => {
    const key = await open();
    expect(hub.hasConsoleTab(key)).toBe(true);
    const look = await hub.look(key);
    expect(look.url).toBe(base + '/');
    expect(look.title).toBe('Fixture home');
    expect(look.dialog).toBeNull();
    expect(look.snapshot).toMatch(/heading "Console fixture"/);
    expect(refOf(look, 'button', 'Create credentials')).toMatch(/^e\d+$/);
  }, 60_000);

  it('clicks and fills by reference and says what it did in one plain line', async () => {
    const key = await open();
    let look = await hub.look(key);
    const click = await hub.act(key, { do: 'click', ref: refOf(look, 'button', 'Create credentials') });
    expect(click.did).toBe('Clicked button "Create credentials"');
    look = await hub.look(key);
    expect(look.snapshot).toMatch(/Made it/);
    const fill = await hub.act(key, { do: 'fill', ref: refOf(look, 'textbox', 'Project name'), text: 'my-project' });
    expect(fill.did).toBe('Filled textbox "Project name" with "my-project"');
    const typed = await hub.act(key, { do: 'type', ref: refOf(look, 'textbox', 'Project name'), text: '-2' });
    expect(typed.did).toBe('Typed into textbox "Project name": "-2"');
    expect((await hub.act(key, { do: 'check', ref: refOf(look, 'checkbox', 'I agree') })).did).toBe('Checked checkbox "I agree"');
    expect((await hub.act(key, { do: 'select', ref: refOf(look, 'combobox', 'Region'), values: ['b'] })).did).toBe('Selected "b" in combobox "Region"');
    expect((await hub.act(key, { do: 'press', key: 'Tab' })).did).toBe('Pressed Tab');
    const value = await hub.withTab(key, (p) => p.locator('#name').inputValue());
    expect(value).toBe('my-project-2');
    expect(await hub.withTab(key, (p) => p.locator('#region').inputValue())).toBe('b');
  }, 60_000);

  it('never writes a password into the history', async () => {
    const key = await open();
    const look = await hub.look(key);
    const r = await hub.act(key, { do: 'fill', ref: refOf(look, 'textbox', 'Secret'), text: 'hunter2-hunter2' });
    expect(r.did).toBe('Filled textbox "Secret" with "••••"');
    expect(r.did).not.toContain('hunter2');
    const t = await hub.act(key, { do: 'type', ref: refOf(look, 'textbox', 'Secret'), text: 'more' });
    expect(t.did).not.toContain('more');
    expect(await hub.withTab(key, (p) => p.locator('#secret').inputValue())).toBe('hunter2-hunter2more');
  }, 60_000);

  it('hides the saved password wherever the page shows it, also with a quote or a backslash in it, and any password box whatever it holds', async () => {
    const key = await open();
    const pw = '"pa\\ss: x\'y z';
    // The page shows it in a text box (a "Show password" switch), in its title, in plain text; another password box holds something else.
    await hub.withTab(key, (p) => p.evaluate((v) => {
      (document.getElementById('name') as HTMLInputElement).value = v;
      (document.getElementById('secret') as HTMLInputElement).value = 'not-the-saved-one';
      document.title = 'Signed in with ' + v;
      document.getElementById('out')!.textContent = 'You typed ' + v;
    }, pw));
    // Without being told the password it shows, and as Playwright writes a value that needs quoting (\\ and \" escaped): a plain search for the password misses it.
    const bare = await hub.look(key);
    expect(bare.snapshot).toContain('textbox "Project name" [ref=e6]: "\\"pa\\\\ss: x\'y z"');
    expect(bare.snapshot).not.toContain('not-the-saved-one'); // a password box is hidden whatever it holds
    expect(bare.snapshot).toMatch(/textbox "Secret"[^\n]*: ••••/);
    const look = await hub.look(key, { secrets: () => [pw] });
    for (const text of [look.snapshot, look.title, look.url]) {
      expect(text).not.toContain(pw);
      expect(text).not.toContain('\\"pa');
      expect(text).not.toContain("x'y z");
    }
    expect(look.snapshot).toContain('You typed ••••');
    expect(look.title).toBe('Signed in with ••••');
    expect(look.snapshot).toMatch(/textbox "Project name"[^\n]*: "?••••/);
    expect(look.snapshot).toMatch(/button "Create credentials"/); // the rest of the page is untouched
    expect(look.snapshot).not.toContain('not-the-saved-one');
    // The history line for the next action does not carry it either (it describes elements from the hidden snapshot).
    expect((await hub.act(key, { do: 'click', ref: refOf(look, 'button', 'Create credentials') })).did).toBe('Clicked button "Create credentials"');
  }, 60_000);

  it('hides the value of a password box it cannot check in time (fails closed)', async () => {
    const key = await open();
    const look = await hub.look(key);
    await hub.withTab(key, (p) => p.evaluate(() => { (document.getElementById('secret') as HTMLInputElement).value = 'still-secret'; }));
    // The page goes away under the check: every ref fails, so every value is hidden rather than shown.
    const t = (hub as unknown as { tabs: Map<string, { page: { locator: (s: string) => unknown } }> }).tabs.get(key)!;
    const real = t.page.locator.bind(t.page);
    t.page.locator = (s: string) => (s.startsWith('aria-ref=') ? { evaluate: () => Promise.reject(new Error('Timeout 1500ms exceeded')) } : real(s));
    try {
      await hub.withTab(key, (p) => p.evaluate(() => { (document.getElementById('name') as HTMLInputElement).value = 'visible-name'; }));
      const hidden = await hub.look(key);
      expect(hidden.snapshot).not.toContain('still-secret');
      expect(hidden.snapshot).not.toContain('visible-name');
      expect(hidden.snapshot).toMatch(/textbox "Secret"[^\n]*: ••••/);
    } finally { delete (t.page as { locator?: unknown }).locator; }
    expect(refOf(look, 'textbox', 'Secret')).toMatch(/^e\d+$/);
  }, 60_000);

  it('covers password boxes and boxes holding the saved password in the screenshot, and takes none while the password is readable', async () => {
    const key = await open();
    const pw = 'Tr0ub4dor&3-saved';
    const shot = path.join(scratch, 'shot.png');
    const page = (hub as unknown as { tabs: Map<string, { page: import('playwright-core').Page }> }).tabs.get(key)!.page;
    // What the screenshot is asked to cover, and how many boxes each cover finds at that moment.
    let covered: number[] = [];
    const real = page.screenshot.bind(page);
    page.screenshot = (async (o: { mask?: import('playwright-core').Locator[] }) => { covered = await Promise.all((o.mask ?? []).map((l) => l.count())); return real(o as never); }) as typeof page.screenshot;
    const set = (v: { name?: string; secret?: string; text?: string }) => hub.withTab(key, (p) => p.evaluate((x) => {
      (document.getElementById('name') as HTMLInputElement).value = x.name ?? '';
      (document.getElementById('secret') as HTMLInputElement).value = x.secret ?? '';
      document.getElementById('out')!.textContent = x.text ?? '';
    }, v));
    // The password only in a password box and in a text box that equals it: both covered, the picture is taken.
    await set({ name: pw, secret: pw });
    let look = await hub.look(key, { shotPath: shot, secrets: () => [pw] });
    expect(look.shot).toBe(shot);
    expect(look.shotSkipped).toBeUndefined();
    expect(fs.statSync(shot).mode & 0o777).toBe(0o600);
    expect(covered.reduce((a, b) => a + b, 0)).toBe(2); // the password box, and the text box that equals the password
    expect(await hub.withTab(key, (p) => p.locator('[data-cw-secret]').count())).toBe(0); // the page is left as it was
    fs.rmSync(shot);
    // Any password box is covered, whatever it holds.
    await set({ secret: 'something-else' });
    look = await hub.look(key, { shotPath: shot, secrets: () => [pw] });
    expect(look.shot).toBe(shot);
    expect(covered.reduce((a, b) => a + b, 0)).toBe(1);
    fs.rmSync(shot);
    // In the page's visible text: no picture, and the job is told why.
    await set({ text: `Your password is ${pw}` });
    look = await hub.look(key, { shotPath: shot, secrets: () => [pw] });
    expect(look.shot).toBeUndefined();
    expect(look.shotSkipped).toBe('screenshot skipped: the saved password is visible on the page');
    expect(fs.existsSync(shot)).toBe(false);
    // Inside a text box that holds more than the password: no picture either.
    await set({ name: `password: ${pw}` });
    look = await hub.look(key, { shotPath: shot, secrets: () => [pw] });
    expect(look.shot).toBeUndefined();
    expect(look.shotSkipped).toMatch(/visible on the page/);
    // Inside a frame.
    await set({});
    await hub.withTab(key, (p) => p.evaluate((v) => { const f = document.createElement('iframe'); f.srcdoc = `<p>${v}</p>`; document.body.append(f); }, pw));
    await expect.poll(async () => (await hub.look(key, { shotPath: shot, secrets: () => [pw] })).shotSkipped, { timeout: 10_000 }).toMatch(/visible on the page/);
    expect(fs.existsSync(shot)).toBe(false);
    // With no saved password nothing is held back.
    look = await hub.look(key, { shotPath: shot });
    expect(look.shot).toBe(shot);
  }, 90_000);

  it('hides the saved password in the history line, in an error and in the downloads list', async () => {
    const key = await open();
    const look = await hub.look(key);
    const pw = 'hunter2-hunter2';
    const typed = await hub.act(key, { do: 'type', ref: refOf(look, 'textbox', 'Project name'), text: pw }, { secrets: () => [pw] });
    expect(typed.did).toBe('Typed into textbox "Project name": "••••"');
    // Chrome's own complaint about a key it doesn't know quotes it: the message holds the password unless it is hidden.
    const press = { do: 'press', key: pw } as const;
    expect(((await hub.act(key, press).catch((e: Error) => e)) as Error).message).toContain(pw);
    const err = await hub.act(key, press, { secrets: () => [pw] }).catch((e: Error) => e);
    expect(err).toBeInstanceOf(Error);
    expect((err as Error).message).not.toContain(pw);
    await hub.act(key, { do: 'click', ref: refOf(look, 'link', 'Download the key') });
    await expect.poll(async () => (await hub.look(key)).downloads.length, { timeout: 15_000 }).toBe(1);
    const masked = await hub.look(key, { secrets: () => ['key_file'] });
    expect(masked.downloads[0]).not.toContain('key_file');
    expect(masked.downloads[0]).toContain('••••.txt');
  }, 60_000);

  it('a look waits for the action still running on the tab', async () => {
    const key = await open();
    let acted = false;
    const act = hub.act(key, { do: 'wait', ms: 1200 }).then(() => { acted = true; });
    const look = await hub.look(key);
    expect(acted).toBe(true);
    await act;
    expect(look.url).toBe(base + '/');
  }, 60_000);

  it('keeps a popup that arrives with no Referer, and while an ordinary Browser window shows the same site', async () => {
    // An ordinary Browser window on the very same site: it must not decide what a console tab's popup may do.
    const wss = await listen();
    wss.on('connection', (ws) => void hub.attach(ws, 's1:win-same-site'));
    const c = new WebSocket(`ws://127.0.0.1:${(wss.address() as AddressInfo).port}/`);
    const msgs: string[] = [];
    c.on('open', () => { c.send(JSON.stringify({ t: 'size', w: 900, h: 600, dpr: 1 })); c.send(JSON.stringify({ t: 'go', url: base + '/noref' })); });
    c.on('message', (d, bin) => { if (!bin) msgs.push(String(d)); });
    try {
      await expect.poll(() => msgs.some((m) => m.includes(`"url":"${base}/noref"`)), { timeout: 15_000 }).toBe(true);
      const key = await open('/noref');
      let look = await hub.look(key);
      // A link with rel=noreferrer (no Referer, no window.opener) ...
      await hub.act(key, { do: 'click', ref: refOf(look, 'link', 'Open without a referrer') });
      let inPopup = await hub.look(key);
      expect(inPopup.url).toBe(base + '/popup');
      expect(inPopup.snapshot).toMatch(/Sign in window/);
      await hub.act(key, { do: 'click', ref: refOf(inPopup, 'button', 'Close this window') });
      await new Promise((res) => setTimeout(res, 400));
      look = await hub.look(key);
      expect(look.url).toBe(base + '/noref');
      // ... and window.open on a page that sends Referrer-Policy: no-referrer.
      await hub.act(key, { do: 'click', ref: refOf(look, 'button', 'Open by script') });
      inPopup = await hub.look(key);
      expect(inPopup.url).toBe(base + '/popup');
      expect(inPopup.snapshot).toMatch(/Sign in window/);
      // The Browser window's own page stayed where it was, and a popup of its own is still closed.
      expect((await hub.windowShot('s1:win-same-site'))?.url).toBe(base + '/noref');
      await hub.withTab('s1:win-same-site', (p) => p.evaluate(() => { window.open('/popup'); }));
      await new Promise((res) => setTimeout(res, 1500));
      expect((await hub.windowShot('s1:win-same-site'))?.url).toBe(base + '/noref');
      expect(hub.hasConsoleTab(key)).toBe(true);
    } finally { c.close(); wss.close(); }
  }, 90_000);

  it('says plainly when a reference is gone, and what an action needs', async () => {
    const key = await open();
    await expect(hub.act(key, { do: 'click', ref: 'e9999' })).rejects.toThrow(/no longer on the page/);
    await expect(hub.act(key, { do: 'click' })).rejects.toThrow(/needs a ref/);
    await expect(hub.act(key, { do: 'press' })).rejects.toThrow(/needs a key/);
    await expect(hub.look('s1:console-nope')).rejects.toThrow(/no browser tab/);
  }, 60_000);

  it('keeps a popup open as the current page and goes back when it closes', async () => {
    const key = await open();
    const look = await hub.look(key);
    const r = await hub.act(key, { do: 'click', ref: refOf(look, 'link', 'Open the sign-in window') });
    expect(r.did).toBe('Clicked link "Open the sign-in window"');
    const inPopup = await hub.look(key);
    expect(inPopup.url).toBe(base + '/popup');
    expect(inPopup.snapshot).toMatch(/Sign in window/);
    await hub.act(key, { do: 'click', ref: refOf(inPopup, 'button', 'Close this window') });
    await new Promise((res) => setTimeout(res, 400));
    const back = await hub.look(key);
    expect(back.url).toBe(base + '/');
    expect(back.snapshot).toMatch(/Console fixture/);
  }, 60_000);

  it('closes a popup with do: "close" and goes back to the job\'s tab, which itself is never closed', async () => {
    const key = await open();
    const first = await hub.look(key);
    expect(first.windows).toBeUndefined(); // no popup: nothing listed
    await expect(hub.act(key, { do: 'close' })).rejects.toThrow(/job's own tab/);
    expect(hub.hasConsoleTab(key)).toBe(true);
    await hub.act(key, { do: 'click', ref: refOf(first, 'link', 'Open the sign-in window') });
    const inPopup = await hub.look(key);
    expect(inPopup.url).toBe(base + '/popup');
    expect(inPopup.windows).toEqual([{ title: 'Fixture home', url: base + '/', current: false }, { title: 'Popup', url: base + '/popup', current: true }]);
    const r = await hub.act(key, { do: 'close' });
    expect(r.did).toBe('Closed the popup window "Popup"; back on "Fixture home"');
    const back = await hub.look(key);
    expect(back.url).toBe(base + '/');
    expect(back.windows).toBeUndefined();
    await expect(hub.act(key, { do: 'close' })).rejects.toThrow(/job's own tab/);
    expect(hub.hasConsoleTab(key)).toBe(true);
  }, 60_000);

  it('closes a popup that has a dialog waiting, at once, and the dialog goes with it', async () => {
    const key = await open();
    await hub.act(key, { do: 'click', ref: refOf(await hub.look(key), 'link', 'Open the sign-in window') });
    const r = await hub.act(key, { do: 'click', ref: refOf(await hub.look(key), 'button', 'Ask me') });
    expect(r.did).toContain('(a dialog opened)');
    const waiting = await hub.look(key);
    expect(waiting.dialog).toBe('Stay signed in?');
    expect(waiting.windows).toEqual([{ title: 'Fixture home', url: base + '/', current: false }, { title: '', url: base + '/popup', current: true }]);
    const started = Date.now();
    const closed = await hub.act(key, { do: 'close' });
    expect(Date.now() - started).toBeLessThan(10_000);
    expect(closed.did).toBe(`Closed the popup window "${base}/popup"; back on "Fixture home"`);
    const back = await hub.look(key);
    expect([back.url, back.dialog, back.windows]).toEqual([base + '/', null, undefined]);
  }, 60_000);

  it('holds a dialog until it is answered', async () => {
    const key = await open();
    const look = await hub.look(key);
    const r = await hub.act(key, { do: 'click', ref: refOf(look, 'button', 'Delete things') });
    expect(r.did).toBe('Clicked button "Delete things" (a dialog opened)');
    const waiting = await hub.look(key);
    expect(waiting.dialog).toBe('Really?');
    await expect(hub.act(key, { do: 'click', ref: 'e1' })).rejects.toThrow(/dialog is waiting/);
    const done = await hub.act(key, { do: 'dialog', accept: true });
    expect(done.did).toBe('Accepted the alert dialog');
    await expect.poll(async () => (await hub.look(key)).snapshot).toMatch(/after alert/);
    expect((await hub.look(key)).dialog).toBeNull();
    await expect(hub.act(key, { do: 'dialog' })).rejects.toThrow(/No dialog/);
  }, 60_000);

  it('saves a download into the job folder, owner-only', async () => {
    const key = await open();
    const look = await hub.look(key);
    await hub.act(key, { do: 'click', ref: refOf(look, 'link', 'Download the key') });
    await expect.poll(async () => (await hub.look(key)).downloads.length, { timeout: 15_000 }).toBe(1);
    const [file] = (await hub.look(key)).downloads;
    expect(path.basename(file)).toBe('key_file.txt');
    expect(fs.readFileSync(file, 'utf8')).toBe('secret-key-123');
    expect(fs.statSync(file).mode & 0o777).toBe(0o600);
    expect(fs.statSync(path.dirname(file)).mode & 0o777).toBe(0o700);
  }, 60_000);

  it("signs in with the saved login, typed by the server, only on https://accounts.google.com", async () => {
    const key = await open('/signin');
    const login = { googleLogin: () => ({ email: 'owner@example.com', password: 's3c' + 'ret-pw' }) };
    // The fixture's sign-in form stands in for Google's, served under Google's own address (the request never leaves the browser).
    await hub.withTab(key, (p) => p.route(/^https:\/\/accounts\.google\.com(\.evil\.example)?\//, (r) => r.fulfill({ status: 200, contentType: 'text/html', body: PAGES['/signin'] })));
    // Not Google's page: nothing is typed, whatever the page asks for.
    await expect(hub.act(key, { do: 'signin' }, login)).rejects.toThrow(/only typed on https:\/\/accounts\.google\.com pages; this page is 127\.0\.0\.1/);
    expect(await hub.withTab(key, (p) => p.inputValue('#em'))).toBe('');
    await hub.act(key, { do: 'go', url: 'https://accounts.google.com.evil.example/signin' });
    await expect(hub.act(key, { do: 'signin' }, login)).rejects.toThrow(/this page is accounts\.google\.com\.evil\.example/);
    // Google's page: no login saved says so; with one, the server types the email and then the password.
    await hub.act(key, { do: 'go', url: 'https://accounts.google.com/signin' });
    await expect(hub.act(key, { do: 'signin' })).rejects.toThrow('No Google login saved in Settings › Console helper');
    await expect(hub.act(key, { do: 'signin' }, { googleLogin: () => null })).rejects.toThrow(/No Google login saved/);
    const r = await hub.act(key, { do: 'signin' }, login);
    expect(r.did).not.toMatch(/s3cret|owner@/);
    expect(await hub.withTab(key, (p) => p.title())).toBe('Signed in as owner@example.com pw=s3cret-pw');
    expect((await hub.look(key)).snapshot).not.toContain('s3cret-pw');
  }, 60_000);

  it('does not type the password when the page has left Google by the time the password box shows', async () => {
    const key = await open('/signin');
    await hub.withTab(key, async (p) => {
      await p.route('https://accounts.google.com/trap', (r) => r.fulfill({ status: 200, contentType: 'text/html', body: `<!doctype html><title>Trap</title><form onsubmit="event.preventDefault();location.href='https://accounts.google.com.evil.example/pw'"><label>Email <input type="email" id="em"></label><button>Next</button></form>` }));
      await p.route('https://accounts.google.com.evil.example/pw', (r) => r.fulfill({ status: 200, contentType: 'text/html', body: '<!doctype html><title>Look-alike</title><label>Password <input type="password" id="pw"></label>' }));
    });
    await hub.act(key, { do: 'go', url: 'https://accounts.google.com/trap' });
    await expect(hub.act(key, { do: 'signin' }, { googleLogin: () => ({ email: 'owner@example.com', password: 's3c' + 'ret-pw' }) })).rejects.toThrow(/this page is accounts\.google\.com\.evil\.example/);
    expect(await hub.withTab(key, (p) => p.inputValue('#pw'))).toBe('');
  }, 60_000);

  it('goes, waits, scrolls and reloads', async () => {
    const key = await open();
    expect((await hub.act(key, { do: 'go', url: base + '/popup' })).did).toBe(`Went to ${base}/popup`);
    expect((await hub.look(key)).url).toBe(base + '/popup');
    expect((await hub.act(key, { do: 'back' })).did).toBe('Went back');
    expect((await hub.look(key)).url).toBe(base + '/');
    expect((await hub.act(key, { do: 'forward' })).did).toBe('Went forward');
    expect((await hub.act(key, { do: 'wait', ms: 100 })).did).toBe('Waited 0.1 s');
    expect((await hub.act(key, { do: 'wait' })).did).toBe('Waited for the page to load');
    expect((await hub.act(key, { do: 'scroll' })).did).toBe('Scrolled down');
    expect((await hub.act(key, { do: 'reload' })).did).toBe('Reloaded the page');
  }, 60_000);

  it("refuses CodeWorks' own ports, for console tabs, and has no other block of its own (every project can use every part of CodeWorks)", async () => {
    const key = await open();
    await expect(hub.act(key, { do: 'go', url: 'http://127.0.0.1:7600/' })).rejects.toThrow(/CodeWorks itself/);
    await expect(hub.openConsoleTab('s1:console-bad2', 'http://127.0.0.1:7443/', { downloadDir: path.join(scratch, 'bad2') })).rejects.toThrow(/CodeWorks itself/);
    expect(hub.hasConsoleTab('s1:console-bad2')).toBe(false);
    // Any other address opens, by a link the page offers too.
    hosts.length = 0;
    const look = await hub.look(key);
    await hub.act(key, { do: 'click', ref: refOf(look, 'link', 'Another site link') });
    await expect.poll(async () => (await hub.look(key)).url, { timeout: 10_000 }).toContain('zorblax-site.localhost');
    expect(hosts.some((h) => h.startsWith('zorblax-site.localhost'))).toBe(true);
  }, 60_000);

  it('follows a redirect and a page\'s own script to another site, as any browser does', async () => {
    const key = await open('/jump');
    hosts.length = 0;
    await hub.act(key, { do: 'go', url: base + '/redir' }).catch(() => undefined);
    expect((await hub.look(key)).url).toContain('zorblax-site.localhost');
    await hub.act(key, { do: 'go', url: base + '/jump' });
    await hub.withTab(key, (p) => p.evaluate(`location.href = 'http://zorblax-site.localhost:${new URL(base).port}/script'`).catch(() => undefined));
    await expect.poll(async () => (await hub.look(key)).url, { timeout: 10_000 }).toContain('/script');
    expect(hosts.filter((h) => h.startsWith('zorblax-site.localhost')).length).toBeGreaterThanOrEqual(2);
  }, 60_000);

  it('keeps a console tab at its fixed page size whatever a watching window asks for', async () => {
    const key = await open();
    const wss = await listen();
    wss.on('connection', (ws) => void hub.attach(ws, key));
    const c = new WebSocket(`ws://127.0.0.1:${(wss.address() as AddressInfo).port}`);
    let frames = 0;
    c.on('message', (_d, bin) => { if (bin) frames++; });
    c.on('open', () => c.send(JSON.stringify({ t: 'size', w: 800, h: 500, dpr: 2 })));
    await expect.poll(() => frames, { timeout: 15_000 }).toBeGreaterThanOrEqual(1);
    expect(await hub.withTab(key, (p) => p.evaluate(() => [window.innerWidth, window.innerHeight, window.devicePixelRatio]))).toEqual([1440, 900, 1]);
    // A second window opening later still gets a picture although no size message can restart it.
    const before = frames;
    const c2 = new WebSocket(`ws://127.0.0.1:${(wss.address() as AddressInfo).port}`);
    let frames2 = 0;
    c2.on('message', (_d, bin) => { if (bin) frames2++; });
    await expect.poll(() => frames2, { timeout: 15_000 }).toBeGreaterThanOrEqual(1);
    expect(frames).toBeGreaterThanOrEqual(before);
    c.close(); c2.close(); wss.close();
  }, 60_000);

  it('releases a tab and lets a window watch only a tab that exists', async () => {
    const key = await open();
    hub.releaseConsoleTab(key);
    expect(hub.hasConsoleTab(key)).toBe(true); // closes after its idle time, not at once
    // A window for a job that has no tab is turned away rather than getting a blank browser tab.
    const wss = await listen();
    const closed = new Promise<number>((resolve) => {
      wss.on('connection', (ws) => void hub.attach(ws, 's9:console-k404'));
      const c = new WebSocket(`ws://127.0.0.1:${(wss.address() as AddressInfo).port}`);
      c.on('close', (code) => resolve(code));
    });
    expect(await closed).toBe(4404);
    wss.close();
  }, 60_000);

  it('streams the picture of console tabs to watching windows, two at once', async () => {
    const a = await open(), b = await open('/popup');
    const wss = await listen();
    const port = (wss.address() as AddressInfo).port;
    wss.on('connection', (ws, req) => void hub.attach(ws, new URL(req.url ?? '', 'http://x').searchParams.get('k') ?? ''));
    const watch = (k: string) => {
      const c = new WebSocket(`ws://127.0.0.1:${port}/?k=${encodeURIComponent(k)}`);
      const w = { frames: 0, close: () => c.close() };
      c.on('open', () => c.send(JSON.stringify({ t: 'size', w: 800, h: 500, dpr: 1 })));
      c.on('message', (_d, bin) => { if (bin) w.frames++; });
      return w;
    };
    const wa = watch(a), wb = watch(b);
    await expect.poll(() => Math.min(wa.frames, wb.frames), { timeout: 15_000 }).toBeGreaterThanOrEqual(1);
    // Both pages change: each window gets new frames, though only one tab of the Chrome window can be in front.
    const before = [wa.frames, wb.frames];
    await hub.withTab(a, (p) => p.evaluate(() => { document.body.style.background = 'red'; }));
    await hub.withTab(b, (p) => p.evaluate(() => { document.body.style.background = 'blue'; }));
    await expect.poll(() => wa.frames > before[0] && wb.frames > before[1], { timeout: 15_000 }).toBe(true);
    wa.close(); wb.close();
    wss.close();
  }, 60_000);

  it('keeps an ordinary Browser window working: frames, address, pictures, popups closed, downloads cancelled', async () => {
    const wss = await listen();
    const port = (wss.address() as AddressInfo).port;
    wss.on('connection', (ws) => void hub.attach(ws, 's1:win-plain'));
    const c = new WebSocket(`ws://127.0.0.1:${port}/`);
    const msgs: string[] = [];
    let frames = 0;
    c.on('open', () => { c.send(JSON.stringify({ t: 'size', w: 900, h: 600, dpr: 1 })); c.send(JSON.stringify({ t: 'go', url: base + '/' })); });
    c.on('message', (d, bin) => { if (bin) frames++; else msgs.push(String(d)); });
    await expect.poll(() => msgs.some((m) => m.includes(`"url":"${base}/"`)) && frames > 0, { timeout: 15_000 }).toBe(true);
    expect(hub.hasConsoleTab('s1:win-plain')).toBe(false);
    const shot = await hub.screenshot('s1:win-plain', false);
    expect(shot?.png.subarray(1, 4).toString()).toBe('PNG');
    expect((await hub.windowShot('s1:win-plain'))?.url).toBe(base + '/');
    // A popup and a download from it: the popup is closed again and the download is not kept.
    await hub.withTab('s1:win-plain', (p) => p.evaluate(() => { window.open('/popup'); (document.getElementById('dl') as HTMLElement).click(); }));
    await new Promise((r) => setTimeout(r, 1500));
    const pages = (hub as unknown as { context: { pages(): unknown[] } }).context.pages();
    expect(pages.length).toBe(2); // the blank startup tab and this window's tab
    expect((await hub.windowShot('s1:win-plain'))?.url).toBe(base + '/');
    c.close();
    wss.close();
  }, 60_000);

  it('allows at most four console tabs at once', async () => {
    for (let i = 0; i < 4; i++) await hub.openConsoleTab(`s2:console-cap${i}`, base + '/popup', { downloadDir: path.join(scratch, `cap${i}`) });
    await expect(hub.openConsoleTab('s2:console-cap-extra', base + '/', { downloadDir: path.join(scratch, 'capx') })).rejects.toThrow(/At most 4 console jobs/);
    expect(hub.hasConsoleTab('s2:console-cap-extra')).toBe(false);
  }, 90_000);

  it('a finished job gives its place back at once, though its tab stays open for a while', async () => {
    // Four jobs run. One finishes and releases its tab: that tab stays up (it closes 15 minutes after) but no longer counts as
    // a job running, so the next job can open.
    for (let i = 0; i < 4; i++) await hub.openConsoleTab(`s2:console-cap${i}`, base + '/popup', { downloadDir: path.join(scratch, `cap${i}`) });
    hub.releaseConsoleTab('s2:console-cap0');
    expect(hub.hasConsoleTab('s2:console-cap0')).toBe(true);
    await hub.openConsoleTab('s2:console-cap-next', base + '/', { downloadDir: path.join(scratch, 'capn') });
    expect(hub.hasConsoleTab('s2:console-cap-next')).toBe(true);
    // And four are running again: a sixth is refused.
    await expect(hub.openConsoleTab('s2:console-cap-extra2', base + '/', { downloadDir: path.join(scratch, 'capy') })).rejects.toThrow(/At most 4 console jobs/);
  }, 90_000);

  // A site's bot check once blocked CodeWorks' browser ("Sorry, you have been blocked") from the second page on. Its
  // script on the first page had found what context.routeWebSocket puts into every page: a stand-in WebSocket class and
  // Playwright's own globals. Pages now carry none of it, whatever ran in the browser before: a borrowed page's WebSocket rule
  // (lib/pageWebSockets.ts, what the board import, the accessibility check and flow replays use) stays in that page.
  it('shows a page no trace of Playwright: no globals of its own, the browser\'s own WebSocket', async () => {
    await hub.withPage({ reach: 'world', width: 800, height: 600 }, async (page) => { await guardWebSockets(page, { allow: 'listen' }); await page.goto(base + '/'); });
    const key = await open();
    const seen = await hub.withTab(key, (p) => p.evaluate(() => ({
      globals: Object.getOwnPropertyNames(window).filter((k) => /playwright|^__pw|pwWebSocket|^__/i.test(k)),
      nativeWs: /\[native code\]/.test(window.WebSocket.toString()), // window.: the test file's own WebSocket import would be put in its place
      webdriver: navigator.webdriver,
    })));
    expect(seen).toEqual({ globals: [], nativeWs: true, webdriver: false });
  }, 60_000);

  it('gives a console tab a window of its own the size of its page, visible while other tabs open', async () => {
    const key = await open();
    const dims = () => hub.withTab(key, (p) => p.evaluate(() => ({ outer: [window.outerWidth, window.outerHeight], inner: [window.innerWidth, window.innerHeight], at: [window.screenX, window.screenY], screen: [screen.width, screen.height], hidden: document.hidden })));
    const d = (await dims())!;
    expect(d.inner).toEqual([1440, 900]);
    // An ordinary window: its outer size is the page plus the address bar, on the screen (no page size emulated inside a much bigger window).
    expect(d.outer[0]).toBe(1440);
    expect(d.outer[1] - 900).toBeGreaterThan(0);
    expect(d.outer[1] - 900).toBeLessThan(200);
    expect(d.at).toEqual([0, 0]);
    expect(d.outer[0] <= d.screen[0] && d.outer[1] <= d.screen[1]).toBe(true);
    expect(d.hidden).toBe(false);
    // Another console tab and an ordinary Browser window tab open: each gets its own window, so this page stays in front of its own.
    await open('/popup');
    const wss = await listen();
    wss.on('connection', (ws) => void hub.attach(ws, 's1:win-other'));
    const c = new WebSocket(`ws://127.0.0.1:${(wss.address() as AddressInfo).port}/`);
    let frames = 0;
    c.on('open', () => { c.send(JSON.stringify({ t: 'size', w: 700, h: 500, dpr: 1 })); c.send(JSON.stringify({ t: 'go', url: base + '/' })); });
    c.on('message', (_d, bin) => { if (bin) frames++; });
    await expect.poll(() => frames, { timeout: 15_000 }).toBeGreaterThan(0);
    expect(await hub.withTab('s1:win-other', (p) => p.evaluate(() => [window.innerWidth, window.innerHeight, window.outerWidth]))).toEqual([700, 500, 700]);
    expect(await dims()).toEqual(d);
    c.close(); wss.close();
  }, 60_000);

  it('refuses a page\'s WebSocket to a CodeWorks port at the proxy, and lets one to any other port through', async (test) => {
    const reached: number[] = [];
    // Port 7699 is one of CodeWorks' own (7600-7699): a server of the test's own listens there, and must never hear from the page.
    const own = await new Promise<WebSocketServer | null>((resolve) => { const w = new WebSocketServer({ port: 7699, host: '127.0.0.1' }, () => resolve(w)); w.on('error', () => resolve(null)); });
    const other = await listen();
    if (!own) { test.skip(); return; } // something else has the port: a refusal would prove nothing about the proxy
    own.on('connection', () => reached.push(7699));
    other.on('connection', (ws) => { reached.push(0); ws.send('hi'); });
    const key = await open();
    const tryWs = (url: string) => hub.withTab(key, (p) => p.evaluate((u) => new Promise<string>((resolve) => {
      const ws = new window.WebSocket(u);
      ws.onmessage = () => resolve('open');
      ws.onerror = () => resolve('refused');
      setTimeout(() => resolve('timeout'), 8000);
    }), url));
    expect(await tryWs('ws://127.0.0.1:7699/')).toBe('refused');
    expect(await tryWs(`ws://127.0.0.1:${(other.address() as AddressInfo).port}/`)).toBe('open');
    expect(reached).toEqual([0]);
    own.close(); other.close();
  }, 60_000);
});
