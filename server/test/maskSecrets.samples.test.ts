// A sample table for maskSecrets (server/src/services/control/box.ts). (done 2026-10-18): a read-only check on 2026-10-13 ran 64 made-up samples through the masker and 41 came
// out with the secret still visible. This table keeps those shapes (and more) covered: every secret below is made up.
// Over-hiding is fine, leaking isn't, so the first table only asserts that the secret text is gone; the second table
// holds ordinary text that must come through untouched.
import { describe, expect, it } from 'vitest';
import { looksSecret } from '../src/lib/secretish.js';
import { maskSecrets, urlsToHostOnly } from '../src/services/control/box.js';
import { expectFast } from './helpers/timing.js';

// [text as it might be shown, the made-up secret that must not survive]
const SECRET_SAMPLES: Array<[string, string]> = [
  // passwords given as plain arguments
  ['sshpass -p Hunter2xq! ssh owner@192.168.200.102', 'Hunter2xq!'],
  ['sshpass -pHunter2xq! ssh owner@192.168.200.102', 'Hunter2xq!'],
  ["sshpass -p 'Hunter2 xq!' ssh box", 'Hunter2 xq!'],
  ['curl -u admin:Hunter2xq! https://example.com/api', 'Hunter2xq!'],
  ['curl -uadmin:Hunter2xq! https://example.com/api', 'Hunter2xq!'],
  ['curl --user admin:Hunter2xq! https://example.com/api', 'Hunter2xq!'],
  ['curl --user=admin:Hunter2xq! https://example.com/api', 'Hunter2xq!'],
  ["curl -u 'admin:Hunter2xq!' https://example.com/api", 'Hunter2xq!'],
  ['curl -sSu admin:Hunter2xq! https://example.com/api', 'Hunter2xq!'],
  ['curl -b "sid=Zk3qWm9RtLp2Hx" https://example.com/', 'Zk3qWm9RtLp2Hx'],
  ['redis-cli -h cache -a Hunter2xq! ping', 'Hunter2xq!'],
  ['zip -r -P Hunter2xq! backup.zip /srv/stuff', 'Hunter2xq!'],
  ['zip -PHunter2xq! backup.zip /srv/stuff', 'Hunter2xq!'],
  ['unzip -P Hunter2xq! backup.zip', 'Hunter2xq!'],
  ['7z a -pHunter2xq! backup.7z /srv/stuff', 'Hunter2xq!'],
  ['MYSQL_PWD=Hunter2xq! mysqldump shop > shop.sql', 'Hunter2xq!'],
  ['PGPASSWORD=Hunter2xq! psql -h db -U app', 'Hunter2xq!'],
  ['mysql -uroot -pHunter2xq! shop', 'Hunter2xq!'],
  ['mysqldump -u root -p"Hunter2 xq!" shop', 'Hunter2 xq!'],
  ['openssl enc -aes-256-cbc -pass pass:Hunter2xq! -in a -out b', 'Hunter2xq!'],
  ['gpg --batch --passphrase Hunter2xq! -d file.gpg', 'Hunter2xq!'],
  // names, in the five ways a name and its value can be written
  ['pwd=Hunter2xq!', 'Hunter2xq!'],
  ['pw: Hunter2xq!', 'Hunter2xq!'],
  ['{"pw":"Hunter2xq!"}', 'Hunter2xq!'],
  ['--pw Hunter2xq!', 'Hunter2xq!'],
  ['--pw=Hunter2xq!', 'Hunter2xq!'],
  ['pass=Hunter2xq!', 'Hunter2xq!'],
  ['passwd: Hunter2xq!', 'Hunter2xq!'],
  ['"password": "Hunter2xq!"', 'Hunter2xq!'],
  ['key=Zk3qWm9RtLp2Hx', 'Zk3qWm9RtLp2Hx'],
  ['key: Zk3qWm9RtLp2Hx', 'Zk3qWm9RtLp2Hx'],
  ['{"key": "Zk3qWm9RtLp2Hx"}', 'Zk3qWm9RtLp2Hx'],
  ['--key Zk3qWm9RtLp2Hx', 'Zk3qWm9RtLp2Hx'],
  ['--key=Zk3qWm9RtLp2Hx', 'Zk3qWm9RtLp2Hx'],
  ['apikey=Zk3qWm9RtLp2Hx', 'Zk3qWm9RtLp2Hx'],
  ['api_key: Zk3qWm9RtLp2Hx', 'Zk3qWm9RtLp2Hx'],
  ['--api-key Zk3qWm9RtLp2Hx', 'Zk3qWm9RtLp2Hx'],
  ['STRIPE_KEY=Zk3qWm9RtLp2Hx', 'Zk3qWm9RtLp2Hx'],
  ['apiKey: "Zk3qWm9RtLp2Hx"', 'Zk3qWm9RtLp2Hx'],
  ['sig=Zk3qWm9RtLp2Hx', 'Zk3qWm9RtLp2Hx'],
  ['https://store.blob.core.windows.net/c/f.zip?sv=2024&sig=Zk3qWm9RtLp2Hx&se=2027', 'Zk3qWm9RtLp2Hx'],
  ['signature=Zk3qWm9RtLp2Hx', 'Zk3qWm9RtLp2Hx'],
  ['--signature Zk3qWm9RtLp2Hx', 'Zk3qWm9RtLp2Hx'],
  ['webhook=Zk3qWm9RtLp2Hx', 'Zk3qWm9RtLp2Hx'],
  ['WEBHOOK_URL: https://example.org/in/Zk3qWm9RtLp2Hx', 'Zk3qWm9RtLp2Hx'],
  ['--webhook https://example.org/in/Zk3qWm9RtLp2Hx', 'Zk3qWm9RtLp2Hx'],
  ['dsn=Zk3qWm9RtLp2Hx', 'Zk3qWm9RtLp2Hx'],
  ['"dsn": "mysql:host=db;dbname=app;Zk3qWm9RtLp2Hx"', 'Zk3qWm9RtLp2Hx'],
  ['--dsn Zk3qWm9RtLp2Hx', 'Zk3qWm9RtLp2Hx'],
  ['token=Zk3qWm9RtLp2Hx', 'Zk3qWm9RtLp2Hx'],
  ['token: Zk3qWm9RtLp2Hx', 'Zk3qWm9RtLp2Hx'],
  ['--token Zk3qWm9RtLp2Hx', 'Zk3qWm9RtLp2Hx'],
  ['secret=Zk3qWm9RtLp2Hx', 'Zk3qWm9RtLp2Hx'],
  ['{"client_secret":"Zk3qWm9RtLp2Hx"}', 'Zk3qWm9RtLp2Hx'],
  ['{"password":"say \\"Hunter2xq!\\" twice"}', 'Hunter2xq!'],
  ['Server=db;User Id=app;Password=Hunter2xq!;Database=shop', 'Hunter2xq!'],
  // headers
  ['Authorization: Basic YWRtaW46SHVudGVyMnhxIQ==', 'YWRtaW46SHVudGVyMnhxIQ=='],
  ['Authorization: Negotiate Zk3qWm9RtLp2Hx', 'Zk3qWm9RtLp2Hx'],
  ['Authorization: AWS4-HMAC-SHA256 Credential=Zk3qWm9RtLp2Hx/20261018', 'Zk3qWm9RtLp2Hx'],
  ['curl -H "Authorization: Bearer Zk3qWm9RtLp2Hx" https://example.com', 'Zk3qWm9RtLp2Hx'],
  ["curl -H 'Authorization: Zk3qWm9RtLp2Hx' https://example.com", 'Zk3qWm9RtLp2Hx'],
  ['"Authorization": "Bearer Zk3qWm9RtLp2Hx"', 'Zk3qWm9RtLp2Hx'],
  ['Proxy-Authorization: Basic Zk3qWm9RtLp2Hx', 'Zk3qWm9RtLp2Hx'],
  ['Cookie: sid=Zk3qWm9RtLp2Hx; theme=dark; lang=en', 'theme=dark'],
  ['Cookie: sid=Zk3qWm9RtLp2Hx; theme=dark; lang=en', 'Zk3qWm9RtLp2Hx'],
  ['Set-Cookie: session=Zk3qWm9RtLp2Hx; Path=/; HttpOnly', 'Zk3qWm9RtLp2Hx'],
  ['curl -H "Cookie: a=1; b=Zk3qWm9RtLp2Hx" https://example.com', 'Zk3qWm9RtLp2Hx'],
  ['--cookie "sid=Zk3qWm9RtLp2Hx"', 'Zk3qWm9RtLp2Hx'],
  // secrets inside URL paths and URL logins
  ['https://hooks.slack.com/' + 'services/T01ABCDE/B02FGHIJ/Zk3qWm9RtLp2HxVu7', 'Zk3qWm9RtLp2HxVu7'],
  ['https://hooks.slack.com/' + 'services/T01ABCDE/B02FGHIJ/Zk3qWm9RtLp2HxVu7', 'B02FGHIJ'],
  ['https://discord.com/api/' + 'webhooks/1234567890123/Zk3qWm9RtLp2Hx_Vu7-abc', 'Zk3qWm9RtLp2Hx_Vu7-abc'],
  ['https://discordapp.com/api/' + 'webhooks/1234567890123/Zk3qWm9RtLp2Hx_Vu7-abc', '1234567890123'],
  ['https://api.telegram.org/bot1234567:AAHZk3qWm9RtLp2Hx-Vu7abcdefghijk/sendMessage', 'AAHZk3qWm9RtLp2Hx-Vu7abcdefghijk'],
  ['curl -s https://api.telegram.org/bot1234567:AAHZk3qWm9RtLp2Hx-Vu7abcdefghijk/getMe', '1234567:AAH'],
  ['https://hc-ping.com/6f1c2b3a-4d5e-4f60-8a9b-0c1d2e3f4a5b', '6f1c2b3a-4d5e-4f60-8a9b-0c1d2e3f4a5b'],
  ['https://hc-ping.com/Zk3qWm9RtLp2Hx/nightly-backup', 'Zk3qWm9RtLp2Hx'],
  ['https://hc-ping.com/6f1c2b3a-4d5e-4f60-8a9b-0c1d2e3f4a5b/fail', '6f1c2b3a'],
  ['https://example.org/api/push/Zk3qWm9RtLp2Hx?status=up', 'Zk3qWm9RtLp2Hx'],
  ['https://ntfy.sh/zk3qwm9rtlp2hx-alerts', 'zk3qwm9rtlp2hx-alerts'],
  ['https://example.org/v2/items/Zk3qWm9RtLp2HxVu7Ab4Cd5Ef6/details', 'Zk3qWm9RtLp2HxVu7Ab4Cd5Ef6'],
  ['https://admin:Hunter2xq!@example.com/path', 'Hunter2xq!'],
  ['https://admin:Hunter@2xq@example.com/path', 'Hunter@2xq'],
  ['postgres://app:Hunter2xq!@db:5432/shop', 'Hunter2xq!'],
  ['https://0123456789abcdef0123456789abcdef@o4500.ingest.sentry.io/12345', '0123456789abcdef0123456789abcdef'],
  // tokens by shape
  ['jwt eyJhbGciOiJIUzI1NiJ9.' + 'eyJzdWIiOiIxMjM0NTY3ODkwIn0.dBjftJeZ4CVPmB92K27uhbUJU1p1r_wW1gFWFOEjXk', 'dBjftJeZ4CVPmB92K27uhbUJU1p1r_wW1gFWFOEjXk'],
  ['MTIzNDU2Nzg5MDEyMzQ1Njc4.' + 'GaBcDe.' + 'Zk3qWm9RtLp2HxVu7Ab4Cd5Ef6Gh7', 'Zk3qWm9RtLp2HxVu7Ab4Cd5Ef6Gh7'],
  ['bot 123456789:' + 'AAHZk3qWm9RtLp2Hx-Vu7abcdefghijkl', 'AAHZk3qWm9RtLp2Hx-Vu7abcdefghijkl'],
  ['value sk-' + 'ant-api03-Zk3qWm9RtLp2HxVu7', 'Zk3qWm9RtLp2HxVu7'],
  ['gh token gh' + 'p_Zk3qWm9RtLp2HxVu7Ab4Cd5Ef6Gh7Ij8', 'Zk3qWm9RtLp2HxVu7Ab4Cd5Ef6Gh7Ij8'],
  // PEM key text
  ['-----BEGIN PRIVATE ' + 'KEY-----\nMIIEvQIBADANBgkqhkiG9w0BAQEFAASCBKcwggSjAgEAAoIBAQC7\nZk3qWm9RtLp2HxVu7Ab4Cd5Ef6Gh7Ij8Kl9Mn0Op1Qr2St3Uv4Wx5Yz\n-----END PRIVATE KEY-----', 'Zk3qWm9RtLp2HxVu7Ab4Cd5Ef6Gh7Ij8Kl9Mn0Op1Qr2St3Uv4Wx5Yz'],
  ['-----BEGIN OPENSSH PRIVATE ' + 'KEY-----\nb3BlbnNzaC1rZXktdjEAAAAABG5vbmUAAAAEbm9uZQAAAAAAAAABAAAAMwAAAAtzc2gtZW\n-----END OPENSSH PRIVATE KEY-----', 'b3BlbnNzaC1rZXktdjEAAAAABG5vbmUAAAAEbm9uZQAAAAAAAAABAAAAMwAAAAtzc2gtZW'],
  ['-----BEGIN RSA PRIVATE ' + 'KEY-----\nMIIEowIBAAKCAQEAZk3qWm9RtLp2Hx', 'MIIEowIBAAKCAQEAZk3qWm9RtLp2Hx'], // END line cut off
  ['"private_key": "-----BEGIN PRIVATE ' + 'KEY-----\\nMIIEvQIBADANBgkqZk3qWm9RtLp2Hx\\n-----END PRIVATE KEY-----\\n"', 'MIIEvQIBADANBgkqZk3qWm9RtLp2Hx'],
  ['MIIEowIBAAKCAQEAZk3qWm9RtLp2HxVu7Ab4Cd5Ef6Gh7Ij8Kl9Mn0Op1Qr2St3+Uv/4Wx5Yz==', 'MIIEowIBAAKCAQEAZk3qWm9RtLp2HxVu7Ab4Cd5Ef6Gh7Ij8Kl9Mn0Op1Qr2St3+Uv/4Wx5Yz'], // one line of a key shown on its own
  // PHP arrays and other "=>" separators (review of 2026-10-18)
  ['"password" => "Hunter2xq!"', 'Hunter2xq!'],
  ["['secret'=>'Hunter2xq!']", 'Hunter2xq!'],
  ["$cfg = ['api_key' => 'Zk3qWm9RtLp2Hx'];", 'Zk3qWm9RtLp2Hx'],
  // passwords given as plain arguments to more programs
  ['docker login -u me -p Hunter2xq! registry.example.com', 'Hunter2xq!'],
  ['docker login --password Hunter2xq! registry.example.com', 'Hunter2xq!'],
  ['smbclient //nas/share -U owner%Hunter2xq!', 'Hunter2xq!'],
  ['lftp -u owner,Hunter2xq! ftp.example.com', 'Hunter2xq!'],
  ['htpasswd -b /etc/apache2/.htpasswd owner Hunter2xq!', 'Hunter2xq!'],
  ['htpasswd -nb owner Hunter2xq!', 'Hunter2xq!'],
  ['htpasswd -bc /etc/apache2/.htpasswd owner Hunter2xq!', 'Hunter2xq!'],
  ['echo Hunter2xq! | sudo -S apt update', 'Hunter2xq!'],
  ['echo "Hunter2 xq!" | sudo -S -k ls', 'Hunter2 xq!'],
  ['printf "%s\\n" Hunter2xq! | sudo -S ls', 'Hunter2xq!'],
  // headers at a line start, in curl -v output, and after -H
  ['> Cookie: sid=Zk3qWm9RtLp2Hx', 'Zk3qWm9RtLp2Hx'],
  ['GET / HTTP/1.1\nHost: example.com\nAuthorization: Bearer Zk3qWm9RtLp2Hx\nAccept: */*', 'Zk3qWm9RtLp2Hx'],
  ['curl -H Cookie: sid=Zk3qWm9RtLp2Hx https://example.com', 'Zk3qWm9RtLp2Hx'],
  // a Basic / Token value that holds a digit or is long
  ['sent Basic YWRtaW46SHVudGVyMnhxIQ== to the proxy', 'YWRtaW46SHVudGVyMnhxIQ=='],
  ['sent Token abcdefghijklmnopqrst to the proxy', 'abcdefghijklmnopqrst'],
];

