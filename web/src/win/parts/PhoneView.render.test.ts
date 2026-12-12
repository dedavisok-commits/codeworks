import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import { createElement, type ReactNode } from 'react';
import { render, screen, fireEvent, cleanup, waitFor, act, within } from '@testing-library/react';
import { FluentProvider, webLightTheme } from '@fluentui/react-components';
import { setSwitches } from '../../test/switches';
import type { AndroidDevice, SessionView } from '../../lib/types';
import { PROFILE } from '../../profile';

// Needs React's dev build:  cd web && NODE_ENV=test npx vitest run src/win/parts/PhoneView.render.test.ts
const reactDevBuild = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env?.NODE_ENV !== 'production';

const calls: Array<{ path: string; body?: unknown }> = [];
let handler: (path: string, opts: { body?: unknown }) => unknown = () => ({});
vi.mock('../../lib/api', async (orig) => {
  const real = await orig<typeof import('../../lib/api')>();
  return { ...real, api: vi.fn(async (p: string, opts: { body?: unknown } = {}) => { calls.push({ path: p, ...opts }); return handler(p, opts); }) };
});
let where: 'conversation' | 'other-tab' | 'terminal' | Error = 'conversation';
const placed: Array<{ id: string; text: string }> = [];
vi.mock('./messageBox', () => ({ putInMessageBox: vi.fn(async (s: { id: string }, text: string) => { if (where instanceof Error) throw where; placed.push({ id: s.id, text }); return where; }) }));
// The red badge (rendered next to the window in some tests) opens the Phone window through these.
const ensured: string[] = [];
vi.mock('../nav', () => ({ go: () => undefined }));
vi.mock('../pages/Workbook', () => ({ ensureWindow: (v: string) => ensured.push(v) }));

// Mark up (the feature "Mark up pictures before they go to Claude"): jsdom has no canvas, so the picture is stood in for.
vi.mock('./markup/render', () => ({
  loadPicture: async () => ({ naturalWidth: 800, naturalHeight: 600 }),
  blurredBase: () => ({}),
  exportPicture: async () => new Blob(['png'], { type: 'image/png' }),
}));

const { default: PhoneView } = await import('./PhoneView');
const { default: LogcatView } = await import('./LogcatView');
const { useApp } = await import('../../store/app');
const { useAndroidShared } = await import('./android');
const { default: AndroidBadge, useStillOn } = await import('./AndroidBadge');
const { useWorkbook } = await import('../workbook');
const { ApiError } = await import('../../lib/api');

const session = { id: 'S1', tmux: 'cw-test-1', project: 'test', cwd: '/srv/www/test', status: 'idle', since: 0, activity: '', subagents: [], tasks: [], startedAt: 0, lastEventAt: 0, source: 'codeworks' } as unknown as SessionView;
const view = () => createElement(FluentProvider, { theme: webLightTheme }, createElement(PhoneView, { session }));
// A daily phone connects over Wi-Fi; the test phone is the spare plugged in by USB (there its adb serial is the
// phone's own serial number). adb lists USB phones first.
const PIXEL: AndroidDevice = { serial: '192.168.201.103:41000', state: 'device', model: 'Demo_Phone_9', wireless: true };
const SPARE: AndroidDevice = { serial: 'TEST12345', state: 'device', model: 'Demo_Phone_5', wireless: false };
const MARKED: AndroidDevice = { ...SPARE, testPhone: true, phoneId: SPARE.serial };
/** The red badge next to this worksheet's Phone window (and any other windows given). */
const withBadge = (...more: ReactNode[]) =>
  createElement(FluentProvider, { theme: webLightTheme }, createElement('div', null, createElement(AndroidBadge), createElement(PhoneView, { session }), ...more));
const setDevices = (devices: AndroidDevice[]) => act(() => { useApp.setState({ android: { devices, at: Date.now() } }); });
const posts = (path: string) => calls.filter((c) => c.path === path && c.body !== undefined);
const enabled = (testId: string) => !(screen.getByTestId(testId) as HTMLButtonElement | HTMLInputElement).disabled;

