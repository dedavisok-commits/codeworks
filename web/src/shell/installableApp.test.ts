// @vitest-environment node
import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

// Chrome offers "Install" only once it has the app's manifest. It fetches the manifest without cookies unless the
// manifest link says crossorigin="use-credentials", and on a clean server behind Cloudflare Access (the Cloudflare door)
// a request without Access's sign-in cookie gets Access's login redirect instead of the file: no manifest, no Install
// (2026-11-11, the test server). With the attribute the sign-in cookie goes along, Access lets the request through with
// its signed pass, and CodeWorks' door check passes as it does for the page itself. The icons and sw.js are fetched with
// the cookie already (same-origin requests). A home server lets its devices in by address, so it never needed the cookie.
const web = path.join(import.meta.dirname, '../..');
const pages = { 'web/index.html': path.join(web, 'index.html'), 'web/public/phone.html': path.join(web, 'public/phone.html') };

describe('the installable app', () => {
  for (const [name, file] of Object.entries(pages)) {
    it(`${name} asks for its manifest with the sign-in cookie`, () => {
      const links = [...fs.readFileSync(file, 'utf8').matchAll(/<link\b[^>]*\brel=["']?manifest\b[^>]*>/gi)].map((m) => m[0]);
      expect(links).toHaveLength(1);
      expect(links[0]).toMatch(/\bhref="\/manifest\.webmanifest"/);
      expect(links[0]).toMatch(/\bcrossorigin="use-credentials"/);
    });
  }

  it('the manifest stays on the app\'s own address, with the icons Chrome needs', () => {
    const m = JSON.parse(fs.readFileSync(path.join(web, 'public/manifest.webmanifest'), 'utf8')) as {
      start_url: string; scope: string; display: string; icons: { src: string; sizes: string }[];
    };
    expect(m.start_url).toBe('/');
    expect(m.scope).toBe('/');
    expect(m.display).toBe('standalone');
    // Same-origin icons only: a cross-origin icon would be fetched without the cookie again.
    for (const i of m.icons) expect(i.src).toMatch(/^\/[a-z0-9-]+\.(png|svg)$/);
    expect(m.icons.map((i) => i.sizes)).toEqual(expect.arrayContaining(['192x192', '512x512']));
  });
});