// Ordinary text that has to come through exactly as it went in.
const KEEP_SAMPLES: string[] = [
  '/srv/www/webapp/server/src/services/control/box.ts',
  '/etc/apache2/sites-enabled/codeworks.conf',
  '/home/owner/.ssh/id_ed25519.pub',
  'be8a607 PLAN: the guard\'s settings-link gap is closed',
  'commit 3aa85dc fix the sign-in page (a short git hash)',
  '550e8400-e29b-41d4-a716-446655440000',
  'https://github.com/anthropics/claude-code/commit/3aa85dc',
  'https://example.com/docs/getting-started?page=2&lang=en',
  'https://192.168.200.100:7443/#/projects',
  'ls -la',
  'drwxr-xr-x  2 owner owner 4096 Oct 18 12:00 keyboards',
  '2026-10-18 12:34:56 [info] listening on port 7600',
  'Oct 18 12:34:56 serverhost systemd[1]: Started cron.service - Regular background program processing daemon.',
  '12:34:56 PM [vite] hmr update /src/win/control/BoxColumn.tsx (x2)',
  '  VITE v7.1.0  ready in 412 ms\n  ➜  Local:   http://localhost:5173/\n  ➜  Network: use --host to expose',
  'GET /api/control/box/overview 200 15.3 ms',
  'the monkey pressed a key on the keyboard and the signal changed',
  'git commit -m "tidy the sign-in page" && git push origin main',
  'tailscale cert --cert-file /etc/notes/tls/buildbox.crt buildbox.tail0000.ts.net',
  'serverhost.tail0000.ts.net',
  'Cannot find module \'./BoxColumn\' imported from /srv/www/webapp/web/src/win/control/Cards.tsx:12:5',
  'at java.lang.Thread.run (Thread.java:1012)',
  '0 2 * * * /usr/local/bin/notes-backup >> /var/log/backup.log 2>&1',
  'listening on 127.0.0.1:7600 pid 48213 uptime 3600s',
  'docker.io/library/node:22-alpine',
  // file:line:column and Android crash lines (review of 2026-10-18)
  'at foo (src/lib/key.ts:42:13)',
  'src/lib/key.ts:42:13',
  'keys.php:12',
  'AuthController.php:142',
  'TokenRepository.kt:55',
  'secretish.ts:20:7',
  'Fatal signal 11, sig: 11 (SIGSEGV), code 1 (SEGV_MAPERR)',
  // plain words that sound like a header or a scheme
  'The cookie jar was empty and the Authorization page loaded fine',
];

