import { describe, it, expect } from 'vitest';
import { lineHit, SCOPE_SECRET } from '../src/lib/secretLine.js';
import { NAME_SECRET } from '../src/services/control/box.js';

// Fake keys are built from parts, so no real-looking secret sits in this file.
const rand = (n: number) => Array.from({ length: n }, (_, i) => 'aZ3kQ9xLm2Pw7RtY5bNc'[(i * 7) % 20]).join('');
const fakes: Record<string, string> = {
  'a DigitalOcean token': ['dop', 'v1', 'a1b2c3d4e5f60718293a4b5c6d7e8f90a1b2c3d4e5f60718293a4b5c6d7e8f9'].join('_'),
  'an Anthropic key': ['sk', 'ant', 'api03', rand(40)].join('-'),
  'a GitHub token': 'gh' + 'p_' + 'A1b2C3d4E5f6G7h8I9j0K1l2M3n4O5p6Q7r8',
  'an AWS key id': 'AK' + 'IA' + 'ABCDEFGH12345678',
  'a Resend key': ['re', 'AbCdEf12GhIj34KlMn56OpQr78StUv90'].join('_'),
  'a private key block': ['-----BEGIN', 'RSA PRIVATE KEY-----', 'MIIEowIBAAKCAQEA'].join(' '),
};

describe('console text: ordinary words, names, paths, dates and scope lists pass', () => {
  const ok = [
    'Created the token codeworks-client-servers-2026-11-12 and saved it to /home/user/.codeworks/dos/digitalocean-token',
    'Token name codeworks-client-servers-2026-11-12, expires 2027-02-10',
    'Created token codeworks-client-servers-2026-11-12',
    'Scopes: droplet:create, droplet:read, droplet:delete, vpc:read, block_storage:read, ssh_key:create, firewall:update',
    'Scopes: ssh_key:create ssh_key:read',
    'Stored in /home/user/.codeworks/dos/digitalocean-token (mode 600) on 2026-11-12',
    'Sign in with the saved password and the temporary login, then open Settings',
    'On the Welcome page: password: temporary login, then set a new password',
    'Hand the client a temporary login and password by email',
    'Token: refreshed',
    'Permissions: droplet:read, vpc:read and ssh_key:create',
    'Created token codeworks-client-servers-2026-11-12 with scopes droplet:create, droplet:read, vpc:read',
    'password: temporary login, then open the dashboard',
    'Password: new',
    'The password: temporary. It is in the email',
    'Password: temporary',
    'Password: the email we sent',
    'Scopes: droplet:create. Then saved it',
    'Scopes: droplet:create! Done',
    'Permissions: vpc:read (and droplet:read) for the client',
  ];
  for (const t of ok) it(`passes: ${t.slice(0, 60)}`, () => expect(lineHit(t, t)).toBeNull());
});

describe('console text: real-looking secrets are still refused', () => {
  for (const [name, v] of Object.entries(fakes)) {
    it(`refuses ${name}`, () => {
      expect(lineHit(v, v)).not.toBeNull();
      const t = `Saved ${v} for the project`;
      expect(lineHit(t, t)).not.toBeNull();
    });
  }
  const bad = [
    'password=Hunter2xq9',
    'password: Hunter2!xq',
    'Token: ' + 'a1B2c3D4e5F6g7H8i9J0',
    'Bearer ' + 'my-app-name-2026-11-12',
    'api_key=' + 'q8Zr3LmPw7TxY2bNc5Vd',
    'token ' + 'ab12-cd34-ef56-gh78',
    'https://admin:' + 'Sup3rS3cret' + '@example.com/x',
  ];
  for (const t of bad) it(`refuses: ${t.slice(0, 40)}`, () => expect(lineHit(t, t)).not.toBeNull());
});

// Found by review (2026-11-12): main refused each of these and the first version of this change let them through.
describe('console text: a password after a filler word is still refused', () => {
  const bad = [
    'Password: temporary welcome' + '2026',
    'Password: temporary Welcome' + '2026!',
    'Password: new Spring-Garden-' + '42',
    'password: a S3cret' + 'Pass',
    'secret: the abc123' + 'def456',
    'credentials: new admin2026' + 'pass',
    'passphrase: the purple7' + 'monkey dishwasher',
    'Secret: kept 9f8e7d6c' + '5b4a3',
    'Password:\ttemporary\tTr0ub4' + 'dor3',
    'Password: temporary\nwelcome' + '2026',
    'The password: temporary. It is welcome' + '2026',
  ];
  for (const t of bad) it(`refuses: ${JSON.stringify(t).slice(0, 50)}`, () => expect(lineHit(t, t)).not.toBeNull());
});

