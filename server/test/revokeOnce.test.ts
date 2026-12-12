import { describe, it, expect } from 'vitest';
import { openDb, KV } from '../src/lib/db.js';
import { Auth } from '../src/lib/auth.js';

// A change of sign-in rule (2026-10-12): the logins made under the old rule end once, at the next start,
// so every device signs in with the password; the start after that leaves the new logins alone.
describe('revokeAllOnce', () => {
  it('ends every login the first time, tells the watchers, and never again for the same mark', () => {
    const db = openDb(':memory:');
    const kv = new KV(db);
    const auth = new Auth(db);
    const a = auth.createSession(), b = auth.createSession();
    let told = 0;
    auth.onLoginsChanged(() => { told++; });
    expect(auth.revokeAllOnce(kv, 'signin-2026-10-12')).toBe(true);
    expect(auth.getSession(a.id)).toBeNull();
    expect(auth.getSession(b.id)).toBeNull();
    expect(told).toBe(1);
    const c = auth.createSession(); // a login with the password under the new rule
    expect(auth.revokeAllOnce(kv, 'signin-2026-10-12')).toBe(false); // the next start
    expect(auth.getSession(c.id)).not.toBeNull();
    expect(told).toBe(1);
    expect(auth.revokeAllOnce(kv, 'a-later-rule')).toBe(true); // a later change of rule ends them again
    expect(auth.getSession(c.id)).toBeNull();
  });
  it('remembers every mark: marks checked one after another at each start end the logins once each, then never again', () => {
    const db = openDb(':memory:');
    const kv = new KV(db);
    const auth = new Auth(db);
    kv.set('loginsRevoked', 'signin-2026-10-12'); // as the 2026-10-12 start left it: one mark, a plain string
    const a = auth.createSession();
    expect(auth.revokeAllOnce(kv, 'signin-2026-10-12')).toBe(false);
    expect(auth.getSession(a.id)).not.toBeNull();
    expect(auth.revokeAllOnce(kv, 'another-rule')).toBe(true); // a later change of rule
    expect(auth.getSession(a.id)).toBeNull();
    const b = auth.createSession();
    for (let start = 0; start < 3; start++) {
      expect(auth.revokeAllOnce(kv, 'signin-2026-10-12')).toBe(false);
      expect(auth.revokeAllOnce(kv, 'another-rule')).toBe(false);
    }
    expect(auth.getSession(b.id)).not.toBeNull();
    expect(kv.get('loginsRevoked', null)).toEqual(['signin-2026-10-12', 'another-rule']);
  });
});