// Ids that are not secrets even though they are long: kept readable, but only right after the word that names them.
// (looksSecret, the Pick / clipboard check, is stricter and is not asked about these.)
const ID_SAMPLES: string[] = [
  'commit 3aa85dc3aa85dc3aa85dc3aa85dc3aa85dc3aa85',
  'image@sha256:0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef',
  'digest: 0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef',
  'sha1 3aa85dc3aa85dc3aa85dc3aa85dc3aa85dc3aa85',
  // plain words that sound like a scheme (the masker only; holdsSecret in openclaw.ts has its own, stricter view)
  'FirebaseMessaging token refresh failed',
  'Basic authentication required',
];

describe('maskSecrets: made-up secrets never survive', () => {
  it('has at least 64 secret samples and 15 plain ones', () => {
    expect(SECRET_SAMPLES.length).toBeGreaterThanOrEqual(64);
    expect(KEEP_SAMPLES.length).toBeGreaterThanOrEqual(15);
  });

  it.each(SECRET_SAMPLES)('hides the secret in %j', (text, secret) => {
    const out = maskSecrets(text);
    expect(out, `${text} -> ${out}`).not.toContain(secret);
    expect(out).toContain('••••');
  });

  it('is calm about its own output: masking twice changes nothing more', () => {
    for (const [text] of SECRET_SAMPLES) {
      const once = maskSecrets(text);
      expect(maskSecrets(once), text).toBe(once);
    }
  });

  it('looksSecret (the Pick / clipboard check) agrees on the same samples', () => {
    for (const [text] of SECRET_SAMPLES) expect(looksSecret(text), text).toBe(true);
  });
});

