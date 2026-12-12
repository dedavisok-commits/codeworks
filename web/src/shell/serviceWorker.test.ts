// @vitest-environment node
import { beforeEach, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

// web/public/sw.js, the service worker behind Android's "Share → CodeWorks": its own code, run in a stand-in worker
// scope with a stand-in Cache Storage. A share posts the files to /share-target; the worker parks them for the phone
// page (web/public/phone.html, see phonePage.test.ts), which picks them up once it is signed in.
const code = fs.readFileSync(path.join(import.meta.dirname, '../../public/sw.js'), 'utf8');
const ORIGIN = 'https://serverhost.tail0000.ts.net:7443';

/** The one cache the worker uses. Like the browser's, it gives its keys back in the order they were put. */
const parked = new Map<string, Response>();
const at = (key: string | Request) => new URL(typeof key === 'string' ? key : key.url, ORIGIN).href;
const cacheStorage = {
  open: async (name: string) => {
    if (name !== 'cw-share') throw new Error(`unexpected cache ${name}`);
    return {
      keys: async () => [...parked.keys()].map((u) => new Request(u)),
      put: async (key: string | Request, res: Response) => { parked.delete(at(key)); parked.set(at(key), res); },
      match: async (key: string | Request) => parked.get(at(key)),
      delete: async (key: string | Request) => parked.delete(at(key)),
    };
  },
};

/** In a service worker a relative redirect is resolved against the worker's own address; Node has no such address. */
class WorkerResponse extends Response {
  static redirect(url: string | URL, status?: number): Response { return Response.redirect(new URL(url, ORIGIN), status); }
}

type ShareEvent = { request: Pick<Request, 'url' | 'method' | 'formData'>; respondWith(answer: Promise<Response>): void };
let onFetch: (e: ShareEvent) => void;

beforeEach(() => {
  parked.clear();
  const on: Record<string, (e: ShareEvent) => void> = {};
  const scope = {
    location: new URL('/sw.js', ORIGIN),
    addEventListener: (type: string, fn: (e: ShareEvent) => void) => { on[type] = fn; },
    skipWaiting: () => undefined,
    clients: { claim: async () => undefined },
  };
  new Function('self', 'caches', 'Response', code)(scope, cacheStorage, WorkerResponse);
  onFetch = on.fetch;
});

/** The worker's answer to a request, or null when it leaves it to the network. */
function dispatch(request: ShareEvent['request']): Promise<Response> | null {
  let answer = null as Promise<Response> | null;
  onFetch({ request, respondWith: (p) => { answer = p; } });
  return answer;
}
const share = (...files: File[]) => {
  const form = new FormData();
  form.append('title', '');
  for (const f of files) form.append('files', f);
  return dispatch(new Request(`${ORIGIN}/share-target`, { method: 'POST', body: form }));
};
const opens = async (answer: Promise<Response> | null) => {
  const r = await answer;
  return r && `${r.status} ${r.headers.get('location')}`;
};
/** What waits for the phone page: each file's name, type and contents. */
const waiting = () => Promise.all([...parked.values()].map(async (r) => ({
  name: decodeURIComponent(r.headers.get('x-name') ?? ''), type: r.headers.get('content-type'), body: await r.clone().text(),
})));
const names = async () => (await waiting()).map((f) => f.name);
const file = (name: string, type = 'image/png') => new File([`contents of ${name}`], name, { type });

describe('Share → CodeWorks: the service worker parks the shared files for the phone page', () => {
  it('takes any kind of file, keeping its name and type, then opens the phone page', async () => {
    expect(await opens(share(
      new File(['%PDF-1.7'], 'Quote 2026-10.pdf', { type: 'application/pdf' }),
      new File(['ftyp'], 'screen-20261012.mp4', { type: 'video/mp4' }),
      new File(['PNG'], 'Screenshot_20261012-091500.png', { type: 'image/png' }),
      new File(['a,b'], 'Résumé final.csv', { type: 'text/csv' }),
    ))).toBe(`303 ${ORIGIN}/phone.html?shared=4`);
    expect(await waiting()).toEqual([
      { name: 'Quote 2026-10.pdf', type: 'application/pdf', body: '%PDF-1.7' },
      { name: 'screen-20261012.mp4', type: 'video/mp4', body: 'ftyp' },
      { name: 'Screenshot_20261012-091500.png', type: 'image/png', body: 'PNG' },
      { name: 'Résumé final.csv', type: 'text/csv', body: 'a,b' },
    ]);
  });

  it('a file without a type is kept as application/octet-stream, one without a name as "shared"', async () => {
    const form = new FormData();
    form.append('files', new File(['raw bytes'], 'dump.bin'));
    form.append('files', new File(['?'], ''));
    expect(await opens(dispatch({ url: `${ORIGIN}/share-target`, method: 'POST', formData: async () => form })))
      .toBe(`303 ${ORIGIN}/phone.html?shared=2`);
    expect(await waiting()).toEqual([
      { name: 'dump.bin', type: 'application/octet-stream', body: 'raw bytes' },
      { name: 'shared', type: 'application/octet-stream', body: '?' },
    ]);
  });

  it('a new share keeps the files still waiting from an earlier one (made while signed out)', async () => {
    await share(file('first.png'), file('first.pdf', 'application/pdf'));
    expect(await opens(share(file('second.txt', 'text/plain')))).toBe(`303 ${ORIGIN}/phone.html?shared=1`);
    expect(await names()).toEqual(['first.png', 'first.pdf', 'second.txt']);
  });

  it('at most 10 wait in all (one send takes 10): what does not fit is left out, and nothing waiting is dropped', async () => {
    const older = Array.from({ length: 8 }, (_, i) => `older-${i}.png`);
    await share(...older.map((n) => file(n)));
    expect(await opens(share(file('x.pdf', 'application/pdf'), file('y.pdf', 'application/pdf'), file('z.pdf', 'application/pdf'))))
      .toBe(`303 ${ORIGIN}/phone.html?shared=2`);
    expect(await names()).toEqual([...older, 'x.pdf', 'y.pdf']);
    expect(await opens(share(file('late.png')))).toBe(`303 ${ORIGIN}/phone.html?shared=0`);
    expect(await names()).toEqual([...older, 'x.pdf', 'y.pdf']);

    parked.clear();
    const twelve = Array.from({ length: 12 }, (_, i) => `shot-${i}.png`);
    expect(await opens(share(...twelve.map((n) => file(n))))).toBe(`303 ${ORIGIN}/phone.html?shared=10`);
    expect(await names()).toEqual(twelve.slice(0, 10));
  });

  it('a share without files (a link, some text) adds nothing, and what was waiting stays', async () => {
    await share(file('kept.png'));
    const form = new FormData();
    form.append('title', 'A page');
    form.append('text', 'https://example.com/');
    expect(await opens(dispatch(new Request(`${ORIGIN}/share-target`, { method: 'POST', body: form }))))
      .toBe(`303 ${ORIGIN}/phone.html?shared=0`);
    expect(await names()).toEqual(['kept.png']);
  });

  it('leaves every other request to the network', async () => {
    expect(dispatch(new Request(`${ORIGIN}/share-target`))).toBeNull();
    expect(dispatch(new Request(`${ORIGIN}/phone.html?shared=1`))).toBeNull();
    expect(dispatch(new Request(`${ORIGIN}/api/phone/send`, { method: 'POST', body: new FormData() }))).toBeNull();
    expect(dispatch(new Request('https://elsewhere.example/share-target', { method: 'POST', body: new FormData() }))).toBeNull();
    expect(parked.size).toBe(0);
  });
});