/** A reply held back until the test lets it go (to pick another phone while a request runs). */
function deferred() {
  let resolve!: (v: unknown) => void, reject!: (e: unknown) => void;
  const promise = new Promise((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}
/** Picks a phone in the window's Phone dropdown. */
const pickPhone = async (name: RegExp) => {
  fireEvent.click(screen.getByRole('combobox', { name: 'Phone' }));
  fireEvent.click(await screen.findByRole('option', { name }));
};

beforeEach(() => {
  setSwitches(); // Android tools, OpenClaw and Other boxes on, as on the home edition's first start
  calls.length = 0; placed.length = 0; where = 'conversation'; ensured.length = 0;
  useStillOn.setState({ still: null });
  useApp.setState({ android: { devices: [], at: 0 } });
  useAndroidShared.setState({ pkg: {}, serial: {}, show: {} });
  useWorkbook.setState({ active: 'S1' }); // the worksheet the red badge acts on
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  handler = (p) => {
    if (p === '/api/android') return { adb: { path: '/x/adb', ok: true, version: '36' }, devices: [], mdns: true };
    if (p === '/api/android/qr') return { id: 'q1', qr: 'WIFI:T:ADB;S:cw-abc;P:abcdefghij;;', name: 'cw-abc', expiresAt: Date.now() + 120_000 };
    if (p === '/api/android/qr/q1') return { state: 'connected', message: '', serial: PIXEL.serial };
    if (p === `/api/android/devices/${encodeURIComponent(PIXEL.serial)}`) return { model: 'Demo Phone 9', manufacturer: 'Example', release: '16', sdk: '36', battery: { level: 81, charging: true } };
    if (p === `/api/android/devices/${SPARE.serial}`) return { model: 'Demo Phone 10', manufacturer: 'democorp', release: '12', sdk: '31', battery: { level: 100, charging: true } };
    if (p.endsWith('/packages')) return { packages: ['com.example.app', 'net.other.thing'] };
    if (/\/record(\?|$)/.test(p)) return { recording: false };
    if (p.endsWith('/screenshot')) return { path: '/srv/www/test/.codeworks/uploads/android-2026-10-11-1.png', name: 'android-2026-10-11-1.png', bytes: 1234 };
    if (p === '/api/android/disconnect') return { ok: true, message: 'Wireless debugging is off.' };
    if (p === '/api/android/pair') return { ok: true, message: 'Paired with 192.168.201.103.', devices: [] };
    return {};
  };
});
afterEach(() => { vi.unstubAllGlobals(); cleanup(); });

// The profile's example address (home: the owner's range; clean: a general one), as a pattern.
const LAN = PROFILE.lanExample.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

describe.skipIf(!reactDevBuild)('Phone window', () => {
  it('no phone: pairing with a QR code shows the code (an SVG image) and the live state', async () => {
    render(view());
    expect(screen.getByText(new RegExp(LAN))).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /Show QR code/ }));
    const img = await screen.findByTestId('pair-qr') as HTMLImageElement;
    expect(img.src).toMatch(/^data:image\/svg\+xml/);
    expect(posts('/api/android/qr')).toHaveLength(1);
    await waitFor(() => expect(screen.getByTestId('qr-state').textContent).toContain('Paired and connected'), { timeout: 2500 });
  });

  it('pairing code: Pair waits for a valid form, then sends numbers', async () => {
    render(view());
    const pair = () => screen.getByRole('button', { name: 'Pair' }) as HTMLButtonElement;
    expect(pair().disabled).toBe(true);
    fireEvent.change(screen.getByLabelText('IP address'), { target: { value: '8.8.8.8' } });
    fireEvent.change(screen.getByLabelText('Port'), { target: { value: '37099' } });
    fireEvent.change(screen.getByLabelText('Pairing code'), { target: { value: '123456' } });
    expect(screen.getByText(/home network/)).toBeTruthy();
    expect(pair().disabled).toBe(true);
    fireEvent.change(screen.getByLabelText('IP address'), { target: { value: '192.168.201.103' } });
    fireEvent.change(screen.getByLabelText('Connect port'), { target: { value: '41000' } });
    fireEvent.click(pair());
    await screen.findByText('Paired with 192.168.201.103.');
    expect(posts('/api/android/pair')[0].body).toEqual({ host: '192.168.201.103', port: 37099, code: '123456', connectPort: 41000 });
  });

  it('a phone: its details, a red "Debugging is ON", turn off & disconnect, disconnect only', async () => {
    render(view());
    setDevices([PIXEL]);
    expect(screen.getByTestId('phone-name').textContent).toBe('Demo Phone 9');
    expect(screen.getByTestId('debugging-on').textContent).toBe('Debugging is ON');
    await waitFor(() => expect(screen.getByTestId('phone-details').textContent).toContain('16 (SDK 36)'));
    expect(screen.getByTestId('phone-name').textContent).toBe('Example Demo Phone 9');
    expect(screen.getByTestId('phone-details').textContent).toContain('81% · charging');
    fireEvent.click(screen.getByTestId('turn-off'));
    await screen.findByText('Demo Phone 9: Wireless debugging is off.'); // the answer names the phone
    fireEvent.click(screen.getByTestId('disconnect-only'));
    await waitFor(() => expect(posts('/api/android/disconnect')).toHaveLength(2));
    expect(posts('/api/android/disconnect').map((c) => c.body)).toEqual([{ serial: PIXEL.serial, turnOff: true }, { serial: PIXEL.serial, turnOff: false }]);
  });

  it('screenshot shows on the right and Send to Claude puts its path in the message box', async () => {
    render(view());
    setDevices([PIXEL]);
    expect((screen.getByTestId('phone-send') as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(screen.getByTestId('phone-shot'));
    const img = await screen.findByTestId('phone-media') as HTMLImageElement;
    expect(img.getAttribute('src')).toBe('/api/android/media?session=S1&name=android-2026-10-11-1.png');
    expect(posts(`/api/android/devices/${encodeURIComponent(PIXEL.serial)}/screenshot`)[0].body).toEqual({ session: 'S1' });
    fireEvent.click(screen.getByTestId('phone-send'));
    await waitFor(() => expect(placed).toEqual([{ id: 'S1', text: '/srv/www/test/.codeworks/uploads/android-2026-10-11-1.png (screenshot from the phone)' }]));
    await screen.findByText('Added to the message box. Type a note and press Send.');
  });

  it('Mark up the screenshot: the window shows the marked copy, Send to Claude sends it, and a box already holding the shot gets it', async () => {
    const SHOT = '/srv/www/test/.codeworks/uploads/android-2026-10-11-1.png';
    const MARKED = '/srv/www/test/.codeworks/uploads/android-2026-10-11-1-marked.png';
    const base = handler;
    handler = (p, o) => (p === '/api/pictures/markup' ? { path: MARKED, bytes: 3, removed: [] } : base(p, o));
    const replaced: unknown[] = [];
    const onReplace = (e: Event) => replaced.push((e as CustomEvent).detail);
    window.addEventListener('cw-picture-replaced', onReplace);
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
    // jsdom lays nothing out: the canvas's box on screen is its CSS size (where the pointer is comes from that box).
    vi.spyOn(HTMLCanvasElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLCanvasElement) {
      const w = parseFloat(this.style.width) || 0, h = parseFloat(this.style.height) || 0;
      return { x: 0, y: 0, left: 0, top: 0, width: w, height: h, right: w, bottom: h, toJSON: () => ({}) } as DOMRect;
    });
    render(view());
    setDevices([PIXEL]);
    expect(enabled('phone-markup')).toBe(false); // nothing to mark up yet
    fireEvent.click(screen.getByTestId('phone-shot'));
    await screen.findByTestId('phone-media');
    fireEvent.click(screen.getByTestId('phone-markup'));
    const canvas = await screen.findByTestId('markup-canvas');
    fireEvent.pointerDown(canvas, { clientX: 10, clientY: 10, button: 0, pointerId: 1 });
    fireEvent.pointerMove(canvas, { clientX: 300, clientY: 200, pointerId: 1 });
    fireEvent.pointerUp(canvas, { clientX: 300, clientY: 200, pointerId: 1 });
    fireEvent.click(screen.getByTestId('markup-save'));
    await screen.findByText('Marked copy saved (android-2026-10-11-1-marked.png). Send to Claude sends the marked copy.');
    expect((screen.getByTestId('phone-media') as HTMLImageElement).getAttribute('src')).toBe('/api/android/media?session=S1&name=android-2026-10-11-1-marked.png');
    expect(replaced).toEqual([{ sessionId: 'S1', from: SHOT, to: MARKED }]);
    fireEvent.click(screen.getByTestId('phone-send'));
    await waitFor(() => expect(placed).toEqual([{ id: 'S1', text: `${MARKED} (screenshot from the phone)` }]));
    window.removeEventListener('cw-picture-replaced', onReplace);
  });

  it('the screenshot marked up from the message box (or removed by a blur there): the window shows the marked copy and sends it', async () => {
    const SHOT = '/srv/www/test/.codeworks/uploads/android-2026-10-11-1.png';
    const MARKED = '/srv/www/test/.codeworks/uploads/android-2026-10-11-1-marked-1.png';
    render(view());
    setDevices([PIXEL]);
    fireEvent.click(screen.getByTestId('phone-shot'));
    await screen.findByTestId('phone-media');
    const replaced = (sessionId: string, from: string, to: string) => act(() => { window.dispatchEvent(new CustomEvent('cw-picture-replaced', { detail: { sessionId, from, to } })); });
    replaced('S9', SHOT, '/elsewhere/x.png'); // another session's picture: left alone
    replaced('S1', '/srv/www/test/.codeworks/uploads/other.png', '/srv/www/test/.codeworks/uploads/other-marked.png');
    expect((screen.getByTestId('phone-media') as HTMLImageElement).getAttribute('src')).toBe('/api/android/media?session=S1&name=android-2026-10-11-1.png');
    replaced('S1', SHOT, MARKED);
    expect((screen.getByTestId('phone-media') as HTMLImageElement).getAttribute('src')).toBe('/api/android/media?session=S1&name=android-2026-10-11-1-marked-1.png');
    fireEvent.click(screen.getByTestId('phone-send'));
    await waitFor(() => expect(placed).toEqual([{ id: 'S1', text: `${MARKED} (screenshot from the phone)` }]));
  });

  it('typed into the terminal (no Conversation window): says so, not "the message box"', async () => {
    where = 'terminal';
    render(view());
    setDevices([PIXEL]);
    fireEvent.click(screen.getByTestId('phone-shot'));
    await screen.findByTestId('phone-media');
    fireEvent.click(screen.getByTestId('phone-send'));
    await screen.findByText("Typed into Claude's input line in the terminal (not sent). Press Enter there to send.");
    expect(screen.queryByText(/Added to the message box/)).toBeNull();
  });

  it('nowhere to put it (not running in CodeWorks): a warning with the saved path, no success', async () => {
    where = new Error("This session isn't running in CodeWorks, so there is no message box to put it in.");
    render(view());
    setDevices([PIXEL]);
    fireEvent.click(screen.getByTestId('phone-shot'));
    await screen.findByTestId('phone-media');
    fireEvent.click(screen.getByTestId('phone-send'));
    await screen.findByText(/It is saved at \/srv\/www\/test\/\.codeworks\/uploads\/android-2026-10-11-1\.png, but its path wasn't put in the message box: This session isn't running in CodeWorks/);
    expect(placed).toHaveLength(0);
    expect(screen.queryByText(/Added to the message box/)).toBeNull();
  });

  it('record: Stop shows a running timer, then the video', async () => {
    handler = ((orig) => (p: string, o: { body?: unknown }) => (p.endsWith('/record/stop') ? { path: '/p/android-r.mp4', name: 'android-r.mp4', bytes: 9 } : orig(p, o)))(handler);
    render(view());
    setDevices([PIXEL]);
    fireEvent.click(await screen.findByTestId('phone-record'));
    const stop = await screen.findByTestId('phone-stop');
    expect(stop.textContent).toMatch(/Stop · 0:0\d \/ 3:00/);
    fireEvent.click(stop);
    const video = await screen.findByTestId('phone-media');
    expect(video.tagName).toBe('VIDEO');
    expect(posts(`/api/android/devices/${encodeURIComponent(PIXEL.serial)}/record/start`)[0].body).toEqual({ session: 'S1' });
  });

  it('the answer to "Turn off debugging" stays when the phone leaves the list first', async () => {
    handler = ((orig) => (p: string, o: { body?: unknown }) => {
      if (p !== '/api/android/disconnect') return orig(p, o);
      setDevices([]); // the server's device broadcast arrives before the reply
      return { ok: true, message: 'Disconnected. Wireless debugging is switched off on the phone.', turnedOff: true };
    })(handler);
    render(view());
    setDevices([PIXEL]);
    fireEvent.click(screen.getByTestId('turn-off'));
    await waitFor(() => expect(screen.getByTestId('phone-note').textContent).toContain('switched off on the phone'));
    expect(screen.getByTestId('qr-pairing')).toBeTruthy();
  });

  it('turning the daily phone off next to the test phone: the answer names the daily phone, above the test phone it falls back to', async () => {
    handler = ((orig) => (p: string, o: { body?: unknown }) => {
      if (p !== '/api/android/disconnect') return orig(p, o);
      setDevices([MARKED]); // the server's device broadcast arrives before the reply
      return { ok: true, message: 'Disconnected. Wireless debugging is switched off on the phone.', turnedOff: true };
    })(handler);
    render(view());
    setDevices([MARKED, PIXEL]);
    expect(screen.getByTestId('phone-kind').textContent).toBe(`${PIXEL.serial} · Wi-Fi`);
    fireEvent.click(screen.getByTestId('turn-off'));
    await waitFor(() => expect(screen.getByTestId('phone-note').textContent).toBe('Demo Phone 9: Disconnected. Wireless debugging is switched off on the phone.'));
    expect(screen.getByTestId('phone-kind').textContent).toBe(`${SPARE.serial} · USB`);
    expect(screen.getByTestId('test-phone-chip')).toBeTruthy();
  });

  it('a turn-off the server refuses names the phone too', async () => {
    handler = ((orig) => (p: string, o: { body?: unknown }) => {
      if (p === '/api/android/disconnect') throw new ApiError(404, 'That phone is not connected.');
      return orig(p, o);
    })(handler);
    render(view());
    setDevices([PIXEL]);
    fireEvent.click(screen.getByTestId('turn-off'));
    await waitFor(() => expect(screen.getByTestId('phone-note').textContent).toBe('Demo Phone 9: That phone is not connected.'));
  });

  it('debugging that could not be switched off: a red bar that stays (not a green one) and keeps the badge, until dismissed', async () => {
    handler = ((orig) => (p: string, o: { body?: unknown }) => {
      if (p !== '/api/android/disconnect') return orig(p, o);
      setDevices([]); // disconnected, so the phone leaves the list
      return { ok: true, message: 'Disconnected. Could not switch Wireless debugging off: the phone is offline. Switch it off on the phone.', turnedOff: false };
    })(handler);
    render(view());
    setDevices([{ ...PIXEL, state: 'offline' }]);
    fireEvent.click(screen.getByTestId('turn-off'));
    const bar = await screen.findByTestId('phone-still-on');
    expect(bar.textContent).toMatch(/^Wireless debugging is still ON on Demo Phone 9: switch it off on the phone/);
    expect(bar.textContent).toContain('the phone is offline');
    expect(screen.queryByTestId('phone-note')).toBeNull();
    expect(useStillOn.getState().still).toMatchObject({ serial: PIXEL.serial, name: 'Demo Phone 9' });
    // A phone connecting again doesn't clear it: only the owner does.
    setDevices([{ ...PIXEL, serial: '192.168.201.107:42000' }]);
    expect(screen.getByTestId('phone-still-on')).toBeTruthy();
    fireEvent.click(screen.getByTestId('still-on-done'));
    expect(screen.queryByTestId('phone-still-on')).toBeNull();
    expect(useStillOn.getState().still).toBeNull();
  });

  it('a later turn-off that works on that phone clears the "still ON" bar', async () => {
    useStillOn.setState({ still: { serial: PIXEL.serial, name: 'Demo Phone 9', text: '' } });
    render(view());
    setDevices([PIXEL]);
    expect(screen.getByTestId('phone-still-on')).toBeTruthy();
    fireEvent.click(screen.getByTestId('turn-off'));
    await screen.findByText('Demo Phone 9: Wireless debugging is off.');
    expect(screen.queryByTestId('phone-still-on')).toBeNull();
  });

  it('a recording that ended on the phone without being saved offers to save it', async () => {
    handler = ((orig) => (p: string, o: { body?: unknown }) => (/\/record(\?|$)/.test(p) ? { recording: false, startedAt: Date.now() - 200_000, mine: true } : orig(p, o)))(handler);
    render(view());
    setDevices([PIXEL]);
    await waitFor(() => expect(screen.getByTestId('phone-stop').textContent).toBe('Save the recording'));
    expect(screen.queryByTestId('phone-record')).toBeNull();
    expect(posts(`/api/android/devices/${encodeURIComponent(PIXEL.serial)}/record/stop`)).toHaveLength(0);
  });

  it('an unauthorized phone says to answer the phone, and still offers to turn debugging off', () => {
    render(view());
    setDevices([{ ...PIXEL, state: 'unauthorized' }]);
    expect(screen.getByText(/answer it on the phone/)).toBeTruthy();
    expect(screen.getByTestId('turn-off')).toBeTruthy();
    expect((screen.getByTestId('phone-shot') as HTMLButtonElement).disabled).toBe(true);
  });
  /* ---------------- round 2: the App section and emulators ---------------- */

  const SER = encodeURIComponent(PIXEL.serial);
  const BUILDS = {
    package: 'com.example.app', play: null, latest: null,
    builds: [
      { build: '6-20261011T130000', package: 'com.example.app', versionCode: 6, versionName: '1.0.5', project: '/srv/www/example', builtAt: '2026-10-11T13:00:00Z', ok: false, tasks: [], artifacts: [], warningCount: 0, errorCount: 1, hasLog: true },
      { build: '5-20261011T120000', package: 'com.example.app', versionCode: 5, versionName: '1.0.4', project: '/srv/www/example', builtAt: '2026-10-11T12:00:00Z', ok: true, tasks: [],
        artifacts: [{ file: 'app-debug.apk', kind: 'apk', variant: 'debug', bytes: 5_452_595 }, { file: 'app-release.aab', kind: 'aab', variant: 'release', bytes: 4_000_000 }], warningCount: 0, errorCount: 0, hasLog: true },
    ],
  };
  const ON_PHONE = {
    package: 'com.example.app', installed: true, versionName: '1.0.3', versionCode: 4, installer: 'com.android.shell', fromPlay: false, running: true,
    battery: 'optimized', roles: ['assistant'], permissions: [{ name: 'android.permission.RECORD_AUDIO', granted: true }, { name: 'android.permission.CAMERA', granted: false }],
  };
  const SPARE_APP = `/api/android/devices/${SPARE.serial}/apps/com.example.app`;
  /** The drop folder and com.example.app, installed on any phone (`over` answers first). */
  const withApps = (over: (p: string, o: { body?: unknown }) => unknown = () => undefined) => {
    handler = ((orig) => (p: string, o: { body?: unknown }) => {
      const r = over(p, o);
      if (r !== undefined) return r;
      if (p === '/api/android/apps') return [{ package: 'com.example.app', latest: BUILDS.builds[0], play: null, builds: 2 }, { package: 'com.new.one', latest: null, play: null, builds: 0 }];
      if (p === '/api/android/apps/com.example.app') return BUILDS;
      if (/^\/api\/android\/devices\/[^/]+\/apps\/com\.example\.app$/.test(p)) return ON_PHONE;
      if (/^\/api\/android\/devices\/[^/]+\/install$/.test(p)) return { ok: true, output: 'Performing Streamed Install\nSuccess', message: 'Installed.' };
      if (p.endsWith('/launch')) return { ok: true, message: 'Started.', output: '' };
      if (p.endsWith('/stop')) return { ok: true, message: 'Stopped.', output: '' };
      return orig(p, o);
    })(handler);
  };

  it('App section: the phone\'s version vs the drop folder, running, installer, battery, roles and permissions', async () => {
    withApps();
    useAndroidShared.setState({ pkg: { S1: 'com.example.app' } });
    render(view());
    setDevices([PIXEL]);
    const sec = await screen.findByTestId('app-section');
    await waitFor(() => expect(screen.getByTestId('app-update').textContent).toBe('Update available: 1.0.4 (5)'));
    const info = screen.getByTestId('app-info').textContent!;
    expect(info).toContain('1.0.3 (4)');
    expect(info).toContain('1.0.5 (6) (failed)');
    expect(screen.getByTestId('app-running').textContent).toBe('Yes');
    expect(info).toContain('Not from Play (com.android.shell)');
    expect(info).toContain('Optimized');
    expect(info).toContain('Assistant');
    expect(screen.getByTestId('app-permissions').textContent).toContain('✓ RECORD_AUDIO');
    expect(screen.getByTestId('app-permissions').textContent).toContain('✗ CAMERA');
    // Release: only an AAB in the drop folder, so nothing to install.
    expect((screen.getByTestId('install-release') as HTMLButtonElement).disabled).toBe(true);
    expect(sec).toBeTruthy();
  });

  it('Install latest debug asks first (file, version, size), then installs that file from the drop folder', async () => {
    withApps();
    useAndroidShared.setState({ pkg: { S1: 'com.example.app' } });
    render(view());
    setDevices([PIXEL]);
    await waitFor(() => expect((screen.getByTestId('install-debug') as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(screen.getByTestId('install-debug'));
    const c = (await screen.findByTestId('install-confirm')).textContent!;
    expect(c).toContain('app-debug.apk');
    expect(c).toContain('1.0.4 (5)');
    expect(c).toContain('5.2 MB');
    expect(posts(`/api/android/devices/${SER}/install`)).toHaveLength(0);
    fireEvent.click(screen.getByTestId('install-go'));
    await waitFor(() => expect(screen.getByTestId('app-note').textContent).toContain('Installed 1.0.4 (5) on the phone.'));
    expect(posts(`/api/android/devices/${SER}/install`)[0].body).toEqual({ package: 'com.example.app', build: '5-20261011T120000', file: 'app-debug.apk' });
  });

  it('after an install the picker reads the phone\'s apps again: no more "not on the phone"', async () => {
    let installed = false;
    withApps((p) => {
      if (p.endsWith('/packages')) return { packages: installed ? ['com.example.app', 'net.other.thing'] : ['net.other.thing'] };
      if (p === `/api/android/devices/${SER}/apps/com.example.app`) return installed ? ON_PHONE : { package: 'com.example.app', installed: false };
      if (p === `/api/android/devices/${SER}/install`) { installed = true; return { ok: true, output: 'Success', message: 'Installed.' }; }
      return undefined;
    });
    useAndroidShared.setState({ pkg: { S1: 'com.example.app' } });
    render(view());
    setDevices([PIXEL]);
    const appPicker = async () => { fireEvent.click(screen.getByRole('combobox', { name: 'App' })); return (await screen.findByRole('listbox')).textContent!; };
    await waitFor(() => expect((screen.getByTestId('install-debug') as HTMLButtonElement).disabled).toBe(false));
    expect(await appPicker()).toContain('com.example.app (not on the phone; in the drop folder)');
    fireEvent.click(screen.getByRole('combobox', { name: 'App' })); // close it
    const before = calls.filter((c) => c.path.endsWith('/packages')).length;
    fireEvent.click(screen.getByTestId('install-debug'));
    fireEvent.click(await screen.findByTestId('install-go'));
    await waitFor(() => expect(screen.getByTestId('app-note').textContent).toContain('Installed 1.0.4 (5) on the phone.'));
    await waitFor(() => expect(calls.filter((c) => c.path.endsWith('/packages')).length).toBe(before + 1));
    await appPicker();
    await waitFor(() => expect(screen.getByRole('listbox').textContent).not.toContain('com.example.app (not on the phone'));
    expect(screen.getByRole('listbox').textContent).toContain('com.new.one (not on the phone; in the drop folder)'); // still true for that one
  });

  it('a failed install leaves the picker\'s list alone', async () => {
    withApps((p) => (p === `/api/android/devices/${SER}/install` ? { ok: false, output: 'Failure', message: 'The install failed.' } : undefined));
    useAndroidShared.setState({ pkg: { S1: 'com.example.app' } });
    render(view());
    setDevices([PIXEL]);
    await waitFor(() => expect((screen.getByTestId('install-debug') as HTMLButtonElement).disabled).toBe(false));
    const before = calls.filter((c) => c.path.endsWith('/packages')).length;
    fireEvent.click(screen.getByTestId('install-debug'));
    fireEvent.click(await screen.findByTestId('install-go'));
    await screen.findByTestId('app-output');
    expect(calls.filter((c) => c.path.endsWith('/packages')).length).toBe(before);
  });

  it('a failed install shows what the phone said, word for word', async () => {
    const output = 'Performing Streamed Install\nadb: failed to install app-debug.apk: Failure [INSTALL_FAILED_UPDATE_INCOMPATIBLE: Existing package com.example.app signatures do not match newer version; ignoring!]';
    withApps((p) => (p === `/api/android/devices/${SER}/install` ? { ok: false, output, message: 'The phone has this app signed with a different key.' } : undefined));
    useAndroidShared.setState({ pkg: { S1: 'com.example.app' } });
    render(view());
    setDevices([PIXEL]);
    await waitFor(() => expect((screen.getByTestId('install-debug') as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(screen.getByTestId('install-debug'));
    fireEvent.click(await screen.findByTestId('install-go'));
    const out = await screen.findByTestId('app-output');
    expect(out.textContent).toBe(output);
    expect(screen.getByTestId('app-note').textContent).toContain('signed with a different key');
  });

  it('Launch and Stop post to the app on that phone', async () => {
    withApps();
    useAndroidShared.setState({ pkg: { S1: 'com.example.app' } });
    render(view());
    setDevices([PIXEL]);
    await waitFor(() => expect((screen.getByTestId('app-launch') as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(screen.getByTestId('app-launch'));
    await waitFor(() => expect(screen.getByTestId('app-note').textContent).toBe('Started.'));
    fireEvent.click(screen.getByTestId('app-stop'));
    await waitFor(() => expect(screen.getByTestId('app-note').textContent).toBe('Stopped.'));
    expect(posts(`/api/android/devices/${SER}/apps/com.example.app/launch`)).toHaveLength(1);
    expect(posts(`/api/android/devices/${SER}/apps/com.example.app/stop`)).toHaveLength(1);
  });

  it('an app in the drop folder but not on the phone: "Not installed", Launch/Stop off, Install on', async () => {
    withApps((p) => (p === `/api/android/devices/${SER}/apps/com.example.app` ? { package: 'com.example.app', installed: false } : undefined));
    useAndroidShared.setState({ pkg: { S1: 'com.example.app' } });
    render(view());
    setDevices([PIXEL]);
    await waitFor(() => expect(screen.getByTestId('app-update').textContent).toBe('Not installed. Latest build: 1.0.4 (5)'));
    expect((screen.getByTestId('app-launch') as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByTestId('install-debug') as HTMLButtonElement).disabled).toBe(false);
    expect(screen.queryByTestId('app-permissions')).toBeNull();
  });

  it('the phone could not be read: the error, and no "Not installed" claim', async () => {
    withApps((p) => { if (p === `/api/android/devices/${SER}/apps/com.example.app`) throw new Error('Could not read the app from the phone.'); return undefined; });
    useAndroidShared.setState({ pkg: { S1: 'com.example.app' } });
    render(view());
    setDevices([PIXEL]);
    await waitFor(() => expect(screen.getByTestId('app-section').textContent).toContain('Could not read the app from the phone.'));
    // The drop folder was read too (the debug APK can be installed), but nothing is said about the phone's version.
    await waitFor(() => expect((screen.getByTestId('install-debug') as HTMLButtonElement).disabled).toBe(false));
    expect(screen.queryByTestId('app-update')).toBeNull();
  });

  it('no phone: "Or use an emulator" lists the emulators with Start and a running one\'s Stop', async () => {
    withApps((p) => {
      if (p === '/api/android/emulators') return [{ name: 'cw-test', target: 'android-35', running: null }, { name: 'other', target: null, running: 'emulator-5586' }];
      if (p === '/api/android/emulators/cw-test/start') return { serial: 'emulator-5584' };
      if (p === '/api/android/emulators/other/stop') return { ok: true, serial: 'emulator-5586', output: '' };
      return undefined;
    });
    render(view());
    const row = await screen.findByTestId('avd-cw-test');
    expect(screen.getByTestId('emulators').textContent).toContain('Or use an emulator');
    fireEvent.click(within(row).getByRole('button', { name: 'Start' }));
    await screen.findByText(/Starting cw-test \(emulator-5584\)/);
    expect(posts('/api/android/emulators/cw-test/start')).toHaveLength(1);
    fireEvent.click(within(screen.getByTestId('avd-other')).getByRole('button', { name: 'Stop' }));
    await screen.findByText('other stopped.');
    expect(posts('/api/android/emulators/other/stop')).toHaveLength(1);
  });

  it('a starting emulator says so; a connected one shows "Emulator" and Stop emulator, not "Debugging is ON"', async () => {
    const EMU: AndroidDevice = { serial: 'emulator-5584', state: 'offline', model: 'sdk_gphone64_x86_64', wireless: false };
    withApps((p) => {
      if (p === '/api/android/emulators') return [{ name: 'cw-test', target: 'android-35', running: 'emulator-5584' }];
      if (p === '/api/android/emulators/cw-test/stop') { setDevices([]); return { ok: true, serial: 'emulator-5584', output: '' }; }
      return undefined;
    });
    render(view());
    setDevices([EMU]);
    expect(screen.getByText(/The emulator is starting/)).toBeTruthy();
    setDevices([{ ...EMU, state: 'device' }]);
    expect(screen.getByTestId('phone-kind').textContent).toBe('emulator-5584 · Emulator');
    expect(screen.queryByTestId('debugging-on')).toBeNull();
    expect(screen.queryByTestId('turn-off')).toBeNull();
    await waitFor(() => expect(screen.getByTestId('phone-name').textContent).toBe('cw-test'));
    await waitFor(() => expect((screen.getByTestId('stop-emulator') as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(screen.getByTestId('stop-emulator'));
    await waitFor(() => expect(screen.getByTestId('phone-note').textContent).toBe('Emulator cw-test stopped.'));
    expect(posts('/api/android/emulators/cw-test/stop')).toHaveLength(1);
    expect(posts('/api/android/disconnect')).toHaveLength(0);
  });

  /* ---------------- the test phone ---------------- */

  const TP = `/api/android/devices/${SPARE.serial}/test-phone`;
  const testSwitch = () => screen.getByTestId('test-phone-switch') as HTMLInputElement;

  it('Test phone switch: on asks first, naming the phone (maker and model, USB, serial number), then marks it; off needs no confirm', async () => {
    withApps((p) => (p === TP ? { ok: true } : undefined));
    render(view());
    setDevices([SPARE]);
    expect(testSwitch().checked).toBe(false);
    await waitFor(() => expect(screen.getByTestId('phone-name').textContent).toBe('democorp Demo Phone 10'));
    fireEvent.click(testSwitch());
    const c = await screen.findByTestId('test-phone-confirm');
    expect(c.textContent).toContain('Mark Demo Phone 10 as the test phone? CodeWorks will allow Uninstall and Clear app data on it, and app sessions may use it');
    expect(c.textContent).toContain('Only do this for the spare phone, never your daily one.');
    // Like the Uninstall confirm: which phone (as the heading names it), how it is connected, its serial number (over
    // USB, adb names the phone by it).
    expect(within(c).getByText('democorp Demo Phone 10')).toBeTruthy();
    expect(within(c).getByText('by USB')).toBeTruthy();
    expect(within(c).getByText('Serial number')).toBeTruthy();
    expect(within(c).getByText(SPARE.serial)).toBeTruthy();
    expect(c.textContent).not.toContain('adb serial');
    expect(posts(TP)).toHaveLength(0);
    fireEvent.click(screen.getByTestId('test-phone-go'));
    await waitFor(() => expect(posts(TP).map((x) => x.body)).toEqual([{ on: true }]));
    await waitFor(() => expect(testSwitch().checked).toBe(true));
    // The server's broadcast: now marked.
    setDevices([{ ...SPARE, testPhone: true, phoneId: SPARE.serial }]);
    expect(screen.queryByTestId('test-phone-confirm')).toBeNull();
    fireEvent.click(testSwitch());
    expect(screen.queryByTestId('test-phone-confirm')).toBeNull();
    await waitFor(() => expect(posts(TP).map((x) => x.body)).toEqual([{ on: true }, { on: false }]));
  });

  it('Test phone: Cancel marks nothing; a refusal shows the server\'s words and leaves it off', async () => {
    const NO_ID = 'This phone doesn\'t give out a serial number (the ID built into the phone), so CodeWorks can\'t tell it apart from other phones and won\'t mark it as the test phone.';
    withApps((p) => { if (p === TP) throw new ApiError(409, NO_ID); return undefined; });
    render(view());
    setDevices([SPARE]);
    fireEvent.click(testSwitch());
    fireEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.queryByTestId('test-phone-confirm')).toBeNull());
    expect(posts(TP)).toHaveLength(0);
    expect(testSwitch().checked).toBe(false);
    fireEvent.click(testSwitch());
    fireEvent.click(await screen.findByTestId('test-phone-go'));
    await waitFor(() => expect(screen.getByTestId('test-phone-error').textContent).toBe(NO_ID));
    expect(testSwitch().checked).toBe(false);
  });

  it('a phone that isn\'t ready (unauthorized) can\'t be marked, and the switch says why', () => {
    render(view());
    setDevices([{ ...SPARE, state: 'unauthorized' }]);
    expect(testSwitch().disabled).toBe(true);
    expect(testSwitch().title).toBe('The phone has to be connected and ready (see below): CodeWorks asks it for its serial number, the ID built into the phone, to remember it.');
  });

  it('not ready: a marked phone\'s switch says it can be turned off once the phone is ready; a phone on Wi-Fi has only its caption', () => {
    render(view());
    setDevices([{ ...MARKED, state: 'offline' }]);
    expect(testSwitch().checked).toBe(true);
    expect(testSwitch().disabled).toBe(true);
    expect(testSwitch().title).toBe('The phone has to be connected and ready (see below) before it can be turned off.');
    setDevices([{ ...PIXEL, state: 'offline' }]);
    expect(testSwitch().checked).toBe(false);
    expect(testSwitch().disabled).toBe(true);
    expect(testSwitch().title).toBe('');
    expect(screen.getByTestId('test-phone-row').textContent).toContain('Mark the test phone while it\'s plugged in by USB (your daily phone uses Wi-Fi).');
  });

  it('a phone that isn\'t answering: the hint fits how it is connected (the USB cable, or the Wi-Fi)', () => {
    render(view());
    setDevices([{ ...MARKED, state: 'offline' }]);
    expect(screen.getByText('The phone isn\'t answering. Check the USB cable, and that USB debugging is still on.')).toBeTruthy();
    setDevices([{ ...PIXEL, state: 'offline' }]);
    expect(screen.getByText('The phone isn\'t answering. Check that it is on the Wi-Fi and Wireless debugging is still on.')).toBeTruthy();
    expect(screen.queryByText(/USB cable/)).toBeNull();
  });

  it('a phone on Wi-Fi can\'t be marked (the daily phone connects that way), but a marked one on Wi-Fi can be turned off', async () => {
    withApps((p) => (p.endsWith('/test-phone') ? { ok: true } : undefined));
    render(view());
    setDevices([PIXEL]);
    expect(testSwitch().checked).toBe(false);
    expect(testSwitch().disabled).toBe(true);
    expect(screen.getByTestId('test-phone-row').textContent).toContain('Mark the test phone while it\'s plugged in by USB (your daily phone uses Wi-Fi).');
    // The spare, marked over USB, now connected over Wi-Fi: off works over any connection, with no confirm.
    const SPARE_WIFI: AndroidDevice = { ...SPARE, serial: '192.168.201.108:37000', wireless: true, testPhone: true, phoneId: SPARE.serial };
    setDevices([SPARE_WIFI]);
    expect(testSwitch().checked).toBe(true);
    expect(testSwitch().disabled).toBe(false);
    fireEvent.click(testSwitch());
    expect(screen.queryByTestId('test-phone-confirm')).toBeNull();
    await waitFor(() => expect(posts(`/api/android/devices/${encodeURIComponent(SPARE_WIFI.serial)}/test-phone`).map((x) => x.body)).toEqual([{ on: false }]));
    await waitFor(() => expect(testSwitch().checked).toBe(false));
    expect(testSwitch().disabled).toBe(true);
    expect(posts(`/api/android/devices/${SER}/test-phone`)).toHaveLength(0);
  });

  it('an emulator can be marked too: its caption and the confirm say "emulator" (its ID, nothing plugged in)', async () => {
    const EMU: AndroidDevice = { serial: 'emulator-5584', state: 'device', model: 'sdk_gphone64_x86_64', wireless: false };
    render(view());
    setDevices([EMU]);
    expect(testSwitch().disabled).toBe(false);
    expect(screen.getByTestId('test-phone-row').textContent).toContain('For a test emulator: Uninstall and Clear app data then work on it.');
    expect(screen.getByTestId('test-phone-row').textContent).not.toContain('plugged in');
    fireEvent.click(testSwitch());
    const c = await screen.findByTestId('test-phone-confirm');
    expect(within(c).getByText('emulator')).toBeTruthy();
    expect(within(c).getByText('Emulator ID')).toBeTruthy();
    expect(within(c).getByText(EMU.serial)).toBeTruthy();
    expect(within(c).queryByText('Serial number')).toBeNull();
    // Emulators are never listed for app sessions: no promise about them, and no "spare phone" wording.
    expect(c.textContent).toContain('Mark sdk gphone64 x86 64 as a test emulator? CodeWorks will allow Uninstall and Clear app data on it.');
    expect(c.textContent).not.toContain('app sessions');
  });

  it('marking: an answer that comes back after another phone was picked stays with its own phone', async () => {
    // Two phones plugged in by USB, so the other phone's switch can be used too.
    const OTHER: AndroidDevice = { serial: 'DEMO00002', state: 'device', model: 'Demo_Phone_7', wireless: false };
    let held = deferred();
    withApps((p) => (p === TP ? held.promise : undefined));
    render(view());
    setDevices([SPARE, OTHER]);
    expect(screen.getByTestId('phone-kind').textContent).toBe(`${SPARE.serial} · USB`);
    const markThenPickOther = async (n: number) => {
      fireEvent.click(testSwitch());
      fireEvent.click(await screen.findByTestId('test-phone-go'));
      expect(posts(TP)).toHaveLength(n);
      await pickPhone(/DEMO00002/);
      // While the spare's request runs, the other phone's switch is its own: off, and free to use.
      expect(screen.getByTestId('phone-kind').textContent).toBe(`${OTHER.serial} · USB`);
      expect(testSwitch().checked).toBe(false);
      expect(testSwitch().disabled).toBe(false);
    };
    await markThenPickOther(1);
    await act(async () => { held.resolve({ ok: true }); await held.promise; });
    expect(testSwitch().checked).toBe(false);
    expect(testSwitch().disabled).toBe(false);
    expect(screen.getByTestId('test-phone-row').textContent).toContain('For the spare phone that stays plugged in.');
    expect(screen.queryByTestId('test-phone-error')).toBeNull();
    // Refused this time: the refusal doesn't land on the other phone either.
    held = deferred();
    await pickPhone(/TEST12345/);
    await markThenPickOther(2);
    await act(async () => { held.reject(new ApiError(409, 'CodeWorks couldn\'t ask this phone for its serial number.')); await held.promise.catch(() => undefined); });
    expect(screen.queryByTestId('test-phone-error')).toBeNull();
    expect(testSwitch().checked).toBe(false);
    expect(posts(`/api/android/devices/${OTHER.serial}/test-phone`)).toHaveLength(0);
  });

  it('the test phone: a "Test phone" chip instead of the red "Debugging is ON", and Turn off debugging as a plain button', () => {
    render(view());
    setDevices([SPARE]);
    expect(screen.getByTestId('debugging-on')).toBeTruthy();
    expect(screen.queryByTestId('test-phone-chip')).toBeNull();
    expect(screen.getByTestId('turn-off').style.background).toBe('rgb(220, 38, 38)');
    setDevices([{ ...SPARE, testPhone: true }]);
    expect(screen.getByTestId('test-phone-chip').textContent).toBe('Test phone');
    expect(screen.queryByTestId('debugging-on')).toBeNull();
    expect(screen.getByTestId('turn-off').textContent).toBe('Turn off debugging & disconnect');
    expect(screen.getByTestId('turn-off').style.background).toBe('');
    expect(testSwitch().checked).toBe(true);
  });

  it('a marked emulator shows the chip too', () => {
    render(view());
    setDevices([{ serial: 'emulator-5584', state: 'device', model: 'sdk_gphone64_x86_64', wireless: false, testPhone: true }]);
    expect(screen.getByTestId('test-phone-chip')).toBeTruthy();
    expect(screen.getByTestId('stop-emulator')).toBeTruthy();
  });

  it('the test phone (USB) and the everyday phone (Wi-Fi), in adb\'s order: the window shows the everyday phone, Turn off is for it', async () => {
    render(view());
    setDevices([{ ...SPARE, testPhone: true }, PIXEL]);
    expect(screen.getByTestId('phone-kind').textContent).toBe(`${PIXEL.serial} · Wi-Fi`);
    expect(screen.getByTestId('debugging-on')).toBeTruthy();
    fireEvent.click(screen.getByTestId('turn-off'));
    await waitFor(() => expect(posts('/api/android/disconnect').map((c) => c.body)).toEqual([{ serial: PIXEL.serial, turnOff: true }]));
    // Picking the spare here picks it for the worksheet (the Logcat window follows).
    await pickPhone(/TEST12345/);
    expect(screen.getByTestId('phone-kind').textContent).toBe(`${SPARE.serial} · USB`);
    expect(useAndroidShared.getState().serial).toEqual({ S1: SPARE.serial });
  });

  it('Uninstall and Clear app data don\'t exist on a phone that isn\'t the test phone', async () => {
    withApps();
    useAndroidShared.setState({ pkg: { S1: 'com.example.app' } });
    render(view());
    setDevices([PIXEL]);
    await waitFor(() => expect((screen.getByTestId('app-launch') as HTMLButtonElement).disabled).toBe(false));
    expect(screen.queryByTestId('app-uninstall')).toBeNull();
    expect(screen.queryByTestId('app-clear')).toBeNull();
  });

  it('on the test phone: Uninstall asks (app and phone), posts, says which app left which phone, shows adb\'s words and reads the app again', async () => {
    let gone = false;
    withApps((p) => {
      if (p === SPARE_APP) return gone ? { package: 'com.example.app', installed: false } : ON_PHONE;
      if (p === `${SPARE_APP}/uninstall`) { gone = true; return { ok: true, message: 'Uninstalled.', output: 'Success' }; }
      return undefined;
    });
    useAndroidShared.setState({ pkg: { S1: 'com.example.app' } });
    render(view());
    setDevices([{ ...SPARE, testPhone: true }]);
    await waitFor(() => expect(enabled('app-uninstall')).toBe(true));
    fireEvent.click(screen.getByTestId('app-uninstall'));
    const c = (await screen.findByTestId('uninstall-confirm')).textContent!;
    expect(c).toContain('com.example.app');
    expect(c).toContain('Demo Phone 10');
    expect(c).toContain(SPARE.serial);
    expect(posts(`${SPARE_APP}/uninstall`)).toHaveLength(0);
    const reads = calls.filter((x) => x.path === SPARE_APP).length;
    fireEvent.click(screen.getByTestId('uninstall-go'));
    await waitFor(() => expect(screen.getByTestId('app-output').textContent).toBe('Success'));
    expect(screen.getByTestId('app-note').textContent).toContain('Uninstalled com.example.app from Demo Phone 10.');
    expect(screen.getByTestId('app-note').getAttribute('data-intent')).toBe('success');
    expect(posts(`${SPARE_APP}/uninstall`)).toHaveLength(1);
    await waitFor(() => expect(calls.filter((x) => x.path === SPARE_APP).length).toBeGreaterThan(reads));
    await waitFor(() => expect(screen.getByTestId('app-info').textContent).toContain('Not installed'));
  });

  it('on the test phone: Clear app data asks, posts, and shows adb\'s words as an error when adb fails', async () => {
    withApps((p) => (p === `${SPARE_APP}/clear` ? { ok: false, message: 'adb said no.', output: 'Failed' } : undefined));
    useAndroidShared.setState({ pkg: { S1: 'com.example.app' } });
    render(view());
    setDevices([{ ...SPARE, testPhone: true }]);
    await waitFor(() => expect(enabled('app-clear')).toBe(true));
    fireEvent.click(screen.getByTestId('app-clear'));
    const c = (await screen.findByTestId('clear-confirm')).textContent!;
    expect(c).toContain('com.example.app');
    expect(c).toContain('Demo Phone 10');
    fireEvent.click(screen.getByTestId('clear-go'));
    await waitFor(() => expect(screen.getByTestId('app-output').textContent).toBe('Failed'));
    expect(screen.getByTestId('app-note').textContent).toContain('adb said no.');
    expect(screen.getByTestId('app-note').getAttribute('data-intent')).toBe('error');
    expect(posts(`${SPARE_APP}/clear`)).toHaveLength(1);
    expect(posts(`${SPARE_APP}/uninstall`)).toHaveLength(0);
  });

  it('refusals the server throws show as errors, word for word: not the test phone (Uninstall), a system app (Clear app data)', async () => {
    const NOT_TEST = 'Uninstall and Clear app data only work on the phone marked as the test phone; your daily phone is never touched this way.';
    const SYSTEM = 'com.example.app is a system app (part of Android or the phone\'s maker). Only apps someone installed can be uninstalled or have their data cleared.';
    withApps((p) => {
      if (p === `${SPARE_APP}/uninstall`) throw new ApiError(403, NOT_TEST);
      if (p === `${SPARE_APP}/clear`) throw new ApiError(403, SYSTEM);
      return undefined;
    });
    useAndroidShared.setState({ pkg: { S1: 'com.example.app' } });
    render(view());
    setDevices([{ ...SPARE, testPhone: true }]);
    for (const [what, text] of [['uninstall', NOT_TEST], ['clear', SYSTEM]] as const) {
      await waitFor(() => expect(enabled(`app-${what}`)).toBe(true));
      fireEvent.click(screen.getByTestId(`app-${what}`));
      fireEvent.click(await screen.findByTestId(`${what}-go`));
      await waitFor(() => expect(screen.getByTestId('app-note').textContent).toBe(text));
      expect(screen.getByTestId('app-note').getAttribute('data-intent')).toBe('error');
      expect(screen.queryByTestId('app-output')).toBeNull();
    }
    expect(enabled('app-uninstall')).toBe(true);
    expect(enabled('app-clear')).toBe(true);
  });

  it('the Uninstall confirm closes when the phone stops being the test phone, and doesn\'t come back when it is marked again', async () => {
    withApps();
    useAndroidShared.setState({ pkg: { S1: 'com.example.app' } });
    render(view());
    const MARKED: AndroidDevice = { ...SPARE, testPhone: true };
    setDevices([MARKED]);
    await waitFor(() => expect(enabled('app-uninstall')).toBe(true));
    fireEvent.click(screen.getByTestId('app-uninstall'));
    await screen.findByTestId('uninstall-confirm');
    setDevices([SPARE]); // unmarked from another window
    expect(screen.queryByTestId('uninstall-confirm')).toBeNull();
    expect(screen.queryByTestId('uninstall-go')).toBeNull();
    setDevices([MARKED]);
    expect(screen.queryByTestId('uninstall-confirm')).toBeNull();
    expect(enabled('app-uninstall')).toBe(true);
    expect(posts(`${SPARE_APP}/uninstall`)).toHaveLength(0);
  });

  it('Uninstall: an answer that comes back after the daily phone was picked stays with the test phone', async () => {
    const held = deferred();
    withApps((p) => (p === `${SPARE_APP}/uninstall` ? held.promise : undefined));
    useAndroidShared.setState({ pkg: { S1: 'com.example.app' } });
    render(view());
    setDevices([{ ...SPARE, testPhone: true }, PIXEL]);
    // The window opens on the daily phone (the one the red badge names): pick the test phone.
    expect(screen.getByTestId('phone-kind').textContent).toBe(`${PIXEL.serial} · Wi-Fi`);
    await pickPhone(/TEST12345/);
    await waitFor(() => expect(enabled('app-uninstall')).toBe(true));
    fireEvent.click(screen.getByTestId('app-uninstall'));
    fireEvent.click(await screen.findByTestId('uninstall-go'));
    expect(posts(`${SPARE_APP}/uninstall`)).toHaveLength(1);
    await pickPhone(/Demo Phone 9/);
    // While the test phone's request runs, the daily phone's buttons are its own.
    await waitFor(() => expect(enabled('app-launch')).toBe(true));
    await act(async () => { held.resolve({ ok: true, message: 'Uninstalled.', output: 'Success' }); await held.promise; });
    // The daily phone shows nothing about it, and its buttons stay usable.
    expect(screen.getByTestId('phone-kind').textContent).toBe(`${PIXEL.serial} · Wi-Fi`);
    expect(screen.queryByTestId('app-note')).toBeNull();
    expect(screen.queryByTestId('app-uninstall')).toBeNull();
    expect(enabled('app-launch')).toBe(true);
    expect(enabled('app-stop')).toBe(true);
    expect(enabled('install-debug')).toBe(true);
    expect(posts(`/api/android/devices/${SER}/apps/com.example.app/uninstall`)).toHaveLength(0);
  });

  /* ---------------- adding a phone or emulator while one is shown ---------------- */

  it('"Add a phone or emulator" brings back pairing and the emulators next to a phone, and Back returns', async () => {
    render(view());
    setDevices([SPARE]);
    expect(screen.getByTestId('phone-kind').textContent).toContain(SPARE.serial);
    fireEvent.click(screen.getByTestId('phone-add'));
    expect(screen.getByText('Connect another phone')).toBeTruthy();
    expect(await screen.findByTestId('emulators')).toBeTruthy();
    expect(screen.getByRole('button', { name: /Show QR code/ })).toBeTruthy();
    expect(screen.queryByTestId('phone-kind')).toBeNull();
    // Wi-Fi is for Wireless debugging; the spare test phone gets its own line about USB (aimed at it alone).
    expect(screen.getByText(new RegExp(`For Wireless debugging, the phone has to be on your home Wi-Fi \\(${LAN}\\)\\.`))).toBeTruthy();
    expect(screen.getByTestId('spare-usb').textContent).toBe('The spare test phone connects by USB instead: turn on USB debugging in its Developer options, plug it in and tap '
      + 'Allow on the phone; it then shows up here by itself. Your daily phone stays on Wireless debugging.');
    fireEvent.click(screen.getByTestId('phone-back'));
    expect(screen.getByTestId('phone-kind').textContent).toContain(SPARE.serial);
  });

  it('a phone that connects while adding (on Wi-Fi, or plugged in by USB) is shown at once, and picked for the worksheet', async () => {
    render(view());
    setDevices([MARKED]);
    fireEvent.click(screen.getByTestId('phone-add'));
    // The daily phone, paired before, back by itself once its Wireless debugging is on.
    setDevices([MARKED, PIXEL]);
    await waitFor(() => expect(screen.getByTestId('phone-kind').textContent).toBe(`${PIXEL.serial} · Wi-Fi`));
    expect(screen.queryByTestId('phone-back')).toBeNull();
    expect(useAndroidShared.getState().serial.S1).toBe(PIXEL.serial);
    // A phone plugged in by USB, still asking whether to allow debugging.
    fireEvent.click(screen.getByTestId('phone-add'));
    setDevices([MARKED, { serial: 'DEMO00002', state: 'unauthorized', wireless: false }, PIXEL]);
    await waitFor(() => expect(screen.getByTestId('phone-kind').textContent).toBe('DEMO00002 · USB'));
    expect(screen.getByText(/answer it on the phone/)).toBeTruthy();
    expect(useAndroidShared.getState().serial.S1).toBe('DEMO00002');
  });

  it('while adding, an emulator that Start there started is shown as soon as it is listed (also before Start answers), and picked', async () => {
    const held = deferred();
    withApps((p) => {
      if (p === '/api/android/emulators') return [{ name: 'cw-test', target: 'android-36', running: null }, { name: 'cw-two', target: 'android-36', running: null }];
      if (p === '/api/android/emulators/cw-test/start') return { serial: 'emulator-5584' };
      if (p === '/api/android/emulators/cw-two/start') return held.promise;
      return undefined;
    });
    render(view());
    setDevices([MARKED]);
    fireEvent.click(screen.getByTestId('phone-add'));
    fireEvent.click(within(await screen.findByTestId('avd-cw-test')).getByRole('button', { name: 'Start' }));
    await screen.findByText(/Starting cw-test \(emulator-5584\)/);
    expect(screen.getByText('Connect another phone')).toBeTruthy(); // not listed yet
    const EMU: AndroidDevice = { serial: 'emulator-5584', state: 'offline', model: 'sdk_gphone64_x86_64', wireless: false };
    setDevices([MARKED, EMU]);
    await waitFor(() => expect(screen.getByTestId('phone-kind').textContent).toBe('emulator-5584 · Emulator'));
    expect(useAndroidShared.getState().serial.S1).toBe('emulator-5584');
    // adb lists the next one before Start answers: it is shown once Start says it is that one.
    fireEvent.click(screen.getByTestId('phone-add'));
    fireEvent.click(within(await screen.findByTestId('avd-cw-two')).getByRole('button', { name: 'Start' }));
    setDevices([MARKED, EMU, { ...EMU, serial: 'emulator-5586' }]);
    expect(screen.getByText('Connect another phone')).toBeTruthy();
    await act(async () => { held.resolve({ serial: 'emulator-5586' }); await held.promise; });
    await waitFor(() => expect(screen.getByTestId('phone-kind').textContent).toBe('emulator-5586 · Emulator'));
    expect(useAndroidShared.getState().serial.S1).toBe('emulator-5586');
  });

  it('while adding, an emulator started elsewhere (an app session\'s tests) leaves the panel, the typed form and the pick alone', async () => {
    render(view());
    setDevices([MARKED, PIXEL]);
    await pickPhone(/TEST12345/);
    fireEvent.click(screen.getByTestId('phone-add'));
    fireEvent.change(screen.getByLabelText('IP address'), { target: { value: '192.168.201.103' } });
    fireEvent.change(screen.getByLabelText('Port'), { target: { value: '37099' } });
    setDevices([MARKED, PIXEL, { serial: 'emulator-5554', state: 'offline', model: 'sdk_gphone64_x86_64', wireless: false }]);
    expect(screen.getByText('Connect another phone')).toBeTruthy();
    expect((screen.getByLabelText('IP address') as HTMLInputElement).value).toBe('192.168.201.103');
    expect((screen.getByLabelText('Port') as HTMLInputElement).value).toBe('37099');
    expect(useAndroidShared.getState().serial).toEqual({ S1: SPARE.serial });
    // Back: the phone shown before; the emulator is in the Phone dropdown.
    fireEvent.click(screen.getByTestId('phone-back'));
    expect(screen.getByTestId('phone-kind').textContent).toBe(`${SPARE.serial} · USB`);
    fireEvent.click(screen.getByRole('combobox', { name: 'Phone' }));
    expect(await screen.findByRole('option', { name: /emulator-5554/ })).toBeTruthy();
  });

  it('no phone at all: the pairing panel, without Back or the add button (and no USB line: that one is for the spare only)', () => {
    render(view());
    expect(screen.getByText('Connect a phone')).toBeTruthy();
    expect(screen.queryByTestId('phone-back')).toBeNull();
    expect(screen.queryByTestId('phone-add')).toBeNull();
    expect(screen.getByText(new RegExp(`For Wireless debugging, the phone has to be on your home Wi-Fi \\(${LAN}\\)\\.`))).toBeTruthy();
    expect(screen.queryByTestId('spare-usb')).toBeNull();
  });

  /** The window shows the daily phone with what turns its debugging off, not the pairing panel. */
  const showsPixel = () => {
    expect(screen.queryByText('Connect another phone')).toBeNull();
    expect(screen.getByTestId('phone-kind').textContent).toBe(`${PIXEL.serial} · Wi-Fi`);
    expect(screen.getByTestId('debugging-on')).toBeTruthy();
    expect(screen.getByTestId('turn-off')).toBeTruthy();
  };

  it('the red badge shows the daily phone even while "Add a phone or emulator" is open, also after the test phone was picked', async () => {
    render(withBadge());
    setDevices([MARKED, PIXEL]); // adb's order: the test phone (USB) first
    // Nothing picked (the window shows the daily phone by itself), then the test phone picked.
    for (const before of ['', SPARE.serial]) {
      if (before) await pickPhone(/TEST12345/);
      fireEvent.click(screen.getByTestId('phone-add'));
      expect(screen.getByText('Connect another phone')).toBeTruthy();
      fireEvent.click(screen.getByTestId('android-badge'));
      showsPixel();
      expect(useAndroidShared.getState().serial).toEqual({ S1: PIXEL.serial });
    }
    await waitFor(() => expect(ensured).toEqual(['phone', 'phone']));
  });

  it('the red badge clicked again while adding on the phone it already picked (the pick doesn\'t change) still shows that phone', async () => {
    render(withBadge());
    setDevices([MARKED, PIXEL]);
    fireEvent.click(screen.getByTestId('android-badge'));
    await waitFor(() => expect(ensured).toEqual(['phone']));
    fireEvent.click(screen.getByTestId('phone-add'));
    expect(screen.getByText('Connect another phone')).toBeTruthy();
    fireEvent.click(screen.getByTestId('android-badge'));
    expect(useAndroidShared.getState().serial).toEqual({ S1: PIXEL.serial });
    showsPixel();
    await waitFor(() => expect(ensured).toEqual(['phone', 'phone']));
  });

  it('a phone picked in the Logcat window, or the badge in another worksheet, leaves "Add a phone or emulator" open (and a half-typed code)', () => {
    render(view());
    setDevices([MARKED, PIXEL]);
    fireEvent.click(screen.getByTestId('phone-add'));
    fireEvent.change(screen.getByLabelText('IP address'), { target: { value: '192.168.201.103' } });
    act(() => useAndroidShared.getState().setSerial('S1', SPARE.serial)); // the Logcat window's Phone dropdown
    act(() => useAndroidShared.getState().showPhone('S2', PIXEL.serial)); // the badge while another worksheet is active
    expect(screen.getByText('Connect another phone')).toBeTruthy();
    expect((screen.getByLabelText('IP address') as HTMLInputElement).value).toBe('192.168.201.103');
  });

  /* ---------------- the live screen ---------------- */

  /** /ws/mirror stand-in. */
  class MirrorWs {
    static OPEN = 1;
    static all: MirrorWs[] = [];
    readyState = 1;
    binaryType = 'blob';
    closed = false;
    onmessage: ((ev: { data: unknown }) => void) | null = null;
    onclose: ((ev: { code: number; reason: string }) => void) | null = null;
    constructor(public url: string) { MirrorWs.all.push(this); }
    send() {}
    close() { this.closed = true; }
  }

  it('Live without WebCodecs: says so, keeps the screenshot, opens no socket', async () => {
    MirrorWs.all = [];
    vi.stubGlobal('WebSocket', MirrorWs);
    render(view());
    setDevices([PIXEL]);
    fireEvent.click(screen.getByTestId('phone-shot'));
    await screen.findByTestId('phone-media');
    fireEvent.click(screen.getByTestId('phone-live'));
    expect(screen.getByText(/can't show the live screen/)).toBeTruthy();
    expect(screen.getByTestId('phone-media')).toBeTruthy();
    expect(screen.queryByTestId('mirror')).toBeNull();
    expect(MirrorWs.all).toHaveLength(0);
  });

  it('Live on streams the phone into the window; off closes the socket and shows the last screenshot again', async () => {
    MirrorWs.all = [];
    vi.stubGlobal('WebSocket', MirrorWs);
    vi.stubGlobal('VideoDecoder', class { configure() {} decode() {} close() {} state = 'unconfigured'; });
    vi.stubGlobal('EncodedVideoChunk', class {});
    render(view());
    setDevices([PIXEL]);
    fireEvent.click(screen.getByTestId('phone-shot'));
    await screen.findByTestId('phone-media');
    fireEvent.click(screen.getByTestId('phone-live'));
    expect(screen.getByTestId('mirror')).toBeTruthy();
    expect(screen.queryByTestId('phone-media')).toBeNull();
    expect(MirrorWs.all).toHaveLength(1);
    expect(MirrorWs.all[0].url).toMatch(/\/ws\/mirror\?serial=192\.168\.201\.103%3A41000$/);
    expect(screen.getByTestId('phone-live').getAttribute('aria-pressed')).toBe('true');
    // A screenshot while live: saved, and said so (the picture stays live).
    fireEvent.click(screen.getByTestId('phone-shot'));
    await screen.findByText(/Screenshot saved \(android-2026-10-11-1\.png\)\. Turn Live off to see it/);
    expect(screen.getByTestId('mirror')).toBeTruthy();
    fireEvent.click(screen.getByTestId('phone-live'));
    expect(MirrorWs.all[0].closed).toBe(true);
    expect(screen.queryByTestId('mirror')).toBeNull();
    expect(screen.getByTestId('phone-media')).toBeTruthy();
  });

  it('the phone leaving turns Live off (and closes its socket)', () => {
    MirrorWs.all = [];
    vi.stubGlobal('WebSocket', MirrorWs);
    vi.stubGlobal('VideoDecoder', class { configure() {} decode() {} close() {} state = 'unconfigured'; });
    vi.stubGlobal('EncodedVideoChunk', class {});
    render(view());
    setDevices([PIXEL]);
    fireEvent.click(screen.getByTestId('phone-live'));
    expect(MirrorWs.all).toHaveLength(1);
    setDevices([]);
    expect(MirrorWs.all[0].closed).toBe(true);
    expect(screen.queryByTestId('mirror')).toBeNull();
    setDevices([PIXEL]);
    expect(screen.queryByTestId('mirror')).toBeNull();
    expect((screen.getByTestId('phone-live') as HTMLButtonElement).getAttribute('aria-pressed')).toBe('false');
  });

  /* ---------------- which phone an open window keeps ---------------- */

  it('an open window stays on the test phone when the daily phone connects or leaves (Live stays on); a window opened then shows the daily phone', () => {
    MirrorWs.all = [];
    vi.stubGlobal('WebSocket', MirrorWs);
    vi.stubGlobal('VideoDecoder', class { configure() {} decode() {} close() {} state = 'unconfigured'; });
    vi.stubGlobal('EncodedVideoChunk', class {});
    const first = render(view());
    const kind = (r: { container: HTMLElement }) => within(r.container).getByTestId('phone-kind').textContent;
    setDevices([MARKED]);
    fireEvent.click(within(first.container).getByTestId('phone-live'));
    expect(MirrorWs.all).toHaveLength(1);
    setDevices([MARKED, PIXEL]);
    expect(kind(first)).toBe(`${SPARE.serial} · USB`);
    expect(within(first.container).getByTestId('phone-live').getAttribute('aria-pressed')).toBe('true');
    expect(useAndroidShared.getState().serial).toEqual({}); // nothing picked: the window keeps what it shows
    // Opened now (another Phone window, or this one closed and opened again): on the daily phone the red badge names.
    const second = render(view());
    expect(kind(second)).toBe(`${PIXEL.serial} · Wi-Fi`);
    setDevices([MARKED]);
    setDevices([MARKED, PIXEL]);
    expect(kind(first)).toBe(`${SPARE.serial} · USB`);
    expect(MirrorWs.all).toHaveLength(1);
    expect(MirrorWs.all[0].closed).toBe(false);
  });

  it('the red badge moves both the Phone and the Logcat window to the daily phone, though they stayed on the test phone', async () => {
    MirrorWs.all = [];
    vi.stubGlobal('WebSocket', MirrorWs);
    const logs = () => MirrorWs.all.filter((w) => w.url.includes('/ws/logcat?')).map((w) => decodeURIComponent(w.url.split('serial=')[1]));
    useApp.setState({ android: { devices: [MARKED], at: 1 } });
    render(withBadge(createElement(LogcatView, { session })));
    expect(screen.getByTestId('phone-kind').textContent).toBe(`${SPARE.serial} · USB`);
    expect(logs()).toEqual([SPARE.serial]);
    setDevices([MARKED, PIXEL]);
    expect(screen.getByTestId('phone-kind').textContent).toBe(`${SPARE.serial} · USB`);
    expect(logs()).toEqual([SPARE.serial]); // the log isn't wiped
    fireEvent.click(screen.getByTestId('android-badge'));
    expect(screen.getByTestId('phone-kind').textContent).toBe(`${PIXEL.serial} · Wi-Fi`);
    expect(logs()).toEqual([SPARE.serial, PIXEL.serial]);
    await waitFor(() => expect(ensured).toEqual(['phone']));
  });
});