describe('maskSecrets: ordinary text stays readable', () => {
  it.each(KEEP_SAMPLES)('leaves %j alone', (text) => {
    expect(maskSecrets(text)).toBe(text);
  });
  it('looksSecret says no to the same text', () => {
    for (const text of KEEP_SAMPLES) expect(looksSecret(text), text).toBe(false);
  });
});

describe('maskSecrets: git and image ids and plain words stay readable', () => {
  it.each(ID_SAMPLES)('leaves %j alone', (text) => {
    expect(maskSecrets(text)).toBe(text);
  });
  it('still hides a bare long hex string that is not named as an id', () => {
    expect(maskSecrets('value 0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef')).toContain('••••');
    expect(maskSecrets('commit-ish 3aa85dc3aa85dc3aa85dc3aa85dc3aa85dc3aa85x9')).toContain('••••');
  });
});

describe('maskSecrets: a plain word is not a header', () => {
  it('masks a header only at the start of a line or after -H, not in a sentence', () => {
    expect(maskSecrets('The cookie: expired, please sign in')).toContain('please sign in');
    expect(maskSecrets('Authorization: Bearer Zk3qWm9RtLp2Hx')).toBe('Authorization: ••••');
    expect(maskSecrets('line one\nCookie: a=1\nline three')).toBe('line one\nCookie: ••••\nline three');
  });
});

