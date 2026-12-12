import { describe, it, expect, vi, afterEach } from 'vitest';
import { rewriteLocalUrl, findPaths, openLink, forgetPreviewWindow, switchesPreviewPort, LAST_PREVIEW } from './links';
import { applyEditionInfo, cleanPreviewOrigin } from './edition';

describe('the preview door on a clean server (GET /api/edition previewOrigin)', () => {
  it('local links go to the door\'s own address once the server named one; https only, nothing else', () => {
    const base = { edition: 'clean' as const, owner: 'Ann', version: '1', setup: null };
    try {
      applyEditionInfo({ ...base, previewOrigin: 'https://ann-preview.example.com' });
      // The door takes its port only from a token CodeWorks' own page asks for, so the link goes to CodeWorks first.
      const link = rewriteLocalUrl('http://localhost:5173/x', 'ann.example.com');
      expect(link).toBe('https://ann.example.com/api/preview-open?port=5173&to=%2Fx');
      expect(switchesPreviewPort(link)).toBe(true);
      for (const bad of ['http://ann-preview.example.com', 'https://evil.com/path', 'javascript:alert(1)']) {
        applyEditionInfo({ ...base, previewOrigin: bad });
        expect(cleanPreviewOrigin(), bad).toBeNull();
      }
      expect(rewriteLocalUrl('http://localhost:5173/x', 'h')).toBe('https://h:7444/__cw/port/5173?to=%2Fx');
    } finally { applyEditionInfo({ ...base, edition: 'home', owner: 'the owner', previewOrigin: null }); }
  });
});

describe('rewriteLocalUrl', () => {
  it('rewrites localhost dev-server URLs to the preview proxy', () => {
    expect(rewriteLocalUrl('http://localhost:5173/app?x=1#h', 'devbox')).toBe('https://devbox:7444/__cw/port/5173?to=%2Fapp%3Fx%3D1%23h');
    expect(rewriteLocalUrl('http://127.0.0.1:3000', '192.168.200.100')).toBe('https://192.168.200.100:7444/__cw/port/3000?to=%2F');
    expect(rewriteLocalUrl('http://0.0.0.0:8080/', 'h')).toBe('https://h:7444/__cw/port/8080?to=%2F');
  });
  it('leaves other URLs alone', () => {
    expect(rewriteLocalUrl('https://example.com/a', 'h')).toBe('https://example.com/a');
    expect(rewriteLocalUrl('not a url', 'h')).toBe('not a url');
  });
});

describe('openLink: a link opened outside the Preview window (a terminal)', () => {
  afterEach(() => { vi.restoreAllMocks(); localStorage.clear(); });
  const opened = () => {
    const urls: unknown[] = [];
    vi.spyOn(window, 'open').mockImplementation((u?: string | URL) => { urls.push(u); return null; });
    return urls;
  };
  const last = () => JSON.parse(localStorage.getItem(LAST_PREVIEW) ?? 'null') as unknown;

  it("a local address opens through the preview, and the last page shown no longer names the Preview window that opened it", () => {
    const urls = opened();
    localStorage.setItem(LAST_PREVIEW, JSON.stringify({ port: '5199', path: '/app', win: 'W1' }));
    openLink('http://localhost:8000/docs?x=1', 'box.lan', 'tab');
    expect(urls).toEqual(['https://box.lan:7444/__cw/port/8000?to=%2Fdocs%3Fx%3D1']);
    expect(last()).toEqual({ port: '5199', path: '/app' }); // the page stays: it still fills a new window's boxes
  });

  it('a link straight to the preview port switch does the same; any other link leaves the last page as it was', () => {
    const urls = opened();
    const kept = { port: '5199', path: '/app', win: 'W1' };
    for (const u of ['https://example.com/a', 'https://box.lan:7443/', 'https://box.lan:7444/app', 'not a url']) {
      localStorage.setItem(LAST_PREVIEW, JSON.stringify(kept));
      openLink(u, 'box.lan', 'tab');
      expect(last(), u).toEqual(kept);
    }
    openLink('https://box.lan:7444/__cw/port/9000?to=%2F', 'box.lan', 'tab');
    expect(last()).toEqual({ port: '5199', path: '/app' });
    expect(urls).toEqual(['https://example.com/a', 'https://box.lan:7443/', 'https://box.lan:7444/app', 'not a url', 'https://box.lan:7444/__cw/port/9000?to=%2F']);
  });

  it('switchesPreviewPort: only the proxy path that sets the port', () => {
    expect(switchesPreviewPort('https://h:7444/__cw/port/5173?to=%2F')).toBe(true);
    expect(switchesPreviewPort('http://h:7602/__cw/port/5173/')).toBe(true);
    for (const u of ['https://h:7444/', 'https://h:7444/__cw/port', 'https://h:7444/x/__cw/port/1', 'https://h:7444/__cw/port/1/x', 'nonsense']) expect(switchesPreviewPort(u), u).toBe(false);
  });

  it('forgetPreviewWindow: nothing kept, an unreadable value or blocked storage is left alone and never throws', () => {
    forgetPreviewWindow();
    expect(localStorage.getItem(LAST_PREVIEW)).toBeNull();
    localStorage.setItem(LAST_PREVIEW, '{not json');
    forgetPreviewWindow();
    expect(localStorage.getItem(LAST_PREVIEW)).toBe('{not json'); // the Preview window reads no window from it either
    localStorage.setItem(LAST_PREVIEW, JSON.stringify({ port: '5199', path: '/app', win: 'W1' }));
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('QuotaExceededError'); });
    forgetPreviewWindow(); // can't write it back without the window: it goes
    expect(localStorage.getItem(LAST_PREVIEW)).toBeNull();
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => { throw new Error('SecurityError'); });
    expect(() => forgetPreviewWindow()).not.toThrow();
  });
});

describe('findPaths', () => {
  it('finds absolute and relative paths with line numbers', () => {
    const hits = findPaths('Edited /srv/www/webapp/server/src/app.ts:42 and src/lib/x.tsx, see README.md');
    expect(hits.map((h) => [h.path, h.line])).toEqual([['/srv/www/webapp/server/src/app.ts', 42], ['src/lib/x.tsx', undefined], ['README.md', undefined]]);
  });
  it('ignores URLs and version numbers', () => {
    expect(findPaths('see https://x.com/a/b.js and v1.2.3')).toEqual([]);
  });
});
