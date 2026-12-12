import { describe, it, expect, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';
import { BrowserHub } from '../src/services/browser.js';

/* The hub's reading of the profile, which never starts Chrome. */

/** Settings › Console helper asks "signed in?" every time it opens: that must read the profile, never start Chrome. */
describe('googleSignedIn', () => {
  let dir = '';
  afterEach(() => { if (dir) fs.rmSync(dir, { recursive: true, force: true }); });
  const profileWith = (rows: Array<[string, string]>, where = 'Default/Network/Cookies') => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cwgoogle-'));
    const file = path.join(dir, 'profile', where);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const db = new Database(file);
    db.exec('CREATE TABLE cookies (host_key TEXT, name TEXT, value TEXT, encrypted_value BLOB)');
    for (const [host, name] of rows) db.prepare("INSERT INTO cookies VALUES (?, ?, '', x'00')").run(host, name);
    db.close();
    return new BrowserHub(path.join(dir, 'profile'));
  };
  const started = (hub: BrowserHub) => { const h = hub as unknown as { context: unknown; launching: unknown }; return !!h.context || !!h.launching; };

  it('says signed in when the profile holds a Google session cookie, without starting the browser', async () => {
    const hub = profileWith([['.google.com', 'NID'], ['.google.com', '__Secure-1PSID']]);
    expect(await hub.googleSignedIn()).toBe(true);
    expect(started(hub)).toBe(false);
  });

  it('says not signed in for other cookies, another site, or no profile at all; the older cookie file place works too', async () => {
    const other = profileWith([['.google.com', 'NID'], ['.example.com', 'SID'], ['.notgoogle.com', 'SID']]);
    expect(await other.googleSignedIn()).toBe(false);
    expect(started(other)).toBe(false);
    expect(await profileWith([['accounts.google.com', 'SID']], 'Default/Cookies').googleSignedIn()).toBe(true);
    const none = new BrowserHub(path.join(os.tmpdir(), 'cwgoogle-none-' + process.pid));
    expect(await none.googleSignedIn()).toBe(false);
    expect(started(none)).toBe(false);
  });

  it('keeps the last answer when the cookie file cannot be read (Chrome is starting and holds it)', async () => {
    const hub = profileWith([['.google.com', 'SID']]);
    expect(await hub.googleSignedIn()).toBe(true);
    fs.writeFileSync(path.join(dir, 'profile', 'Default/Network/Cookies'), 'not a database');
    expect(await hub.googleSignedIn()).toBe(true);
  });
});