describe('maskSecrets: keeps the shape of what it hides', () => {
  it('keeps the names and the layout around a hidden value', () => {
    expect(maskSecrets('sshpass -p Hunter2xq! ssh owner@box')).toBe('sshpass -p •••• ssh owner@box');
    expect(maskSecrets('curl -u admin:Hunter2xq! https://example.com/x')).toBe('curl -u admin:•••• https://example.com/x');
    expect(maskSecrets('MYSQL_PWD=Hunter2xq! mysqldump shop')).toBe('MYSQL_PWD=•••• mysqldump shop');
    expect(maskSecrets('curl -H "Authorization: Bearer Zk3qWm9RtLp2Hx" https://example.com')).toBe('curl -H "Authorization: ••••" https://example.com');
    expect(maskSecrets('https://hooks.slack.com/' + 'services/T01/B02/Zk3qWm9RtLp2Hx')).toBe('https://hooks.slack.com/' + 'services/••••');
    expect(maskSecrets('-----BEGIN PRIVATE ' + 'KEY-----\nMIIEvQ\n-----END PRIVATE KEY-----')).toBe('-----BEGIN PRIVATE ' + 'KEY-----••••-----END PRIVATE KEY-----');
  });

  it('stays fast on long lines with no secret in them', () => {
    // The best of up to 5 runs under 5 s (helpers/timing.ts): a busy box stalls one run, a slow mask is slow on every run.
    expectFast('long lines with no secret', () => {
      maskSecrets('a_b-'.repeat(1024));
      maskSecrets('x.'.repeat(2048));
      maskSecrets(' key'.repeat(1024));
    }, 5000);
  });

  // Review of 2026-10-18: one 4 KB line of repeated secret words took seconds (token×800 2.8 s, "key."×1000 10.7 s).
  const ADVERSARIAL: Record<string, string> = {
    token: 'token'.repeat(800),
    password: ['pass', 'word'].join('').repeat(500),
    'key.': 'key.'.repeat(1000),
    camel: 'apiKey'.repeat(680),
    flags: '--token '.repeat(500),
    'a=password=': 'a=password='.repeat(370),
    'password="': 'password="'.repeat(400),
    spaces: `password${' '.repeat(4000)}`,
    'pw:': 'pw:'.repeat(1300),
    dash: '-token '.repeat(580),
    'Cookie:': 'Cookie:'.repeat(580),
    '"Cookie: ': '"Cookie: '.repeat(450),
    'Token ': 'Token '.repeat(680),
    dots: 'abcde.'.repeat(680),
    urls: 'https://a.b/'.repeat(340),
    parens: `https://x.y/${'('.repeat(4000)}`,
    'mysql -p ': 'mysql -p '.repeat(450),
    'curl -u ': 'curl -u '.repeat(500),
    echo: 'echo '.repeat(800),
    htpasswd: 'htpasswd -b '.repeat(340),
    smbclient: 'smbclient -U '.repeat(315),
    newlines: 'key\n'.repeat(1000),
  };
  it.each(Object.entries(ADVERSARIAL))('masks a 4 KB line of %j in well under a second', (_name, text) => {
    expect(text.length).toBeLessThanOrEqual(4100);
    // 50 ms on a quiet box was too tight for a busy one (load 20 to 50). The best of up to 5 runs under 250 ms
    // (helpers/timing.ts): the slow cases this guards against took 2.8 s to 10.7 s on every run.
    expectFast(_name, () => { maskSecrets(text); urlsToHostOnly(text); }, 250);
  });
});

