import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { fireEvent } from '@testing-library/react';

// web/public/phone.html (the phone page, also Android's Share → CodeWorks target), run as the phone opens it: its
// markup, then its own script, against a stand-in server and a stand-in share cache (what public/sw.js parks there).
const html = fs.readFileSync(path.join(import.meta.dirname, '../../public/phone.html'), 'utf8');
const markup = /<body>([\s\S]*?)<script>/.exec(html)![1];
const script = /<script>([\s\S]*?)<\/script>/.exec(html)![1];

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const UNREACHABLE = "Can't reach CodeWorks. Check the connection and try again.";

const ONE_SESSION = [{ id: 's1', tmux: 'cw-test-1', name: 'test', project: 'test', status: 'idle', lastEventAt: 1 }];
const srv = {
  sessions: ONE_SESSION as Array<Record<string, unknown>>,
  loggedIn: true,
  csrf: 'c1',
  login: (() => json(500, { error: 'not set' })) as () => Response,
  sends: [] as Array<{ token: string; names: string[]; note: string; mode: string }>,
};
const okLogin = () => { srv.loggedIn = true; return json(200, { ok: true, csrf: srv.csrf, user: 'owner' }); };
function serve(p: string, init?: RequestInit): Response {
  if (p === '/api/login') return srv.login();
  if (!srv.loggedIn) return json(401, { error: 'Not logged in' });
  if (p === '/api/me') return json(200, { user: 'owner', csrf: srv.csrf });
  if (p === '/api/sessions') return json(200, { sessions: srv.sessions });
  if (p === '/api/phone/send') {
    const token = (init?.headers as Record<string, string>)['x-csrf-token'];
    if (token !== srv.csrf) return json(403, { error: 'Bad CSRF token' });
    const fd = init!.body as FormData;
    const names = fd.getAll('files').map((f) => (f as File).name);
    srv.sends.push({ token, names, note: String(fd.get('note')), mode: String(fd.get('mode')) });
    return json(200, { ok: true, files: names.map((n) => `/srv/www/test/.codeworks/uploads/${n}`), sent: false, where: 'terminal' });
  }
  return json(404, { error: 'Not found' });
}

// Files the service worker parked from a share, by cache key.
const parked = new Map<string, Response>();
const share = (name: string, type: string) => parked.set(`/shared/${parked.size}`, new Response('x', { headers: { 'content-type': type, 'x-name': encodeURIComponent(name) } }));
const shareCache = {
  open: async () => ({
    keys: async () => [...parked.keys()].map((url) => ({ url })),
    match: async (req: { url: string }) => parked.get(req.url),
    delete: async (req: { url: string }) => parked.delete(req.url),
  }),
};

const $ = (id: string) => document.getElementById(id) as HTMLElement & HTMLInputElement & HTMLButtonElement;
const openPage = (url = '/phone.html') => {
  history.replaceState(null, '', url);
  document.body.innerHTML = markup;
  new Function(script)(); // the page's own script, as the browser runs it
};
const signIn = () => { $('pw').value = 'not-the-real-password'; fireEvent.submit($('loginForm')); };
const msg = () => $('msg').textContent;

const realCreateObjectURL = URL.createObjectURL;
beforeAll(() => {
  Element.prototype.scrollIntoView = () => undefined; // jsdom has neither
  URL.createObjectURL = () => 'blob:stand-in';
});
afterAll(() => { URL.createObjectURL = realCreateObjectURL; });
beforeEach(() => {
  Object.assign(srv, { sessions: ONE_SESSION, loggedIn: true, csrf: 'c1', login: () => json(500, { error: 'not set' }), sends: [] });
  parked.clear();
  localStorage.clear();
  vi.stubGlobal('fetch', vi.fn(async (p: string, init?: RequestInit) => serve(p, init)));
  vi.stubGlobal('caches', shareCache);
});
afterEach(async () => {
  await new Promise((r) => setTimeout(r, 0)); // let the page finish what it started
  vi.unstubAllGlobals();
  document.body.innerHTML = '';
});

