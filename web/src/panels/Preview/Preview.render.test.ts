import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import { createElement } from 'react';
import { render, screen, fireEvent, cleanup, waitFor, act, within } from '@testing-library/react';
import type { CwEvent } from '../../lib/types';

// Needs React's dev build:  cd web && NODE_ENV=test npx vitest run src/panels/Preview/Preview.render.test.ts
const reactDevBuild = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env?.NODE_ENV !== 'production';

const calls: string[] = [];
let handler: (path: string) => unknown = () => ({});
vi.mock('../../lib/api', async (orig) => {
  const real = await orig<typeof import('../../lib/api')>();
  return { ...real, api: vi.fn(async (p: string) => { calls.push(p); return handler(p); }) };
});
// "Open in Browser window" goes through the Workbook page's ensureWindow, as the Pick button does.
const ensured: string[] = [];
vi.mock('../../win/pages/Workbook', () => ({ ensureWindow: (v: string) => ensured.push(v) }));

const { default: PreviewPanel } = await import('./index');
const { useApp } = await import('../../store/app');
const { refusal, RESERVED } = await import('./ports');
const { openLink } = await import('../../lib/links');
const { PROFILE } = await import('../../profile');
const { useWorkbook } = await import('../../win/workbook');

/**
 * What GET /api/preview/ports answers (server/src/services/localSites.ts webPorts), in order: this session's project's
 * web servers first, then the other projects', then those in no project; each detail says how it was found, listedAs why
 * it is listed. Nothing was sent to any of them.
 */
const RECOGNISED = 'recognised from its command line, nothing is sent to it until you open it';
const NOT_WEB = "not listed: CodeWorks doesn't recognise its program as a web server";
const WEB = { kind: 'dev', listedAs: 'recognised' } as const;
const FOUND = {
  project: 'test',
  ports: [
    { port: 5199, title: '5199 · test · Vite dev server', what: 'Vite dev server', detail: `Vite dev server run from /srv/www/test; ${RECOGNISED} · node /srv/www/test/node_modules/.bin/vite --port 5199`, project: 'test', own: true, ...WEB },
    { port: 8000, title: '8000 · drawkit · web app (uvicorn)', what: 'web app (uvicorn)', detail: `web app (uvicorn) run from /srv/www/drawkit/backend; ${RECOGNISED} · uvicorn app.main:app`, project: 'drawkit', ...WEB },
    { port: 9000, title: '9000 · Python http.server (in /tmp/x)', what: 'Python http.server (in /tmp/x)', detail: `Python http.server run from /tmp/x; ${RECOGNISED} · python3 -m http.server 9000`, ...WEB },
  ],
  // Listening and not listed: named only so a port Claude mentions can be.
  others: [
    { port: 3001, title: '3001 · test · node server.js', detail: NOT_WEB },
    { port: 53682, title: '53682 · rclone (in /home/u)', detail: NOT_WEB },
  ],
  // 5432: a database, which Preview never lists (the server hides it), listening all the same; 9229: CodeWorks itself.
  listening: [3001, 5199, 5432, 8000, 9000, 9229, 53682],
};
/** FOUND with these sockets on its listed ports (WebPort.socket: the same value, the same running program). */
const withSockets = (sockets: Record<number, string>) => ({ ...FOUND, ports: FOUND.ports.map((p) => (sockets[p.port] ? { ...p, socket: sockets[p.port] } : p)) });
const bash = (id: number, stdout: string, session = 'S1'): CwEvent => ({ id, ts: id, session_id: session, project: 'test', agent: 'main', kind: 'post_tool_use', summary: '', payload: { tool_name: 'Bash', tool_response: { stdout } } });
const show = (params: Record<string, unknown> = { session: 'S1' }) => render(createElement(PreviewPanel, { params }));
const options = () => Array.from((screen.getByTestId('preview-detected') as HTMLSelectElement).options).map((o) => o.textContent);
/** The Detected ports entry for this port, if listed. */
const entry = (port: number) => Array.from((screen.getByTestId('preview-detected') as HTMLSelectElement).options).find((o) => o.value === String(port));
const frameSrc = (port: number, to = '/') => `http://${location.hostname}:7602/__cw/port/${port}?to=${encodeURIComponent(to)}`;
const portsCalls = () => calls.filter((c) => c.startsWith('/api/preview/ports')).length;
const box = (id: 'preview-port' | 'preview-path') => (screen.getByTestId(id) as HTMLInputElement).value;
const answering = (found: unknown) => { handler = (p) => (p.startsWith('/api/preview/ports') ? found : p === '/api/preview/config' ? { previewPort: 7602 } : {}); };
/**
 * The last page any Preview window showed (localStorage 'cw-preview'), and the window that opened it (`win`): only that
 * window reopens its own last page by itself; every other window only fills its boxes with this.
 */
const rememberAny = (port: string, path = '/', win?: string) => localStorage.setItem('cw-preview', JSON.stringify({ port, path, ...(win ? { win } : {}) }));
const lastAny = () => JSON.parse(localStorage.getItem('cw-preview') ?? 'null') as unknown;
/** What a window showed last, as it keeps it (sessionStorage 'cw-preview:<window id>'). */
const shownBy = (win: string) => JSON.parse(sessionStorage.getItem(`cw-preview:${win}`) ?? 'null') as unknown;
const keepShown = (win: string, shown: Record<string, unknown>) => sessionStorage.setItem(`cw-preview:${win}`, JSON.stringify(shown));

beforeEach(() => {
  calls.length = 0; ensured.length = 0;
  answering(FOUND);
  try {
    localStorage.removeItem('cw-preview'); sessionStorage.clear();
    for (const k of Object.keys(localStorage)) if (k.startsWith('cw-preview-project:')) localStorage.removeItem(k); // each project's last page
  } catch { /* none */ }
  useApp.setState({ events: [] });
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); });