describe('urlsToHostOnly (cron URLs)', () => {
  it('cuts web addresses to scheme://host/…', () => {
    expect(urlsToHostOnly('curl -fsS https://hc-ping.com/abc123/nightly')).toBe('curl -fsS https://hc-ping.com/…');
    expect(urlsToHostOnly('wget -q "https://example.org:8443/a/b?x=1#top" -O /dev/null')).toBe('wget -q "https://example.org:8443/…" -O /dev/null');
    expect(urlsToHostOnly('curl http://user@example.org/p')).toBe('curl http://example.org/…');
    expect(urlsToHostOnly('curl https://example.org')).toBe('curl https://example.org');
    expect(urlsToHostOnly('curl https://example.org/')).toBe('curl https://example.org/');
    expect(urlsToHostOnly('/usr/bin/php /srv/www/cron.php')).toBe('/usr/bin/php /srv/www/cron.php');
  });
  it('lets nothing after a bracket inside the address survive', () => {
    expect(urlsToHostOnly('curl https://x.y/a(b)c')).toBe('curl https://x.y/…');
    expect(urlsToHostOnly('curl https://x.y/a(b)c?token=abc123')).toBe('curl https://x.y/…');
    expect(urlsToHostOnly('x=$(curl -s https://x.y/z)')).toBe('x=$(curl -s https://x.y/…)');
    expect(urlsToHostOnly('(see https://x.y/a(b))')).toBe('(see https://x.y/…)');
  });
});