describe('phone page: signing in (the password on every device)', () => {
  it('a file shared from Android while signed out waits through the password, then is ready to send', async () => {
    srv.loggedIn = false;
    share('report.pdf', 'application/pdf');
    openPage('/phone.html?shared=1');
    await vi.waitFor(() => expect($('waiting').textContent).toBe('📎 1 file waiting. Sign in to send it.'));
    expect($('login').hidden).toBe(false);
    expect($('main').hidden).toBe(true);
    expect(parked.size).toBe(1); // nothing is picked up, or lost, before the password
    srv.login = okLogin;
    signIn();
    await vi.waitFor(() => expect(msg()).toBe('Signed in. 1 file ready below: pick the session and send.'));
    expect($('main').hidden).toBe(false);
    expect($('shots').textContent).toContain('report.pdf');
    expect(parked.size).toBe(0);
    expect(location.search).toBe('');
    fireEvent.click($('addOnly'));
    await vi.waitFor(() => expect(msg()).toMatch(/^Added 1 file\(s\) to Claude's input line/));
    expect(srv.sends).toEqual([{ token: 'c1', names: ['report.pdf'], note: '', mode: 'box' }]);
  });

  it('a share left waiting is picked up the next time the page is open and signed in, even without ?shared', async () => {
    share('a.png', 'image/png');
    share('b.mp4', 'video/mp4');
    openPage('/phone.html');
    await vi.waitFor(() => expect($('shots').children).toHaveLength(2));
    expect(parked.size).toBe(0);
    expect($('sendNow').disabled).toBe(false);
  });

  it('says so plainly when a share brought no files (a link or some text: any file is taken, see serviceWorker.test.ts)', async () => {
    openPage('/phone.html?shared=0');
    await vi.waitFor(() => expect(msg()).toBe('Nothing was added: the share had no files.'));
  });

  it('shows the server\'s own words when sign-in is refused, and a plain message when CodeWorks can\'t be reached', async () => {
    srv.loggedIn = false;
    share('a.png', 'image/png');
    openPage('/phone.html?shared=1');
    await vi.waitFor(() => expect($('login').hidden).toBe(false));
    const tries: Array<[() => Response, string]> = [
      [() => json(403, { error: "This device can't sign in to CodeWorks." }), "This device can't sign in to CodeWorks. The 1 file waiting can only be sent from a device that may sign in."],
      [() => json(401, { error: 'Wrong password' }), 'Wrong password'],
      [() => json(429, { error: 'Too many failed attempts. Try again in 15 minutes.' }), 'Too many failed attempts. Try again in 15 minutes.'],
      [() => { throw new TypeError('Failed to fetch'); }, UNREACHABLE],
    ];
    for (const [answer, shown] of tries) {
      srv.login = answer;
      signIn();
      await vi.waitFor(() => expect(msg()).toBe(shown));
      await vi.waitFor(() => expect($('signIn').disabled).toBe(false));
    }
    expect($('main').hidden).toBe(true);
    expect(parked.size).toBe(1); // still waiting for a sign-in
  });

  it('signed out at Send: nothing is sent or lost, and after the password Send goes through', async () => {
    openPage();
    await vi.waitFor(() => expect(document.querySelector('.sess')).toBeTruthy());
    fireEvent.change($('file'), { target: { files: [new File(['x'], 'notes.txt', { type: 'text/plain' })] } });
    $('note').value = 'look at this';
    srv.loggedIn = false; // a day away
    fireEvent.click($('sendNow'));
    await vi.waitFor(() => expect(msg()).toBe('Not sent: you were signed out. Sign in, then press Send again. Your files and note are kept.'));
    expect($('login').hidden).toBe(false);
    expect($('waiting').textContent).toBe('📎 1 file waiting. Sign in to send it.');
    expect(srv.sends).toHaveLength(0);
    srv.login = okLogin;
    signIn();
    await vi.waitFor(() => expect(msg()).toBe('Signed in. 1 file ready below: pick the session and send.'));
    expect($('note').value).toBe('look at this');
    fireEvent.click($('sendNow'));
    await vi.waitFor(() => expect(srv.sends).toHaveLength(1));
    expect(srv.sends[0]).toEqual({ token: 'c1', names: ['notes.txt'], note: 'look at this', mode: 'send' });
  });

  it('a token made stale by signing in again elsewhere in this browser is re-read once', async () => {
    openPage();
    await vi.waitFor(() => expect(document.querySelector('.sess')).toBeTruthy());
    fireEvent.change($('file'), { target: { files: [new File(['x'], 'shot.png', { type: 'image/png' })] } });
    srv.csrf = 'c2'; // the cookie now belongs to a newer login
    fireEvent.click($('addOnly'));
    await vi.waitFor(() => expect(srv.sends).toHaveLength(1));
    expect(srv.sends[0].token).toBe('c2');
    await vi.waitFor(() => expect(msg()).toMatch(/^Added 1 file\(s\)/));
  });
});

describe('phone page: CodeWorks\' own test sessions (Future idea "Keep CodeWorks\' own test runs out of your way")', () => {
  const MINE = { id: 'm1', tmux: 'cw-shop-1', name: 'My work', project: 'shop', status: 'idle', lastEventAt: 1 };
  const E2E = { id: 'e1', tmux: 'cw-test-9', name: 'bypass home mv70phm7', project: 'test', status: 'needs_input', lastEventAt: 2, test: true };
  const names = () => [...document.querySelectorAll('.sess b')].map((b) => b.textContent);

  it('never offers a test session, even the newest one', async () => {
    srv.sessions = [E2E, MINE];
    openPage();
    await vi.waitFor(() => expect(document.querySelector('.sess')).toBeTruthy());
    expect(names()).toEqual(['My work']);
    expect(document.querySelector('.sess.on b')?.textContent).toBe('My work');
  });

  it('with only test sessions running, says none are running', async () => {
    srv.sessions = [E2E];
    openPage();
    await vi.waitFor(() => expect($('sessions').textContent).toBe('No sessions are running in CodeWorks. Start one on the PC first.'));
  });

  it('the test browser (cw-e2e) still sees them', async () => {
    localStorage.setItem('cw-e2e', '1');
    srv.sessions = [E2E, MINE];
    openPage();
    await vi.waitFor(() => expect(names()).toEqual(['bypass home mv70phm7', 'My work']));
  });
});