describe('Preview: which ports it refuses, and why', () => {
  it('says why in plain words; 8000 (DrawKit) is allowed now', () => {
    expect(refusal('8000')).toBeNull();
    expect(RESERVED(8000)).toBe(false);
    expect(refusal('5173')).toBeNull();
    expect(refusal('80')).toMatch(/^Port 80 is Apache's/);
    expect(refusal('631')).toMatch(/^Port 631 is below 1024/);
    expect(refusal('7650')).toBe("Port 7650 is CodeWorks' own (7600-7699): CodeWorks can't show itself in Preview.");
    expect(refusal('3306')).toBe('Port 3306 is MariaDB, the database, a service Preview never connects to.');
    if (PROFILE.previewDeniedPorts.some(([p]) => p === 18789)) expect(refusal('18789')).toMatch(/OpenClaw's gateway/); // the profile's own ports
    expect(refusal('22')).toMatch(/below 1024/);
    expect(refusal('70000')).toMatch(/up to 65535/);
    expect(refusal('')).toMatch(/^Type a port number first/);
  });
});

describe.skipIf(!reactDevBuild)('Preview window', () => {
  it('empty: says what Preview is for, what Detected ports lists, that nothing is sent until you open it, and that port 80 sites open in the Browser window', async () => {
    show();
    const empty = screen.getByTestId('preview-empty');
    expect(empty.textContent).toContain('Preview shows a web app running on this server on a port from 1024 up');
    expect(empty.textContent).toContain('a dev server Claude starts');
    expect(empty.textContent).toContain(PROFILE.previewExampleApp); // the edition's own example (a home app, or a plain one)
    expect(empty.textContent).toContain('The Apache sites on port 80 open in the Browser window');
    // What Detected ports lists: recognised web servers by project (this session's first), Apache's sites, named ports,
    // the ports Claude mentioned.
    expect(empty.textContent).toContain("Detected ports lists the web servers CodeWorks recognises from their program (Vite, uvicorn, php -S and the like), named by project with this session's project first; Apache's sites; the ports you named with ✎ Name; and the ports Claude mentioned in this session.");
    expect(empty.textContent).toContain('CodeWorks sends nothing to a program until you open it. Picking a port Claude mentioned opens the address Claude gave if it is a web server CodeWorks recognises or an Apache site; otherwise (a port listed only because you named it, or not listed at all) it only puts that address in the boxes, and Go opens it.');
    // What isn't listed, and how to get it there.
    expect(empty.textContent).toContain("A server it doesn't recognise (a node server.js, a test copy of CodeWorks) shows there once you name its port or Claude mentions it, and typing a port always works.");
    expect(empty.textContent).not.toMatch(/checks|checked|asked/);
    expect(screen.queryByTestId('preview-waiting')).toBeNull(); // nothing in the boxes: nothing to say about them
    fireEvent.click(screen.getByTestId('preview-open-browser'));
    await waitFor(() => expect(ensured).toEqual(['browser']));
  });

  it("lists the server's ports in its order, then the ports Claude mentioned: named when they listen, or not running", async () => {
    act(() => {
      useApp.setState({ events: [
        bash(1, 'VITE ready at http://localhost:5199/ and an API on http://127.0.0.1:3001'), bash(2, 'try http://localhost:4321/'),
        bash(3, 'Waiting for code: open http://127.0.0.1:53682/auth?state=x'), bash(4, 'also http://localhost:5432/, http://localhost:9229/ and http://localhost:7650/'),
      ] });
    });
    show();
    await waitFor(() => expect(options()).toEqual([
      'Detected ports…',
      '5199 · test · Vite dev server · mentioned by Claude', // listed, and mentioned: it stays in its place and says so
      '8000 · drawkit · web app (uvicorn)',
      '9000 · Python http.server (in /tmp/x)',
      '3001 · test · node server.js · mentioned by Claude',
      '4321 · mentioned by Claude, not running',
      '53682 · rclone (in /home/u) · mentioned by Claude',
    ]));
    // 5432 (a database) and 9229 (CodeWorks itself) listen but are never named: they stay out; 7650 is CodeWorks' own.
    expect(calls).toContain('/api/preview/ports?session=S1'); // the session's project comes first
    const opt = (port: number) => Array.from((screen.getByTestId('preview-detected') as HTMLSelectElement).options).find((o) => o.value === String(port))!;
    // Pointing at an entry says how it was found, or why it isn't listed by itself, and the address Claude gave.
    expect(opt(5199).title).toBe(`${FOUND.ports[0].detail} · Claude mentioned http://localhost:5199/`);
    expect(opt(8000).title).toBe(FOUND.ports[1].detail);
    expect(opt(3001).title).toBe(`${NOT_WEB} · Claude mentioned http://localhost:3001/`);
    expect(opt(53682).title).toBe(`${NOT_WEB} · Claude mentioned http://localhost:53682/auth?state=x`);
    expect(opt(4321).title).toBe('Claude mentioned http://localhost:4321/; nothing is running on port 4321');
  });

  it("only this session's mentions count, and a mentioned port that listens but is never named (a database) stays out", async () => {
    act(() => {
      useApp.setState({ events: [
        bash(1, 'Storybook at http://localhost:6006/ and the API on http://127.0.0.1:3001/', 'S2'), // another session's
        bash(2, 'postgres://u@localhost:5432/app and http://localhost:4321/'),
      ] });
    });
    show();
    await waitFor(() => expect(options()).toEqual([
      'Detected ports…',
      '5199 · test · Vite dev server',
      '8000 · drawkit · web app (uvicorn)',
      '9000 · Python http.server (in /tmp/x)',
      '4321 · mentioned by Claude, not running',
    ]));
    // 6006 and 3001 were mentioned by session S2 only; 5432 listens (a database Preview doesn't list): not "not running".
    expect(options().some((o) => /^(6006|3001|5432) /.test(o ?? ''))).toBe(false);
  });

  it('choosing a listed entry opens it at once', async () => {
    show();
    await waitFor(() => expect(options()).toContain('8000 · drawkit · web app (uvicorn)'));
    fireEvent.change(screen.getByTestId('preview-detected'), { target: { value: '8000' } });
    expect((await screen.findByTestId('preview-frame')).getAttribute('src')).toBe(frameSrc(8000));
    expect(screen.queryByTestId('preview-mentioned')).toBeNull();
  });

  it("choosing a port Claude mentioned that isn't listed puts the exact address Claude gave in the boxes, says why it didn't open, and only Go opens it", async () => {
    act(() => { useApp.setState({ events: [bash(1, 'Waiting for code: open http://127.0.0.1:53682/auth?state=x, or see http://localhost:4321/docs.')] }); });
    show();
    await waitFor(() => expect(options()).toContain('53682 · rclone (in /home/u) · mentioned by Claude'));
    // A page is showing: picking a mentioned port leaves it there.
    fireEvent.change(screen.getByTestId('preview-detected'), { target: { value: '8000' } });
    await waitFor(() => expect(screen.getByTestId('preview-frame').getAttribute('src')).toBe(frameSrc(8000)));
    fireEvent.change(screen.getByTestId('preview-detected'), { target: { value: '53682' } });
    expect(box('preview-port')).toBe('53682');
    expect(box('preview-path')).toBe('/auth?state=x'); // rclone's sign-in page quits on a request for "/"
    expect(screen.getByTestId('preview-mentioned').textContent).toBe(
      "Claude mentioned http://localhost:53682/auth?state=x. Detected ports doesn't list port 53682 (CodeWorks doesn't recognise its program as a web server), so picking it only puts that address in the boxes: if it is a one-time sign-in page, the first request uses it up. Press Go to open it.",
    );
    await act(async () => { await new Promise((r) => setTimeout(r, 20)); });
    expect(screen.getByTestId('preview-frame').getAttribute('src')).toBe(frameSrc(8000)); // nothing opened
    fireEvent.click(screen.getByTestId('preview-go'));
    await waitFor(() => expect(screen.getByTestId('preview-frame').getAttribute('src')).toBe(frameSrc(53682, '/auth?state=x')));
    expect(screen.queryByTestId('preview-mentioned')).toBeNull();
    // Not running: the same, and the note says nothing runs there yet.
    fireEvent.change(screen.getByTestId('preview-detected'), { target: { value: '4321' } });
    expect([box('preview-port'), box('preview-path')]).toEqual(['4321', '/docs']);
    expect(screen.getByTestId('preview-mentioned').textContent).toBe('Claude mentioned http://localhost:4321/docs, where nothing is running yet. Press Go to open it once it is.');
    expect(screen.getByTestId('preview-frame').getAttribute('src')).toBe(frameSrc(53682, '/auth?state=x'));
    // Typing goes on from there: the note goes.
    fireEvent.change(screen.getByTestId('preview-path'), { target: { value: '/' } });
    expect(screen.queryByTestId('preview-mentioned')).toBeNull();
  });

  it("a port Claude mentioned that is listed only because the owner named it is treated like one not listed: Claude's address goes in the boxes, nothing opens, and Go opens exactly that address", async () => {
    // rclone's Google Drive sign-in on 53682, whose port the owner named: it quits on a request for "/" and keeps waiting on
    // /auth?state=…, the address Claude gave.
    const why = "CodeWorks doesn't recognise its program as a web server";
    const named = {
      port: 53682, title: '53682 · Drive sign-in', what: 'Drive sign-in', kind: 'dev', listedAs: 'named', notListed: why, socket: 'b:53',
      detail: `listed because you named its port (${why}) · rclone authorize drive (in /home/u)`,
    };
    answering({ ...FOUND, ports: [...FOUND.ports, named], others: FOUND.others.filter((o) => o.port !== 53682) });
    act(() => { useApp.setState({ events: [bash(1, 'Waiting for code: open http://127.0.0.1:53682/auth?state=abc in your browser')] }); });
    show({ session: 'S1', win: 'W1' });
    await waitFor(() => expect(entry(53682)).toBeDefined());
    // Picked: nothing opens (no request for "/", nor for Claude's address), and Claude's address goes in the boxes.
    fireEvent.change(screen.getByTestId('preview-detected'), { target: { value: '53682' } });
    await act(async () => { await new Promise((r) => setTimeout(r, 20)); });
    expect(screen.queryByTestId('preview-frame')).toBeNull();
    expect([box('preview-port'), box('preview-path')]).toEqual(['53682', '/auth?state=abc']);
    expect(screen.getByTestId('preview-mentioned').textContent).toBe(
      "Claude mentioned http://localhost:53682/auth?state=abc. Detected ports lists port 53682 only because you named it (CodeWorks doesn't recognise its program as a web server), so picking it only puts that address in the boxes: if it is a one-time sign-in page, the first request uses it up. Press Go to open it.",
    );
    // The entry says Claude mentioned it; pointing at it says why it is listed and the address Claude gave.
    expect(entry(53682)!.textContent).toBe('53682 · Drive sign-in · mentioned by Claude');
    expect(entry(53682)!.title).toBe(`${named.detail} · Claude mentioned http://localhost:53682/auth?state=abc`);
    fireEvent.click(screen.getByTestId('preview-go'));
    expect((await screen.findByTestId('preview-frame')).getAttribute('src')).toBe(frameSrc(53682, '/auth?state=abc'));
    expect(screen.queryByTestId('preview-mentioned')).toBeNull();
  });

  it("a port Claude mentioned that is a web server CodeWorks recognises, or an Apache site, opens the exact address Claude gave when picked, not the Path box", async () => {
    const site = {
      port: 8090, title: '8090 · test · Apache site', what: 'Apache site', kind: 'apache', listedAs: 'apache', project: 'test', own: true, socket: 'b:90',
      detail: 'an Apache site, listed from its config · test.conf: test.localhost → /srv/www/test/public',
    };
    answering({ ...FOUND, ports: [...FOUND.ports, site] });
    act(() => { useApp.setState({ events: [bash(1, 'The admin page is at http://localhost:5199/admin, and the docs at http://localhost:8090/docs/?page=2.')] }); });
    show({ session: 'S1', win: 'W1' });
    await waitFor(() => expect(entry(8090)).toBeDefined());
    // The Path box holds something else: picking opens Claude's address all the same, at once.
    fireEvent.change(screen.getByTestId('preview-path'), { target: { value: '/other' } });
    fireEvent.change(screen.getByTestId('preview-detected'), { target: { value: '5199' } });
    expect((await screen.findByTestId('preview-frame')).getAttribute('src')).toBe(frameSrc(5199, '/admin'));
    expect([box('preview-port'), box('preview-path')]).toEqual(['5199', '/admin']);
    expect(screen.queryByTestId('preview-mentioned')).toBeNull();
    fireEvent.change(screen.getByTestId('preview-detected'), { target: { value: '8090' } });
    await waitFor(() => expect(screen.getByTestId('preview-frame').getAttribute('src')).toBe(frameSrc(8090, '/docs/?page=2')));
    expect([box('preview-port'), box('preview-path')]).toEqual(['8090', '/docs/?page=2']);
    // An entry Claude didn't mention opens at the Path box, as before.
    fireEvent.change(screen.getByTestId('preview-path'), { target: { value: '/health' } });
    fireEvent.change(screen.getByTestId('preview-detected'), { target: { value: '8000' } });
    await waitFor(() => expect(screen.getByTestId('preview-frame').getAttribute('src')).toBe(frameSrc(8000, '/health')));
    // Each entry Claude mentioned says so, in its place in the server's order; pointing at one gives Claude's address.
    expect(options()).toEqual([
      'Detected ports…',
      '5199 · test · Vite dev server · mentioned by Claude',
      '8000 · drawkit · web app (uvicorn)',
      '9000 · Python http.server (in /tmp/x)',
      '8090 · test · Apache site · mentioned by Claude',
    ]);
    expect(entry(8090)!.title).toBe(`${site.detail} · Claude mentioned http://localhost:8090/docs/?page=2`);
  });

  it('with nothing found the list says so', async () => {
    // (An answer without `others`, as a server from before it gives, is read as none.)
    handler = (p) => (p.startsWith('/api/preview/ports') ? { project: null, ports: [], listening: [] } : {});
    show();
    await waitFor(() => expect(calls.some((c) => c.startsWith('/api/preview/ports'))).toBe(true));
    expect(options()).toEqual(['No web pages detected']);
  });

  it('a refused port says why and offers the Browser window for port 80 sites', async () => {
    show();
    const port = screen.getByTestId('preview-port');
    fireEvent.change(port, { target: { value: '80' } });
    fireEvent.click(screen.getByTestId('preview-go'));
    const msg = await screen.findByTestId('preview-refused');
    expect(msg.textContent).toContain("Port 80 is Apache's");
    expect(msg.textContent).toContain('The Apache sites on port 80 open in the Browser window.');
    fireEvent.click(screen.getByTestId('preview-refused-browser'));
    await waitFor(() => expect(ensured).toEqual(['browser']));
    expect(screen.queryByTestId('preview-frame')).toBeNull();

    fireEvent.change(port, { target: { value: '7650' } });
    expect(screen.queryByTestId('preview-refused')).toBeNull(); // a new port: the old reason goes
    fireEvent.keyDown(port, { key: 'Enter' });
    expect((await screen.findByTestId('preview-refused')).textContent).toContain("CodeWorks' own (7600-7699)");
    fireEvent.change(port, { target: { value: '3306' } });
    fireEvent.click(screen.getByTestId('preview-go'));
    expect((await screen.findByTestId('preview-refused')).textContent).toContain('MariaDB, the database, a service Preview never connects to');
  });

  it('port 8000 opens', async () => {
    show();
    fireEvent.change(screen.getByTestId('preview-port'), { target: { value: '8000' } });
    fireEvent.click(screen.getByTestId('preview-go'));
    const frame = await screen.findByTestId('preview-frame');
    expect(frame.getAttribute('src')).toBe(frameSrc(8000));
    expect(screen.queryByTestId('preview-refused')).toBeNull();
  });
});

describe.skipIf(!reactDevBuild)('Preview window: a page it showed comes back only in that window, only while the same program holds its port', () => {
  /** Hold GET /api/preview/ports until the test answers it. */
  const holdPorts = () => {
    const answers: Array<(v: unknown) => void> = [];
    handler = (p) => (p.startsWith('/api/preview/ports') ? new Promise((r) => { answers.push(r); }) : p === '/api/preview/config' ? { previewPort: 7602 } : {});
    return (v: unknown) => act(async () => { for (const r of answers.splice(0)) r(v); });
  };
  /** Let the window's first requests go out and their answers come back. */
  const settle = async () => {
    await waitFor(() => expect(calls).toContain('/api/preview/config'));
    await act(async () => { await new Promise((r) => setTimeout(r, 20)); });
  };
  /** A later scan (the window rescans on focus and every 10 s), answered with `found`. */
  const rescan = async (found: unknown) => {
    answering(found);
    const before = portsCalls();
    fireEvent.focus(screen.getByTestId('preview-detected'));
    await waitFor(() => expect(portsCalls()).toBe(before + 1));
    await act(async () => { await new Promise((r) => setTimeout(r, 20)); });
  };
  const WAITING = 'Port 5199 (/app) is in the port box: press Go to open it.';

  it('a page the owner opens is kept with the socket listed on its port, and comes back with the window (a worksheet switch) while that socket holds it', async () => {
    answering(withSockets({ 5199: 'b:1', 8000: 'b:8' }));
    show({ session: 'S1', win: 'W1' });
    await waitFor(() => expect(options()).toContain('5199 · test · Vite dev server'));
    fireEvent.change(screen.getByTestId('preview-path'), { target: { value: '/app' } });
    fireEvent.change(screen.getByTestId('preview-detected'), { target: { value: '5199' } });
    expect((await screen.findByTestId('preview-frame')).getAttribute('src')).toBe(frameSrc(5199, '/app'));
    expect(shownBy('W1')).toEqual({ port: 5199, path: '/app', socket: 'b:1' });
    expect(lastAny()).toEqual({ port: '5199', path: '/app', win: 'W1' }); // the window the owner last opened a page in
    cleanup(); // the worksheet switch: the window unmounts
    const answer = holdPorts();
    show({ session: 'S1', win: 'W1' });
    expect([box('preview-port'), box('preview-path')]).toEqual(['5199', '/app']);
    await settle();
    expect(screen.queryByTestId('preview-frame')).toBeNull(); // nothing is opened before the answer says the same program is there
    expect(screen.queryByTestId('preview-waiting')).toBeNull(); // nor is it said to wait yet
    await answer(withSockets({ 5199: 'b:1' }));
    expect((await screen.findByTestId('preview-frame')).getAttribute('src')).toBe(frameSrc(5199, '/app'));
    // Reload is the owner's own request to what holds the port now: the page is kept with that program's socket.
    await rescan(withSockets({ 5199: 'b:2' }));
    fireEvent.click(screen.getByTestId('preview-reload'));
    expect(shownBy('W1')).toEqual({ port: 5199, path: '/app', socket: 'b:2' });
  });

  it('another program holds the port now (another socket), or its port is no longer listed: the page waits in the boxes, the window says so, and Go opens it', async () => {
    const gone = { ...FOUND, ports: FOUND.ports.filter((p) => p.port !== 5199), others: [...FOUND.others, { port: 5199, title: '5199 · test · python3', detail: NOT_WEB }] };
    for (const [why, found] of [['another socket', withSockets({ 5199: 'b:2' })], ['not listed', gone], ['listed without a socket', FOUND]] as const) {
      keepShown('W1', { port: 5199, path: '/app', socket: 'b:1' });
      rememberAny('5199', '/app', 'W1'); // W1 is the window the owner last opened a page in: only the socket keeps it closed
      answering(found);
      show({ session: 'S1', win: 'W1' });
      await waitFor(() => expect(portsCalls()).toBeGreaterThan(0));
      await settle();
      expect(screen.queryByTestId('preview-frame'), why).toBeNull();
      expect([box('preview-port'), box('preview-path')], why).toEqual(['5199', '/app']);
      expect(screen.getByTestId('preview-waiting').textContent, why).toContain(WAITING);
      // A later scan with the program it showed back doesn't open it: decided on the first answer only.
      await rescan(withSockets({ 5199: 'b:1' }));
      expect(screen.queryByTestId('preview-frame'), why).toBeNull();
      fireEvent.click(screen.getByTestId('preview-go'));
      expect((await screen.findByTestId('preview-frame')).getAttribute('src'), why).toBe(frameSrc(5199, '/app'));
      expect(screen.queryByTestId('preview-waiting')).toBeNull();
      cleanup(); sessionStorage.clear(); calls.length = 0;
    }
  });

  it("another window never opens it (another session's, a new one, or a panel without a window id): in no project, it only fills the boxes with the last page shown", async () => {
    // Window W1 showed 5199, the last page opened; it is listed with the very same program on it. The other windows'
    // sessions are in no project (a folder session, say): their boxes take the last page any window showed.
    keepShown('W1', { port: 5199, path: '/app', socket: 'b:1' });
    rememberAny('5199', '/app', 'W1');
    const noProject = { ...withSockets({ 5199: 'b:1' }), project: null, projectPath: null };
    for (const params of [{ session: 'S2', win: 'W2' }, { session: 'S1', win: 'W3' }, { session: 'S1' }]) {
      answering(noProject);
      show(params);
      await waitFor(() => expect(portsCalls()).toBeGreaterThan(0));
      await settle();
      expect([box('preview-port'), box('preview-path')]).toEqual(['5199', '/app']);
      expect(screen.getByTestId('preview-waiting').textContent).toContain(WAITING);
      expect(screen.getByTestId('preview-waiting').textContent).not.toContain('for this project');
      await rescan(noProject);
      expect(screen.queryByTestId('preview-frame'), JSON.stringify(params)).toBeNull();
      cleanup(); calls.length = 0;
    }
  });

  it('a page opened while its port was not listed is kept without a socket, and never comes back by itself, even once listed', async () => {
    show({ session: 'S1', win: 'W1' });
    await waitFor(() => expect(portsCalls()).toBeGreaterThan(0));
    fireEvent.change(screen.getByTestId('preview-port'), { target: { value: '3001' } }); // node server.js: in `others`
    fireEvent.click(screen.getByTestId('preview-go'));
    expect((await screen.findByTestId('preview-frame')).getAttribute('src')).toBe(frameSrc(3001));
    expect(shownBy('W1')).toEqual({ port: 3001, path: '/' });
    cleanup();
    // Named since (✎ Name): listed now, with a socket. Still not reopened: nobody knows it is the program the owner opened.
    answering({ ...FOUND, ports: [...FOUND.ports, { port: 3001, title: '3001 · test · API', what: 'API', detail: '', project: 'test', own: true, socket: 'b:3' }], others: [] });
    show({ session: 'S1', win: 'W1' });
    await settle();
    expect(screen.queryByTestId('preview-frame')).toBeNull();
    expect(box('preview-port')).toBe('3001');
    expect(screen.getByTestId('preview-waiting').textContent).toContain('Port 3001 is in the port box: press Go to open it.');
  });

  it('what the owner does first wins: typing a port, or a path, before the answer keeps the page closed', async () => {
    for (const [id, value] of [['preview-port', '8000'], ['preview-path', '/other']] as const) {
      keepShown('W1', { port: 5199, path: '/app', socket: 'b:1' });
      rememberAny('5199', '/app', 'W1');
      const answer = holdPorts();
      show({ session: 'S1', win: 'W1' });
      await settle();
      fireEvent.change(screen.getByTestId(id), { target: { value } });
      await answer(withSockets({ 5199: 'b:1' }));
      await act(async () => { await new Promise((r) => setTimeout(r, 20)); });
      expect(screen.queryByTestId('preview-frame'), id).toBeNull();
      expect(box(id)).toBe(value);
      cleanup(); sessionStorage.clear(); calls.length = 0;
    }
  });

  it('a page asked for (a terminal link: params.port) opens at once, without waiting for the list', async () => {
    keepShown('W1', { port: 5199, path: '/app', socket: 'b:1' });
    holdPorts(); // the list never comes
    show({ session: 'S1', win: 'W1', port: 9000, path: '/docs' });
    expect((await screen.findByTestId('preview-frame')).getAttribute('src')).toBe(frameSrc(9000, '/docs'));
    expect([box('preview-port'), box('preview-path')]).toEqual(['9000', '/docs']);
  });

  it('a page asked for with the window opens through the preview too: it is kept as the last page opened, in that window', async () => {
    // Before: the page any window opened last, and its window, stayed W2's while the preview's cookie moved to 9000.
    keepShown('W1', { port: 5199, path: '/app', socket: 'b:1' });
    rememberAny('8000', '/', 'W2');
    holdPorts(); // the list never comes: nothing says what holds 9000, so it is kept without a socket
    show({ session: 'S1', win: 'W1', port: 9000, path: '/docs' });
    expect((await screen.findByTestId('preview-frame')).getAttribute('src')).toBe(frameSrc(9000, '/docs'));
    expect(lastAny()).toEqual({ port: '9000', path: '/docs', win: 'W1' });
    expect(shownBy('W1')).toEqual({ port: 9000, path: '/docs' });
  });

  it('a first Detected ports request that fails counts as an answer that does not list the page: it waits in the boxes, and a later scan never opens it', async () => {
    keepShown('W1', { port: 5199, path: '/app', socket: 'b:1' });
    rememberAny('5199', '/app', 'W1');
    // CodeWorks restarting, a blip: the first request fails; the next answers with the very same program on 5199.
    handler = (p) => (p.startsWith('/api/preview/ports') ? Promise.reject(new Error('Bad Gateway')) : p === '/api/preview/config' ? { previewPort: 7602 } : {});
    show({ session: 'S1', win: 'W1' });
    await waitFor(() => expect(portsCalls()).toBeGreaterThan(0));
    await settle();
    expect(screen.queryByTestId('preview-frame')).toBeNull();
    expect(screen.getByTestId('preview-waiting').textContent).toContain(WAITING);
    await rescan(withSockets({ 5199: 'b:1' }));
    expect(screen.queryByTestId('preview-frame')).toBeNull();
    expect(screen.getByTestId('preview-waiting').textContent).toContain(WAITING);
  });

  it("a window whose own page isn't the last page opened in it (another browser tab's copy, or a screen it was moved back from) reopens nothing", async () => {
    // W1's own page here is 5199 (/app), with the very socket listed on it; but the last page opened, in W1, is 8000:
    // W1 was moved to another screen (its id goes with it; its own page stays in this tab) and 8000 opened there, or
    // this tab is a copy of one where it was. Reopening 5199 would pull the preview's cookie away from 8000.
    keepShown('W1', { port: 5199, path: '/app', socket: 'b:1' });
    rememberAny('8000', '/', 'W1');
    const answer = holdPorts();
    show({ session: 'S1', win: 'W1' });
    expect([box('preview-port'), box('preview-path')]).toEqual(['5199', '/app']);
    expect(screen.getByTestId('preview-waiting').textContent).toContain(WAITING); // said at once: it won't reopen
    await settle();
    await answer(withSockets({ 5199: 'b:1', 8000: 'b:8' }));
    await act(async () => { await new Promise((r) => setTimeout(r, 20)); });
    expect(screen.queryByTestId('preview-frame')).toBeNull();
    // The same, when the last page opened in W1 has the same port but another path.
    cleanup(); calls.length = 0;
    rememberAny('5199', '/other', 'W1');
    answering(withSockets({ 5199: 'b:1' }));
    show({ session: 'S1', win: 'W1' });
    await waitFor(() => expect(portsCalls()).toBeGreaterThan(0));
    await settle();
    expect(screen.queryByTestId('preview-frame')).toBeNull();
    expect(screen.getByTestId('preview-waiting').textContent).toContain(WAITING);
  });

  /** Two Preview windows of one worksheet, W1 and W2, shown together (a worksheet switch, a reload of CodeWorks). */
  const showTwo = () => {
    const at = (win: string) => within(render(createElement(PreviewPanel, { params: { session: 'S1', win } })).container);
    return { W1: at('W1'), W2: at('W2') };
  };
  const frames = () => document.querySelectorAll('[data-testid="preview-frame"]').length;

  it('two windows remembering different ports open at most one page: only the window the owner last opened a page in reopens its own (a browser shows one preview port at a time)', async () => {
    const pages = { W1: { port: 5199, path: '/app', socket: 'b:1' }, W2: { port: 8000, path: '/', socket: 'b:8' } };
    // Each window's own page is listed with the very same program on it: the socket alone would reopen both.
    for (const last of ['W2', 'W1', null] as const) {
      keepShown('W1', pages.W1); keepShown('W2', pages.W2);
      if (last) rememberAny(String(pages[last].port), pages[last].path, last);
      else rememberAny('8000', '/'); // kept before windows were named with it: no window is the last one
      const answer = holdPorts();
      const w = showTwo();
      const waitingAtOnce = (['W1', 'W2'] as const).map((id) => !!w[id].queryByTestId('preview-waiting'));
      await settle();
      await answer(withSockets({ 5199: 'b:1', 8000: 'b:8' }));
      await act(async () => { await new Promise((r) => setTimeout(r, 20)); });
      expect(frames(), String(last)).toBe(last ? 1 : 0);
      // Before the list answered, a window that isn't the last one said at once that its page waits for Go; the last one
      // waited for the answer to decide.
      expect(waitingAtOnce, `before the answer, last ${last}`).toEqual((['W1', 'W2'] as const).map((id) => id !== last));
      for (const id of ['W1', 'W2'] as const) {
        const own = pages[id];
        expect([(w[id].getByTestId('preview-port') as HTMLInputElement).value, (w[id].getByTestId('preview-path') as HTMLInputElement).value]).toEqual([String(own.port), own.path]);
        if (id === last) expect(w[id].getByTestId('preview-frame').getAttribute('src')).toBe(frameSrc(own.port, own.path));
        else {
          expect(w[id].queryByTestId('preview-frame'), `${id}, last ${last}`).toBeNull();
          expect(w[id].getByTestId('preview-waiting').textContent).toContain(`Port ${own.port}${own.path === '/' ? '' : ` (${own.path})`} is in the port box: press Go to open it.`);
        }
      }
      // A later scan doesn't open the waiting one either.
      answering(withSockets({ 5199: 'b:1', 8000: 'b:8' }));
      fireEvent.focus(w.W1.getByTestId('preview-detected'));
      fireEvent.focus(w.W2.getByTestId('preview-detected'));
      await act(async () => { await new Promise((r) => setTimeout(r, 20)); });
      expect(frames(), String(last)).toBe(last ? 1 : 0);
      cleanup(); sessionStorage.clear(); localStorage.removeItem('cw-preview'); calls.length = 0;
    }
  });

  it("opening a page (Go, a pick, Reload) keeps this window's id with the last page shown, so only that window reopens its own next time", async () => {
    answering(withSockets({ 5199: 'b:1', 8000: 'b:8' }));
    const w = showTwo();
    for (const id of ['W1', 'W2'] as const) await waitFor(() => expect(w[id].getByTestId('preview-detected').textContent).toContain('8000 · drawkit · web app (uvicorn)'));
    fireEvent.change(w.W1.getByTestId('preview-port'), { target: { value: '5199' } });
    fireEvent.click(w.W1.getByTestId('preview-go'));
    expect(lastAny()).toEqual({ port: '5199', path: '/', win: 'W1' });
    fireEvent.change(w.W2.getByTestId('preview-detected'), { target: { value: '8000' } });
    expect(lastAny()).toEqual({ port: '8000', path: '/', win: 'W2' });
    fireEvent.click(w.W1.getByTestId('preview-reload'));
    expect(lastAny()).toEqual({ port: '5199', path: '/', win: 'W1' });
    expect([shownBy('W1'), shownBy('W2')]).toEqual([{ port: 5199, path: '/', socket: 'b:1' }, { port: 8000, path: '/', socket: 'b:8' }]);
    cleanup(); calls.length = 0;
    // Both come back: W1, where a page was opened last, reopens its own; W2 waits with its own in the boxes.
    const again = showTwo();
    await waitFor(() => expect(again.W1.getByTestId('preview-frame').getAttribute('src')).toBe(frameSrc(5199)));
    await act(async () => { await new Promise((r) => setTimeout(r, 20)); });
    expect(again.W2.queryByTestId('preview-frame')).toBeNull();
    expect((again.W2.getByTestId('preview-port') as HTMLInputElement).value).toBe('8000');
    cleanup(); calls.length = 0;
    // A page opened in a Preview panel without a window id: no window is the last one, so none reopens by itself.
    show({ session: 'S1' });
    fireEvent.change(screen.getByTestId('preview-port'), { target: { value: '9000' } });
    fireEvent.click(screen.getByTestId('preview-go'));
    expect(lastAny()).toEqual({ port: '9000', path: '/' });
    cleanup(); calls.length = 0;
    showTwo();
    await waitFor(() => expect(portsCalls()).toBeGreaterThanOrEqual(2));
    await settle();
    expect(frames()).toBe(0);
  });

  it('a window that comes back reopens nothing once the owner has opened a page in another window before its first answer', async () => {
    keepShown('W1', { port: 5199, path: '/app', socket: 'b:1' });
    rememberAny('5199', '/app', 'W1'); // W1 is the last window a page was opened in, as both windows come back
    const answer = holdPorts();
    const w = showTwo();
    await settle();
    // Before the list answers, the owner opens 8000 in W2 (typed: the list is still empty).
    fireEvent.change(w.W2.getByTestId('preview-port'), { target: { value: '8000' } });
    fireEvent.change(w.W2.getByTestId('preview-path'), { target: { value: '/' } });
    fireEvent.click(w.W2.getByTestId('preview-go'));
    expect(lastAny()).toEqual({ port: '8000', path: '/', win: 'W2' });
    await answer(withSockets({ 5199: 'b:1', 8000: 'b:8' })); // W1's own page, with the very socket it had
    await act(async () => { await new Promise((r) => setTimeout(r, 20)); });
    expect(frames()).toBe(1);
    expect(w.W2.getByTestId('preview-frame').getAttribute('src')).toBe(frameSrc(8000));
    expect(w.W1.queryByTestId('preview-frame')).toBeNull();
    expect(w.W1.getByTestId('preview-waiting').textContent).toContain('Port 5199 (/app) is in the port box: press Go to open it.');
  });

  it("Open in new window opens the page through the preview too: it keeps the window's id with the last page shown", async () => {
    const opened: unknown[] = [];
    vi.spyOn(window, 'open').mockImplementation((url?: string | URL) => { opened.push(url); return null; });
    answering(withSockets({ 5199: 'b:1', 8000: 'b:8' }));
    const w = showTwo();
    for (const id of ['W1', 'W2'] as const) await waitFor(() => expect(w[id].getByTestId('preview-detected').textContent).toContain('8000 · drawkit · web app (uvicorn)'));
    fireEvent.change(w.W2.getByTestId('preview-detected'), { target: { value: '8000' } });
    fireEvent.change(w.W1.getByTestId('preview-detected'), { target: { value: '5199' } });
    expect(lastAny()).toEqual({ port: '5199', path: '/', win: 'W1' });
    fireEvent.click(w.W2.getByTestId('preview-open-new'));
    expect(opened).toEqual([frameSrc(8000)]);
    expect(lastAny()).toEqual({ port: '8000', path: '/', win: 'W2' });
    cleanup(); calls.length = 0;
    // Both come back: W2, whose page was opened last (in the new window), reopens its own; W1 waits.
    const again = showTwo();
    await waitFor(() => expect(again.W2.getByTestId('preview-frame').getAttribute('src')).toBe(frameSrc(8000)));
    await act(async () => { await new Promise((r) => setTimeout(r, 20)); });
    expect(again.W1.queryByTestId('preview-frame')).toBeNull();
  });

  /** An Apache site on 8090 that may pass requests on to a program (ProxyPass): Apache keeps its socket while that program changes. */
  const SITE = {
    port: 8090, title: '8090 · test · Apache site', what: 'Apache site', kind: 'apache', listedAs: 'apache', project: 'test', own: true, socket: 'b:90',
    detail: 'an Apache site, listed from its config · test.conf: test.localhost → /srv/www/test/public',
  };
  const WITH_SITE = { ...FOUND, ports: [...FOUND.ports, SITE] };

  it('an Apache site never comes back by itself, even on the very socket it had (that socket receives the request; what answers behind it can change): it waits in the boxes, and Go opens it', async () => {
    // W1 showed it, kept with its socket (as the build before this one kept it), and was the last window a page was opened in.
    keepShown('W1', { port: 8090, path: '/docs', socket: 'b:90' });
    rememberAny('8090', '/docs', 'W1');
    const answer = holdPorts();
    show({ session: 'S1', win: 'W1' });
    await settle();
    await answer(WITH_SITE); // the very same socket on its port
    await act(async () => { await new Promise((r) => setTimeout(r, 20)); });
    expect(screen.queryByTestId('preview-frame')).toBeNull();
    expect([box('preview-port'), box('preview-path')]).toEqual(['8090', '/docs']);
    expect(screen.getByTestId('preview-waiting').textContent).toContain('Port 8090 (/docs) is in the port box: press Go to open it.');
    fireEvent.click(screen.getByTestId('preview-go')); // one click opens it
    expect((await screen.findByTestId('preview-frame')).getAttribute('src')).toBe(frameSrc(8090, '/docs'));
  });

  it('a page opened on an Apache site is kept without its socket, so it never comes back by itself', async () => {
    answering(WITH_SITE);
    show({ session: 'S1', win: 'W1' });
    await waitFor(() => expect(entry(8090)).toBeDefined());
    fireEvent.change(screen.getByTestId('preview-detected'), { target: { value: '8090' } });
    expect((await screen.findByTestId('preview-frame')).getAttribute('src')).toBe(frameSrc(8090));
    expect(shownBy('W1')).toEqual({ port: 8090, path: '/' });
    expect(lastAny()).toEqual({ port: '8090', path: '/', win: 'W1' });
    cleanup(); calls.length = 0;
    // Shown again (a worksheet switch): not reopened; it waits in the boxes.
    show({ session: 'S1', win: 'W1' });
    await waitFor(() => expect(portsCalls()).toBeGreaterThan(0));
    await settle();
    expect(screen.queryByTestId('preview-frame')).toBeNull();
    expect(screen.getByTestId('preview-waiting').textContent).toContain('Port 8090 is in the port box: press Go to open it.');
  });

  /**
   * A port listed only because the owner named it (✎ Name): CodeWorks doesn't know what holds it, and that may pass requests
   * on (an ssh tunnel, socat) to a program that changed while its socket stayed.
   */
  const NAMED = {
    port: 4000, title: '4000 · test · Status board', what: 'Status board', kind: 'dev', listedAs: 'named', project: 'test', own: true, socket: 'b:40',
    notListed: "CodeWorks doesn't recognise its program as a web server",
    detail: "listed because you named its port (CodeWorks doesn't recognise its program as a web server) · ssh -N -L 4000:127.0.0.1:8080 box (in /srv/www/test)",
  };
  const WITH_NAMED = { ...FOUND, ports: [...FOUND.ports, NAMED] };

  it('a port listed only because the owner named it never comes back by itself, even on the very socket it had (what holds it may pass requests on): it waits in the boxes, and Go opens it', async () => {
    // W1 showed it, kept with its socket (as the build before this one kept it), and was the last window a page was opened in.
    keepShown('W1', { port: 4000, path: '/status', socket: 'b:40' });
    rememberAny('4000', '/status', 'W1');
    const answer = holdPorts();
    show({ session: 'S1', win: 'W1' });
    await settle();
    await answer(WITH_NAMED); // the very same socket on its port
    await act(async () => { await new Promise((r) => setTimeout(r, 20)); });
    expect(screen.queryByTestId('preview-frame')).toBeNull();
    expect([box('preview-port'), box('preview-path')]).toEqual(['4000', '/status']);
    expect(screen.getByTestId('preview-waiting').textContent).toContain('Port 4000 (/status) is in the port box: press Go to open it.');
    fireEvent.click(screen.getByTestId('preview-go')); // one click opens it
    expect((await screen.findByTestId('preview-frame')).getAttribute('src')).toBe(frameSrc(4000, '/status'));
  });

  it('a page opened on a port listed only because the owner named it, or on one the list gives no reason for, is kept without its socket, so it never comes back by itself', async () => {
    // (An answer without listedAs is one from a server before it: nothing says the port is a recognised web server.)
    const { listedAs: _gone, ...unsaid } = { ...FOUND.ports[2], socket: 'b:9' };
    for (const [why, found, port] of [['named', WITH_NAMED, 4000], ['no listedAs', { ...FOUND, ports: [FOUND.ports[0], FOUND.ports[1], unsaid] }, 9000]] as const) {
      answering(found);
      show({ session: 'S1', win: 'W1' });
      await waitFor(() => expect(entry(port), why).toBeDefined());
      fireEvent.change(screen.getByTestId('preview-detected'), { target: { value: String(port) } }); // Opens at once
      expect((await screen.findByTestId('preview-frame')).getAttribute('src'), why).toBe(frameSrc(port));
      expect(shownBy('W1'), why).toEqual({ port, path: '/' });
      expect(lastAny(), why).toEqual({ port: String(port), path: '/', win: 'W1' });
      cleanup(); calls.length = 0;
      // Shown again (a worksheet switch): not reopened; it waits in the boxes.
      show({ session: 'S1', win: 'W1' });
      await waitFor(() => expect(portsCalls()).toBeGreaterThan(0));
      await settle();
      expect(screen.queryByTestId('preview-frame'), why).toBeNull();
      expect(screen.getByTestId('preview-waiting').textContent, why).toContain(`Port ${port} is in the port box: press Go to open it.`);
      cleanup(); sessionStorage.clear(); localStorage.removeItem('cw-preview'); calls.length = 0;
    }
  });

  it('after a local link is opened from a terminal (it moves the preview to its port too), no Preview window reopens its page by itself until the owner opens a page in one', async () => {
    const opened: unknown[] = [];
    vi.spyOn(window, 'open').mockImplementation((u?: string | URL) => { opened.push(u); return null; });
    answering(withSockets({ 5199: 'b:1', 8000: 'b:8' }));
    show({ session: 'S1', win: 'W1' });
    await waitFor(() => expect(entry(5199)).toBeDefined());
    fireEvent.change(screen.getByTestId('preview-path'), { target: { value: '/app' } });
    fireEvent.change(screen.getByTestId('preview-detected'), { target: { value: '5199' } });
    expect((await screen.findByTestId('preview-frame')).getAttribute('src')).toBe(frameSrc(5199, '/app'));
    expect(lastAny()).toEqual({ port: '5199', path: '/app', win: 'W1' });
    cleanup(); calls.length = 0;
    // A terminal link to 8000: a new browser window through the preview, which names no Preview window.
    openLink('http://localhost:8000/', 'box.lan', 'window');
    expect(opened).toEqual(['https://box.lan:7444/__cw/port/8000?to=%2F']);
    expect(lastAny()).toEqual({ port: '5199', path: '/app' }); // the page stays to fill boxes; no window is the last one
    // W1 comes back with the very same program on 5199: it waits, since reopening it would pull the preview to 5199,
    // where the terminal link's page would then send its requests.
    show({ session: 'S1', win: 'W1' });
    expect(screen.getByTestId('preview-waiting').textContent).toContain(WAITING);
    await waitFor(() => expect(portsCalls()).toBeGreaterThan(0));
    await settle();
    expect(screen.queryByTestId('preview-frame')).toBeNull();
    // The owner opens it in W1 again (Go): W1 is the last window a page was opened in, and reopens it next time.
    fireEvent.click(screen.getByTestId('preview-go'));
    expect((await screen.findByTestId('preview-frame')).getAttribute('src')).toBe(frameSrc(5199, '/app'));
    expect(lastAny()).toEqual({ port: '5199', path: '/app', win: 'W1' });
    cleanup(); calls.length = 0;
    show({ session: 'S1', win: 'W1' });
    expect((await screen.findByTestId('preview-frame')).getAttribute('src')).toBe(frameSrc(5199, '/app'));
  });

  it("the waiting note says which window brings a page back, and when", async () => {
    keepShown('W1', { port: 5199, path: '/app', socket: 'b:1' });
    rememberAny('5199', '/app', 'W2');
    show({ session: 'S1', win: 'W1' });
    expect(screen.getByTestId('preview-waiting').textContent).toBe(
      "Port 5199 (/app) is in the port box: press Go to open it. A page you opened comes back by itself only in the last Preview window you opened a page in, if you haven't opened a local link from a terminal since (a browser shows one preview port at a time), and only on a web server CodeWorks recognises, while the same program is still running on its port: never on an Apache site or a port listed only because you named it.",
    );
  });
});

describe.skipIf(!reactDevBuild)('Preview window: the last page for each project, and a project\'s only web server', () => {
  const TEST = '/srv/www/test';
  const DW = '/srv/www/drawkit';
  /** FOUND as the server answers it for a session in this project (its name and folder; `own` on its own ports). */
  type Listed = { port: number; title: string; project?: string } & Record<string, unknown>;
  const inProject = (name: string | null, folder: string | null, ports: readonly Listed[] = FOUND.ports) => ({
    ...FOUND, project: name, projectPath: folder, ports: ports.map((p) => ({ ...p, own: !!name && p.project === name, socket: `b:${p.port}` })),
  });
  const projectPage = (folder: string) => JSON.parse(localStorage.getItem(`cw-preview-project:${folder}`) ?? 'null') as unknown;
  const keepProjectPage = (folder: string, page: Record<string, unknown>) => localStorage.setItem(`cw-preview-project:${folder}`, JSON.stringify(page));
  const settle = async () => {
    await waitFor(() => expect(portsCalls()).toBeGreaterThan(0));
    await act(async () => { await new Promise((r) => setTimeout(r, 20)); });
  };
  const rescan = async (found: unknown) => {
    answering(found);
    const before = portsCalls();
    fireEvent.focus(screen.getByTestId('preview-detected'));
    await waitFor(() => expect(portsCalls()).toBe(before + 1));
    await act(async () => { await new Promise((r) => setTimeout(r, 20)); });
  };
  const waiting = () => screen.queryByTestId('preview-waiting')?.textContent ?? '';

  it("a page opened is kept as its project's last page, and a new window of the project starts with it in its boxes, never opening it", async () => {
    answering(inProject('test', TEST));
    show({ session: 'S1', win: 'W1' });
    await settle();
    fireEvent.change(screen.getByTestId('preview-port'), { target: { value: '9000' } }); // a server in no project: still this project's page
    fireEvent.change(screen.getByTestId('preview-path'), { target: { value: '/docs' } });
    fireEvent.click(screen.getByTestId('preview-go'));
    await screen.findByTestId('preview-frame');
    expect(projectPage(TEST)).toEqual({ port: 9000, path: '/docs' });
    cleanup(); calls.length = 0;
    // Another session of the project, its new window: the project's page is in the boxes, with the very same program
    // on it, and nothing opens, then or on a later scan. (W1 is the window that opened it: only W1 may reopen it.)
    show({ session: 'S2', win: 'W2' });
    await settle();
    expect([box('preview-port'), box('preview-path')]).toEqual(['9000', '/docs']);
    expect(waiting()).toContain('Port 9000 (/docs) is in the port box: press Go to open it. It is the last page you opened in a Preview window for this project.');
    await rescan(inProject('test', TEST));
    expect(screen.queryByTestId('preview-frame')).toBeNull();
    // Go opens it, and the note goes.
    fireEvent.click(screen.getByTestId('preview-go'));
    expect((await screen.findByTestId('preview-frame')).getAttribute('src')).toBe(frameSrc(9000, '/docs'));
    expect(screen.queryByTestId('preview-waiting')).toBeNull();
  });

  it("another project's window doesn't get this project's page or the last page any window showed", async () => {
    keepProjectPage(TEST, { port: 9000, path: '/docs' });
    rememberAny('9000', '/docs', 'W1');
    // Another project's window, with two servers of its own: nothing picked for it before, and not one only server.
    answering(inProject('drawkit', DW, [...FOUND.ports, { ...FOUND.ports[1], port: 8001, title: '8001 · drawkit · Vite dev server' }]));
    show({ session: 'S3', win: 'W3' });
    await settle();
    expect([box('preview-port'), box('preview-path')]).toEqual(['', '/']);
    expect(screen.queryByTestId('preview-waiting')).toBeNull();
    expect(screen.queryByTestId('preview-frame')).toBeNull();
  });

  it("a project's only web server, with nothing opened for the project before, goes in the boxes, never opened by itself", async () => {
    answering(inProject('drawkit', DW));
    show({ session: 'S3', win: 'W3' });
    await settle();
    expect([box('preview-port'), box('preview-path')]).toEqual(['8000', '/']);
    expect(waiting()).toBe("8000 · drawkit · web app (uvicorn) is the only web server running in this project, so it is in the port box: press Go to open it. CodeWorks doesn't open it by itself: it can't tell an app from a one-time sign-in page, which the first request would use up.");
    await rescan(inProject('drawkit', DW));
    expect(screen.queryByTestId('preview-frame')).toBeNull();
    expect(calls.filter((c) => c.includes('8000'))).toEqual([]); // nothing was asked of it
    fireEvent.click(screen.getByTestId('preview-go'));
    expect((await screen.findByTestId('preview-frame')).getAttribute('src')).toBe(frameSrc(8000));
    expect(projectPage(DW)).toEqual({ port: 8000, path: '/' });
  });

  it("the only server comes with the address Claude gave for it, when Claude mentioned it", async () => {
    act(() => { useApp.setState({ events: [bash(1, 'ready on http://localhost:8000/app/?x=1', 'S3')] }); });
    answering(inProject('drawkit', DW));
    show({ session: 'S3', win: 'W3' });
    await settle();
    expect([box('preview-port'), box('preview-path')]).toEqual(['8000', '/app/?x=1']);
    expect(screen.queryByTestId('preview-frame')).toBeNull();
  });

  it("only a web server CodeWorks recognises counts as the project's only server: not an Apache site, a port only named, or none of its own", async () => {
    const apache = { ...FOUND.ports[0], port: 8090, title: '8090 · test · Apache site', kind: 'apache', listedAs: 'apache' as const };
    const named = { ...FOUND.ports[0], port: 3001, title: '3001 · test · API', kind: 'dev', listedAs: 'named' as const };
    for (const [why, ports] of [
      ['an Apache site', [apache, FOUND.ports[1]]],
      ['a port only named', [named, FOUND.ports[1]]],
      ['no server of its own', [FOUND.ports[1], FOUND.ports[2]]],
      ['two of its own', [FOUND.ports[0], { ...FOUND.ports[0], port: 5200, title: '5200 · test · Vite dev server' }]],
    ] as const) {
      answering(inProject('test', TEST, [...ports]));
      show({ session: 'S1', win: 'W1' });
      await settle();
      expect(box('preview-port'), why).toBe('');
      cleanup(); calls.length = 0;
    }
  });

  it("the only server goes in the boxes when it starts later, unless the owner typed something first; the project's page wins over it", async () => {
    answering(inProject('test', TEST, [FOUND.ports[1]])); // no server of the project yet
    show({ session: 'S1', win: 'W1' });
    await settle();
    expect(box('preview-port')).toBe('');
    await rescan(inProject('test', TEST)); // Claude started 5199
    expect(box('preview-port')).toBe('5199');
    expect(screen.queryByTestId('preview-frame')).toBeNull();
    cleanup(); calls.length = 0; sessionStorage.clear();

    answering(inProject('test', TEST, [FOUND.ports[1]]));
    show({ session: 'S1', win: 'W1' });
    await settle();
    fireEvent.change(screen.getByTestId('preview-path'), { target: { value: '/mine' } });
    await rescan(inProject('test', TEST));
    expect([box('preview-port'), box('preview-path')]).toEqual(['', '/mine']);
    cleanup(); calls.length = 0;

    keepProjectPage(TEST, { port: 9000, path: '/docs' });
    answering(inProject('test', TEST));
    show({ session: 'S1', win: 'W2' });
    await settle();
    expect([box('preview-port'), box('preview-path')]).toEqual(['9000', '/docs']);
  });

  it("a window's own page comes before its project's, and still comes back by itself under the same rules", async () => {
    keepProjectPage(TEST, { port: 9000, path: '/docs' });
    keepShown('W1', { port: 5199, path: '/app', socket: 'b:5199' });
    rememberAny('5199', '/app', 'W1');
    answering(inProject('test', TEST));
    show({ session: 'S1', win: 'W1' });
    expect([box('preview-port'), box('preview-path')]).toEqual(['5199', '/app']);
    expect((await screen.findByTestId('preview-frame')).getAttribute('src')).toBe(frameSrc(5199, '/app'));
    await rescan(inProject('test', TEST));
    expect([box('preview-port'), box('preview-path')]).toEqual(['5199', '/app']);
  });

  it("a project's page never comes back by itself, even in the window that opened it, without that window's own page", async () => {
    // W1 opened 5199 last (the last page names W1), but this browser tab doesn't hold W1's own page (a new tab, say).
    keepProjectPage(TEST, { port: 5199, path: '/app' });
    rememberAny('5199', '/app', 'W1');
    answering(inProject('test', TEST));
    show({ session: 'S1', win: 'W1' });
    await settle();
    await rescan(inProject('test', TEST));
    expect([box('preview-port'), box('preview-path')]).toEqual(['5199', '/app']);
    expect(screen.queryByTestId('preview-frame')).toBeNull();
  });

  it('a page opened before the first answer said which project this is is kept as the project\'s page once it does', async () => {
    let release: (v: unknown) => void = () => undefined;
    handler = (p) => (p.startsWith('/api/preview/ports') ? new Promise((r) => { release = r; }) : p === '/api/preview/config' ? { previewPort: 7602 } : {});
    show({ session: 'S1', win: 'W1' });
    await waitFor(() => expect(portsCalls()).toBe(1));
    fireEvent.change(screen.getByTestId('preview-port'), { target: { value: '9000' } });
    fireEvent.click(screen.getByTestId('preview-go'));
    await screen.findByTestId('preview-frame');
    expect(projectPage(TEST)).toBeNull();
    await act(async () => { release(inProject('test', TEST)); await new Promise((r) => setTimeout(r, 20)); });
    expect(projectPage(TEST)).toEqual({ port: 9000, path: '/' });
    // A page opened in a window in no project is kept for none.
    cleanup(); calls.length = 0; localStorage.removeItem(`cw-preview-project:${TEST}`);
    answering(inProject(null, null));
    show({ session: 'S9', win: 'W9' });
    await settle();
    fireEvent.change(screen.getByTestId('preview-port'), { target: { value: '9000' } });
    fireEvent.click(screen.getByTestId('preview-go'));
    await screen.findByTestId('preview-frame');
    expect(Object.keys(localStorage).filter((k) => k.startsWith('cw-preview-project:'))).toEqual([]);
  });

  it('the full-page Preview (no session of its own) keeps the project of the worksheet the owner was in when it was opened', async () => {
    const before = useWorkbook.getState().active;
    try {
      // S1 is in test (no server of its own running), S2 in another project (8000 is its only server).
      const bySession = (p: string) => (new URLSearchParams(p.slice(p.indexOf('?') + 1)).get('session') === 'S2' ? inProject('drawkit', DW) : inProject('test', TEST, [FOUND.ports[1]]));
      handler = (p) => (p.startsWith('/api/preview/ports') ? bySession(p) : p === '/api/preview/config' ? { previewPort: 7602 } : {});
      act(() => useWorkbook.setState({ active: 'S1' }));
      show({});
      await settle();
      expect(box('preview-port')).toBe('');
      // The owner switches to S2's worksheet (on another screen, say) while the page stays open: its scans still ask for S1's
      // ports, so the other project's only server doesn't land in the boxes and the page he opens is kept as test's.
      act(() => useWorkbook.setState({ active: 'S2' }));
      const n = portsCalls();
      fireEvent.focus(screen.getByTestId('preview-detected'));
      await waitFor(() => expect(portsCalls()).toBe(n + 1));
      await act(async () => { await new Promise((r) => setTimeout(r, 20)); });
      expect(box('preview-port')).toBe('');
      expect(calls.filter((c) => c.startsWith('/api/preview/ports')).every((c) => c.endsWith('?session=S1'))).toBe(true);
      fireEvent.change(screen.getByTestId('preview-port'), { target: { value: '9000' } });
      fireEvent.click(screen.getByTestId('preview-go'));
      await screen.findByTestId('preview-frame');
      expect(projectPage(TEST)).toEqual({ port: 9000, path: '/' });
      expect(projectPage(DW)).toBeNull();
    } finally { act(() => useWorkbook.setState({ active: before })); }
  });

  it('a first Detected ports request that fails leaves a window with no page of its own the last page shown, in its boxes only; a later answer may put the project\'s page there', async () => {
    rememberAny('8000', '/x', 'W2');
    let fail = true;
    const answer = (found: unknown) => (p: string) => (p.startsWith('/api/preview/ports') ? (fail ? Promise.reject(new Error('Bad Gateway')) : found) : p === '/api/preview/config' ? { previewPort: 7602 } : {});
    handler = answer(inProject('test', TEST));
    show({ session: 'S1', win: 'W1' });
    await settle();
    expect([box('preview-port'), box('preview-path')]).toEqual(['8000', '/x']);
    expect(waiting()).toContain('Port 8000 (/x) is in the port box: press Go to open it.');
    expect(screen.queryByTestId('preview-frame')).toBeNull();
    // The next answer names the project, which has a page of its own: it takes the boxes' place. Nothing opens.
    keepProjectPage(TEST, { port: 9000, path: '/docs' });
    fail = false;
    const n = portsCalls();
    fireEvent.focus(screen.getByTestId('preview-detected'));
    await waitFor(() => expect(portsCalls()).toBe(n + 1));
    await act(async () => { await new Promise((r) => setTimeout(r, 20)); });
    expect([box('preview-port'), box('preview-path')]).toEqual(['9000', '/docs']);
    expect(screen.queryByTestId('preview-frame')).toBeNull();
    expect(calls.filter((c) => /8000|9000/.test(c))).toEqual([]); // nothing was asked of either program
    cleanup(); calls.length = 0; localStorage.removeItem(`cw-preview-project:${TEST}`);

    // Once the owner types, a later answer leaves his boxes alone.
    fail = true;
    show({ session: 'S1', win: 'W1' });
    await settle();
    expect(box('preview-port')).toBe('8000');
    fireEvent.change(screen.getByTestId('preview-path'), { target: { value: '/mine' } });
    keepProjectPage(TEST, { port: 9000, path: '/docs' });
    fail = false;
    await rescan(inProject('test', TEST));
    expect([box('preview-port'), box('preview-path')]).toEqual(['8000', '/mine']);
  });
});