describe('console text: a secret-sounding name:action is not taken for a scope', () => {
  const bad = [
    'secret:access abc123' + 'def456',
    'secret:access Abc123' + 'Def456Ghi',
    'password:set Hunter2' + 'xq9',
    'token:read abc123def456' + 'ghi789',
    'pwd:set hunter2' + 'hunter2',
    'credentials:read abc123' + 'def456',
    'auth:set abc123' + 'def456',
    'private_key:get abc123' + 'def456',
    'passwd:update hunter2' + 'hunter2',
  ];
  for (const t of bad) {
    it(`refuses: ${t.slice(0, 40)}`, () => expect(lineHit(t, t)).not.toBeNull());
    const listed = `Scopes: droplet:read, ${t}`;
    it(`refuses in a scope list: ${t.slice(0, 40)}`, () => expect(lineHit(listed, listed)).not.toBeNull());
  }
});

// Found by the second review (2026-11-12): a passphrase or dictionary word right after the filler.
describe('console text: a passphrase after the filler is still refused', () => {
  const words = (...w: string[]) => w.join(' ');
  const bad = [
    'password: temporary ' + words('correct', 'horse', 'battery', 'staple'),
    'Password: temporary ' + words('Correct', 'Horse', 'Battery', 'Staple'),
    'password: the ' + 'dra' + 'gon',
    'Password: temporary ' + 'wel' + 'come',
    'password: the ' + 'hun' + 'ter',
  ];
  for (const t of bad) it(`refuses: ${t.slice(0, 50)}`, () => expect(lineHit(t, t)).not.toBeNull());
});

// Found by the second review (2026-11-12): short secret names main hides (pw, sig, dsn, cookie), and a value right against
// the pair after '/', '.', '+' or ')'.
describe('console text: a short secret name or a value stuck to a scope pair is not taken for a scope', () => {
  const v = (a: string, b: string) => a + b;
  const bad = [
    'Scopes: pw:set/' + v('Hunter2', '_x9'),
    'Scopes: pw:set/' + v('hunter2', 'xq9'),
    'Scopes: pw:set.' + v('Hunter2', 'xq9'),
    'Scopes: pw:set+' + v('Hunter2', 'xq9'),
    'Scopes: pw:set)' + v('Hunter2', 'xq9'),
    'Scopes: sig:set/' + v('Hunter2', 'xq9'),
    'Scopes: cookie:set/' + v('Hunter2', 'xq9'),
    'Scopes: dsn:read/' + v('Hunter2', 'xq9'),
    'Scopes: droplet:read/' + v('Hunter2', 'xq9'),
    'Scopes: droplet:read.' + v('Hunter2', 'xq9'),
  ];
  for (const t of bad) it(`refuses: ${t.slice(0, 50)}`, () => expect(lineHit(t, t)).not.toBeNull());
  it('treats as a secret every scope resource the shown-text check hides, except a short key alone', () => {
    const names = ['pw', 'pwd', 'sig', 'dsn', 'db_pw', 'api_sig', 'cookie', 'cookies', 'session_id', 'signature', 'conn_str',
      'connection_string', 'webhook', 'authorization', 'pass', 'passphrase', 'droplet', 'vpc', 'block_storage', 'firewall', 'keyboard', 'signal'];
    for (const n of names) expect(SCOPE_SECRET.test(n), n).toBe(NAME_SECRET.test(n));
    // The one difference, on purpose: ssh_key:create is a public key's scope. key:read is still kept (a secret's word).
    expect(SCOPE_SECRET.test('ssh_key')).toBe(false);
    for (const t of ['Scopes: key:read/' + 'Hunter2' + 'xq9', 'Scopes: session:set/' + 'Hunter2' + 'xq9']) expect(lineHit(t, t), t).not.toBeNull();
  });
});

describe('console text: only a dated token name after "Token" passes', () => {
  const bad = [
    'Token ab-cd-12-34-' + 'ef-56',
    'Token zz-qp-mx-17-' + '42-08',
    'Token xq-zk-pw-81-' + '77-qa-93',
    'Basic admin-hunter-' + '2026',
    'Digest root-toor-' + '99-88',
    'Token pass-word-' + '2026-11-12',
    'Token my-app-' + '2026',
    'Basic my-app-name-' + '2026-11-12',
    'Digest my-app-name-' + '2026-11-12',
    'Token ab-cd-' + '2026-11-12',
  ];
  for (const t of bad) it(`refuses: ${t.slice(0, 40)}`, () => expect(lineHit(t, t)).not.toBeNull());
});

describe('console text: the check stays quick on a long text', () => {
  it('reads 64 KB of "password: the" words quickly', () => {
    const t = 'password: the word '.repeat(Math.floor(60_000 / 19));
    const at = Date.now();
    lineHit(t, t);
    expect(Date.now() - at).toBeLessThan(2000);
  });
  it('refuses a password after a long run of prose in the window', () => {
    const t = 'password: the ' + 'x'.repeat(390) + ' welcome' + '2026';
    expect(lineHit(t, t)).not.toBeNull();
  });
});
