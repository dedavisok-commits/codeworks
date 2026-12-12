import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../src/app.js';
import controlBoxRoutes, { controlBoxRoutesFor } from '../src/routes/controlBox.js';
import {
  BoxControl, DF_ARGS, LIST_UNITS_ARGS, LVS_ARGS, RESTARTABLE, SHOW_PROPS, SUDO, UNIT_PATTERNS,
  checkCommand, execRunner, forbiddenCertPath, gib, maskSecrets, parseApacheCertRefs, parseCron, parseDf, parseLvTime,
  parseLvs, parseShow, parseSnapSize, parseTailscale, parseUfw, parseUnitList, parseX509, realBoxDeps, restartArgv, serviceArgv, snapName,
  snapshotWarning, sudoProblem, unixStamp,
  type BoxDeps, type BoxOverview, type Program, type RunResult, type Runner,
} from '../src/services/control/box.js';
import { TokenStore, take as takeShared } from '../src/services/control/tokens.js';
import { makeCtx, type TestCtx } from './testctx.js';
import { IN_CLEAN_SOURCE } from './edition.js';
import { profile } from '../src/profile/index.js';

// Nothing here runs a real command on the box: every route test goes through FakeBox, which also refuses (and records)
// anything checkCommand() would refuse, so the tests prove the code only ever issues allowlisted commands.

/* ------------------------------------------------ fixtures ------------------------------------------------ */

const G = 1024 ** 3;
const DF_OUT = `Filesystem                        Type         1B-blocks        Used        Avail Use% Mounted on
/dev/mapper/ubuntu--vg-ubuntu--lv ext4      512000000000 51200000000 435200000000  10% /
/dev/nvme1n1p2                    ext4        2000000000   200000000   1650000000  11% /boot
/dev/nvme0n1                      ext4      1000000000000  3000000000 947000000000   1% /srv
/dev/sdb1                         ext4     1000000000000  5000000000 945000000000   1% /backup/my disk
`;
const lvRow = (name: string, size: number, pct: string, time: string, origin: string, attr: string, free = 200000000000) => `  ${name}|${size}|${pct}|${time}|${origin}|${attr}|${free}|900000000000`;
const LVS_OUT = [
  lvRow('snap-20261010-1145', 12 * G, '2.27', '2026-10-10 11:45:37 +0100', 'ubuntu-lv', 'swi-a-s---'),
  lvRow('snap-20261009-2036', 16 * G, '72.50', '2026-10-09 20:36:24 +0100', 'ubuntu-lv', 'swi-a-s---'),
  lvRow('ubuntu-lv', 450 * G, '', '2026-09-11 20:59:48 +0100', '', 'owi-aos---'),
].join('\n') + '\n';
const SNAP_SCRIPT_TEXT = `#!/bin/bash
# Take an LVM snapshot of the root volume, then report how full the existing ones are.
# 12G per snapshot.
NAME="snap-$(date +%Y%m%d-%H%M)"
sudo lvcreate -L 12G -s -n "$NAME" /dev/ubuntu-vg/ubuntu-lv || exit 1
echo "Created $NAME"
`;
const TS_JSON = JSON.stringify({
  BackendState: 'Running', AuthURL: 'https://login.tailscale.com/a/SECRETAUTHURL', HaveNodeKey: true,
  Self: { HostName: 'buildbox', DNSName: 'buildbox.tail0000.ts.net.', OS: 'linux', TailscaleIPs: ['100.64.0.2', 'fd7a:115c:a1e0::2'], Online: true, PublicKey: 'nodekey:SELFPUBLICKEY', LastSeen: '0001-01-01T00:00:00Z' },
  Peer: {
    'nodekey:aaa': { HostName: 'localhost', DNSName: 'a-phone.tail0000.ts.net.', OS: 'iOS', TailscaleIPs: ['fd7a::1', '100.64.0.3'], Online: true, LastSeen: '2026-10-10T16:30:00.1Z', PublicKey: 'nodekey:PEERKEY' },
    'nodekey:bbb': { HostName: 'desk-pc', DNSName: 'desk-pc.tail0000.ts.net.', OS: 'windows', TailscaleIPs: ['100.64.0.4'], Online: false, LastSeen: '2026-10-01T15:27:54.1Z' },
    'nodekey:ccc': { HostName: 'otherbox', DNSName: 'otherbox.tail0000.ts.net.', OS: 'linux', TailscaleIPs: ['100.64.0.5'], Online: true, LastSeen: '0001-01-01T00:00:00Z' },
  },
});
const UFW_INACTIVE = 'Status: inactive\n';
const UFW_ACTIVE = `Status: active
Logging: on (low)
Default: deny (incoming), allow (outgoing), disabled (routed)
New profiles: skip

To                         Action      From
--                         ------      ----
22/tcp                     ALLOW IN    192.168.202.0/24
7443/tcp                   ALLOW IN    192.168.202.0/24
22/tcp (v6)                DENY IN     Anywhere (v6)
`;
/** The profile's own units (its extra unit globs, home: one prefix), or a made-up prefix where it has none. */
const UNIT = profile().extraUnitGlobs[0]?.replace(/\*$/, '') ?? 'app-';
// Two units the profile lets the page restart (home: its own; clean: made-up ones under the made-up prefix), and one it doesn't.
const WORKER = profile().extraRestartableUnits[0] ?? `${UNIT}worker.service`;
const QUEUE = profile().extraRestartableUnits[1] ?? `${UNIT}queue.service`;
const TIMER = `${UNIT}timer.service`;
const base = (u: string) => u.replace(/\.service$/, '');
const UNITS: Record<string, { active: string; sub: string; desc: string; enter?: number; change?: number; trig?: string; load?: string }> = {
  [WORKER]: { active: 'active', sub: 'running', desc: 'Example app worker', enter: 1791500000 },
  [TIMER]: { active: 'inactive', sub: 'dead', desc: 'Example app timer', change: 1791652860, trig: `${UNIT}timer.timer` },
  'apache2.service': { active: 'active', sub: 'running', desc: 'The Apache HTTP Server', enter: 1791543947, change: 1791611483 },
  'codeworks.service': { active: 'active', sub: 'running', desc: 'CodeWorks (browser command center for Claude Code)', enter: 1791649394 },
  'cron.service': { active: 'active', sub: 'running', desc: 'Regular background program processing daemon', enter: 1791000000 },
  'mariadb.service': { active: 'active', sub: 'running', desc: 'MariaDB 11.8.6 database server', enter: 1791100000 },
  'ssh.service': { active: 'active', sub: 'running', desc: 'OpenBSD Secure Shell server', enter: 1791000001 },
  'tailscaled.service': { active: 'active', sub: 'running', desc: 'Tailscale node agent', enter: 1791000002 },
  [QUEUE]: { active: 'failed', sub: 'failed', desc: 'Example app queue worker', change: 1791600000 },
};
const UNITS_JSON = JSON.stringify([
  ...Object.entries(UNITS).map(([unit, u]) => ({ unit, load: u.load ?? 'loaded', active: u.active, sub: u.sub, description: u.desc })),
  { unit: 'docker.service', load: 'not-found', active: 'inactive', sub: 'dead', description: 'docker.service' },
]);
function showBlocks(units: string[], override: Record<string, Partial<Record<string, string>>> = {}): string {
  return units.map((unit) => {
    const u = UNITS[unit];
    const p: Record<string, string> = u
      ? { Id: unit, LoadState: u.load ?? 'loaded', ActiveState: u.active, SubState: u.sub, Description: u.desc, ActiveEnterTimestamp: u.enter ? `@${u.enter}` : '', StateChangeTimestamp: `@${u.change ?? u.enter ?? 0}`, TriggeredBy: u.trig ?? '' }
      : { Id: unit, LoadState: 'not-found', ActiveState: 'inactive', SubState: 'dead', Description: unit, ActiveEnterTimestamp: '', StateChangeTimestamp: '', TriggeredBy: '' };
    return Object.entries({ ...p, ...override[unit] }).map(([k, v]) => `${k}=${v}`).join('\n');
  }).join('\n\n') + '\n';
}
const CRONTAB = `# m h dom mon dow command
MAILTO=sam
DB_PASSWORD=hunter2hunter2
# nightly dump
0 2 * * * mysqldump -u root -pS3cretPass shop > /srv/backups/shop.sql
*/5 * * * * curl -s -H "Authorization: Bearer abcdef0123456789abcdef" "https://x.example/ping?token=zzz123&x=1"
@reboot /usr/bin/php /srv/www/cron.php
this is not a cron line
`;
const CRON_D_BACKUP = `# Nightly app backup (database and uploads), before the 02:30 snapshot.
SHELL=/bin/bash
PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin
30 1 * * * root /usr/local/bin/app-backup >> /var/log/backup.log 2>&1
`;
const X509_CW = 'notAfter=Jan 10 03:08:31 2029 GMT\nsubject=O=mkcert development certificate, OU=sam@buildbox\n';
const X509_SITE = 'notAfter=Jan  6 00:34:05 2027 GMT\nsubject=CN=buildbox.tail0000.ts.net\n';
const SITE_CERT = '/nonexistent-cw-test/site/tls/host.crt';
const NOW = Date.UTC(2026, 9, 10, 17, 0, 0); // 2026-10-10 17:00 UTC

/* ------------------------------------------------ fake box ------------------------------------------------ */

type Response = Partial<RunResult> | ((args: string[]) => Partial<RunResult> | Promise<Partial<RunResult>>);

class FakeBox {
  calls: string[] = [];
  violations: string[] = [];
  private rules: Array<[(line: string) => boolean, Response]> = [];
  on(match: string | RegExp, res: Response): this {
    this.rules.push([typeof match === 'string' ? (l) => l === match : (l) => match.test(l), res]);
    return this;
  }
  run: Runner = async (prog: Program, args: string[]) => {
    const line = [prog, ...args].join(' ');
    const refused = checkCommand(prog, args);
    if (refused) { this.violations.push(`${line} (${refused})`); return { code: -1, stdout: '', stderr: refused, refused: true }; }
    this.calls.push(line);
    for (let i = this.rules.length - 1; i >= 0; i--) {
      const [m, res] = this.rules[i];
      if (m(line)) return { code: 0, stdout: '', stderr: '', ...(typeof res === 'function' ? await res(args) : res) };
    }
    return { code: 1, stdout: '', stderr: `no canned response for: ${line}` };
  };
  count(re: RegExp): number { return this.calls.filter((c) => re.test(c)).length; }
}

let tmp: string;
let realTmp: string;
let paths: BoxDeps['paths'];

function writeFixtures() {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'cwbox-'));
  realTmp = fs.realpathSync(tmp);
  const p = (...x: string[]) => path.join(realTmp, ...x);
  for (const d of ['proc', 'sites-enabled', 'cw-tls', 'cron.d']) fs.mkdirSync(p(d));
  fs.writeFileSync(p('proc', 'uptime'), '340764.46 4051548.12\n');
  fs.writeFileSync(p('proc', 'loadavg'), '3.23 2.57 1.76 6/915 944550\n');
  fs.writeFileSync(p('proc', 'meminfo'), 'MemTotal:       16000000 kB\nMemFree:         1000000 kB\nMemAvailable:    8000000 kB\nSwapTotal:       2000000 kB\nSwapFree:        1500000 kB\n');
  fs.writeFileSync(p('proc', 'cpuinfo'), 'processor\t: 0\nmodel name\t: AMD Ryzen 7 Example CPU\n\nprocessor\t: 1\nmodel name\t: AMD Ryzen 7 Example CPU\n');
  fs.writeFileSync(p('os-release'), 'NAME="Ubuntu"\nPRETTY_NAME="Ubuntu 26.04.1 LTS"\n');
  fs.writeFileSync(p('snap'), SNAP_SCRIPT_TEXT);
  fs.writeFileSync(p('cw-tls', 'codeworks.pem'), 'not really a certificate\n');
  fs.writeFileSync(p('cw-tls', 'codeworks.key'), 'PRIVATE KEY MATERIAL\n');
  fs.writeFileSync(p('sites-enabled', 'codeworks.conf'), `<VirtualHost *:7443>\n    ServerName buildbox\n    SSLCertificateFile    ${p('cw-tls', 'codeworks.pem')}\n    SSLCertificateKeyFile ${p('cw-tls', 'codeworks.key')}\n</VirtualHost>\n<VirtualHost *:7444>\n    ServerName buildbox\n    SSLCertificateFile    "${p('cw-tls', 'codeworks.pem')}"\n</VirtualHost>\n`);
  fs.writeFileSync(p('sites-enabled', 'zz-site-dashboard-ssl.conf'), `<VirtualHost *:443>\n    ServerName host.tail0000.ts.net\n    SSLCertificateFile    ${SITE_CERT}\n    SSLCertificateKeyFile /nonexistent-cw-test/site/tls/host.key\n</VirtualHost>\n`);
  fs.writeFileSync(p('sites-enabled', 'odd.conf'), `<VirtualHost *:8443>\n  # SSLCertificateFile /commented/out.pem\n  SSLCertificateFile /etc/ssl/private/snakeoil.pem\n  SSLCertificateFile \${APACHE_CERT}/x.pem\n</VirtualHost>\n`);
  fs.writeFileSync(p('sites-enabled', 'notes.txt'), 'SSLCertificateFile /never/read.pem\n');
  fs.writeFileSync(p('cron.d', 'app-backup'), CRON_D_BACKUP);
  fs.writeFileSync(p('cron.d', '.placeholder'), '* * * * * root /should/not/appear\n');
  fs.writeFileSync(p('cron.d', 'php.dpkg-old'), '* * * * * root /should/not/appear/either\n');
  paths = { proc: p('proc'), osRelease: p('os-release'), sitesEnabled: p('sites-enabled'), apacheRoot: '/etc/apache2', codeworksTls: p('cw-tls'), cronD: p('cron.d'), snapScript: p('snap') };
}

/** A FakeBox answering every overview probe like BUILDBOX does. */
function standardBox(): FakeBox {
  return new FakeBox()
    .on(`df ${DF_ARGS.join(' ')}`, { stdout: DF_OUT })
    .on(`sudo -n ${SUDO.lvs} ${LVS_ARGS.join(' ')}`, { stdout: LVS_OUT })
    .on('tailscale status --json', { stdout: TS_JSON })
    .on(`sudo -n ${SUDO.ufw} status verbose`, { stdout: UFW_INACTIVE })
    .on(`systemctl ${[...LIST_UNITS_ARGS, ...UNIT_PATTERNS].join(' ')}`, { stdout: UNITS_JSON })
    .on(new RegExp(`^systemctl show -p ${SHOW_PROPS} --timestamp=unix `), (args) => ({ stdout: showBlocks(args.slice(4)) }))
    .on(`openssl x509 -noout -enddate -subject -in ${path.join(realTmp, 'cw-tls', 'codeworks.pem')}`, { stdout: X509_CW })
    .on(`sudo -n ${SUDO.openssl} x509 -noout -enddate -subject -in ${SITE_CERT}`, { stdout: X509_SITE })
    .on('crontab -l', { stdout: CRONTAB })
    .on(`sudo -n ${SUDO.apache2ctl} configtest`, { stderr: 'Syntax OK\n' })
    .on(/^sudo -n \/usr\/bin\/systemctl restart /, {})
    .on(`sudo -n ${SUDO.snap}`, { stdout: 'Created snap-20261010-1200\n  Logical volume "snap-20261010-1200" created.\n' });
}

const clock = { t: NOW };
function makeBox(fake: FakeBox, store = new TokenStore(10 * 60_000, () => clock.t)) {
  const deps: BoxDeps = { run: fake.run, tokens: store, paths, now: () => clock.t, hostname: () => 'buildbox', cores: () => 12, user: () => 'sam' };
  return { box: new BoxControl(deps), store };
}

beforeAll(() => writeFixtures());
afterAll(() => fs.rmSync(tmp, { recursive: true, force: true }));
beforeEach(() => { clock.t = NOW; });

/* ------------------------------------------------ allowlist ------------------------------------------------ */

describe('checkCommand: everything the Control tab can run on the box', () => {
  const ok = (prog: string, args: string[]) => expect(checkCommand(prog, args), `${prog} ${args.join(' ')}`).toBeNull();
  const no = (prog: string, args: string[]) => expect(checkCommand(prog, args), `${prog} ${args.join(' ')}`).toBeTypeOf('string');

  it('allows the read-only probes, exactly as issued', () => {
    ok('df', DF_ARGS);
    ok('tailscale', ['status', '--json']);
    ok('crontab', ['-l']);
    ok('systemctl', [...LIST_UNITS_ARGS, ...UNIT_PATTERNS]);
    ok('systemctl', ['show', '-p', SHOW_PROPS, '--timestamp=unix', 'apache2.service', WORKER]);
    ok('openssl', ['x509', '-noout', '-enddate', '-subject', '-in', '/etc/codeworks/tls/codeworks.pem']);
    ok('sudo', ['-n', SUDO.lvs, ...LVS_ARGS]);
    ok('sudo', ['-n', SUDO.ufw, 'status', 'verbose']);
    ok('sudo', ['-n', SUDO.openssl, 'x509', '-noout', '-enddate', '-subject', '-in', '/etc/app/tls/buildbox.crt']);
    ok('sudo', ['-n', SUDO.apache2ctl, 'configtest']);
  });

  it('allows exactly three changes: restarting an allowlisted service, reloading Apache, and the snap script', () => {
    for (const u of RESTARTABLE) ok('sudo', restartArgv(u));
    ok('sudo', serviceArgv('apache2.service', 'reload'));
    expect(serviceArgv('apache2.service', 'reload')).toEqual(['-n', '/usr/bin/systemctl', 'reload', 'apache2.service']);
    expect(restartArgv('apache2.service')).toEqual(['-n', '/usr/bin/systemctl', 'restart', '--no-block', 'apache2.service']);
    expect(restartArgv('mariadb.service')).toEqual(['-n', '/usr/bin/systemctl', 'restart', 'mariadb.service']);
    ok('sudo', ['-n', '/usr/local/bin/snap']);
  });

  it('refuses everything else', () => {
    // Services that must never be restarted from here, other verbs, and restarts without sudo -n.
    for (const u of ['codeworks.service', 'ssh.service', 'sshd.service', 'tailscaled.service', 'cron.service', 'mariadb', `${UNIT}*.service`]) no('sudo', ['-n', SUDO.systemctl, 'restart', u]);
    for (const verb of ['stop', 'start', 'disable', 'mask', 'kill', 'daemon-reload']) no('sudo', ['-n', SUDO.systemctl, verb, 'apache2.service']);
    for (const u of ['mariadb.service', QUEUE, 'codeworks.service']) no('sudo', ['-n', SUDO.systemctl, 'reload', u]); // reload: Apache only
    no('sudo', ['-n', SUDO.systemctl, 'reload', '--no-block', 'apache2.service']);
    no('sudo', [SUDO.systemctl, 'restart', 'apache2.service']); // no -n
    no('sudo', ['-n', SUDO.systemctl, 'restart', 'apache2.service', 'codeworks.service']);
    no('systemctl', ['restart', 'apache2.service']);
    no('systemctl', ['show', '-p', SHOW_PROPS, '--timestamp=unix']);
    no('systemctl', ['show', '-p', SHOW_PROPS, '--timestamp=unix', '../etc.service']);
    no('systemctl', [...LIST_UNITS_ARGS, '--root=/']);
    // Snapshots: never removed, merged (rolled back) or created by hand from here.
    no('sudo', ['-n', '/usr/sbin/lvremove', '-f', 'ubuntu-vg/snap-20261010-1145']);
    no('sudo', ['-n', '/usr/local/bin/rollback', 'snap-20261010-1145']);
    no('sudo', ['-n', '/usr/sbin/lvconvert', '--merge', '/dev/ubuntu-vg/snap-20261010-1145']);
    no('sudo', ['-n', '/usr/sbin/lvcreate', '-L', '15G', '-s', '-n', 'x', '/dev/ubuntu-vg/ubuntu-lv']);
    no('sudo', ['-n', SUDO.snap, '--force']);
    no('sudo', ['-n', SUDO.lvs, ...LVS_ARGS, '--config', 'x']);
    no('sudo', ['-n', '/usr/local/bin/snap-cleanup']);
    // Firewall: status only.
    for (const a of [['enable'], ['disable'], ['allow', '22'], ['delete', '1'], ['reset'], ['status']]) no('sudo', ['-n', SUDO.ufw, ...a]);
    // Certificates: never keys, never /etc/ssl/private, never anything but x509 -noout.
    no('openssl', ['x509', '-noout', '-enddate', '-subject', '-in', '/etc/ssl/private/ssl-cert-snakeoil.pem']);
    no('openssl', ['x509', '-noout', '-enddate', '-subject', '-in', '/etc/codeworks/tls/codeworks.key']);
    no('openssl', ['x509', '-noout', '-enddate', '-subject', '-in', '/etc/codeworks/tls/../../ssl/private/x.pem']);
    no('openssl', ['x509', '-noout', '-enddate', '-subject', '-in', 'relative.pem']);
    no('openssl', ['rsa', '-in', '/etc/codeworks/tls/codeworks.pem']);
    no('openssl', ['x509', '-in', '/etc/codeworks/tls/codeworks.pem']);
    no('sudo', ['-n', SUDO.openssl, 'x509', '-noout', '-enddate', '-subject', '-in', '/etc/app/tls/buildbox.key']);
    // Other tools: read-only forms only.
    no('crontab', ['-r']); no('crontab', ['-e']); no('crontab', ['-l', '-u', 'root']);
    no('tailscale', ['up']); no('tailscale', ['down']); no('tailscale', ['set', '--ssh']); no('tailscale', ['status']);
    no('df', ['-h']);
    no('sudo', []); no('sudo', ['-n']); no('sudo', ['-n', '/bin/sh', '-c', 'id']); no('sudo', ['-n', '/usr/bin/true']);
    for (const p of ['tmux', 'sh', 'bash', 'rm', 'kill', 'pkill', 'lvremove', 'rollback', '/usr/bin/sudo', 'constructor', '__proto__']) no(p, ['-V']);
    no('df', [...DF_ARGS.slice(0, -1), 'efivarfs\0']);
  });

  it('marks private-key locations as unreadable', () => {
    expect(forbiddenCertPath('/etc/ssl/private/a.pem')).toBe(true);
    expect(forbiddenCertPath('/etc/ssl/private')).toBe(true);
    expect(forbiddenCertPath('/etc/letsencrypt/live/x/privkey.pem')).toBe(true);
    expect(forbiddenCertPath('/etc/codeworks/tls/codeworks.key')).toBe(true);
    expect(forbiddenCertPath('/etc/ssl/certs/ssl-cert-snakeoil.pem')).toBe(false);
    expect(forbiddenCertPath('/etc/app/tls/buildbox.crt')).toBe(false);
  });

  it('the real runner refuses before spawning anything', async () => {
    const a = await execRunner('sh' as Program, ['-c', 'exit 0'], 1000);
    expect(a).toMatchObject({ refused: true, code: -1 });
    const b = await execRunner('sudo', ['-n', '/usr/bin/true'], 1000);
    expect(b).toMatchObject({ refused: true, code: -1 });
    expect(sudoProblem(b)).toMatch(/^blocked by CodeWorks/);
  });
});

/* ------------------------------------------------ parsers ------------------------------------------------ */

describe('parsers', () => {
  it('df: sizes in bytes, mount points with spaces, only the root LV covered by snapshots', () => {
    const d = parseDf(DF_OUT);
    expect(d.map((x) => x.mount)).toEqual(['/', '/boot', '/srv', '/backup/my disk']);
    expect(d[0]).toEqual({ fs: 'ext4', size: 512000000000, used: 51200000000, avail: 435200000000, pct: 10, mount: '/', coveredBySnapshots: true });
    expect(d.filter((x) => x.coveredBySnapshots).map((x) => x.mount)).toEqual(['/']);
  });

  it('lvs: snapshots only, oldest first, fill %, creation time, invalid ones, VG free space', () => {
    expect(parseLvTime('2026-10-09 20:36:24 +0100')).toBe(Date.parse('2026-10-09T19:36:24Z'));
    expect(parseLvTime('garbage')).toBeNull();
    const rows = LVS_OUT + lvRow('snap-20261008-0900', 15 * G, '100.00', '2026-10-08 09:00:00 +0100', 'ubuntu-lv', 'swi-I-s---') + '\n  WARNING: something odd\n';
    const { items, vgFree, vgSize } = parseLvs(rows);
    expect(items.map((s) => s.name)).toEqual(['snap-20261008-0900', 'snap-20261009-2036', 'snap-20261010-1145']);
    expect(items[1]).toEqual({ name: 'snap-20261009-2036', origin: 'ubuntu-lv', size: 16 * G, pct: 72.5, createdAt: Date.parse('2026-10-09T19:36:24Z'), invalid: false, removeCommand: 'sudo lvremove ubuntu-vg/snap-20261009-2036' });
    expect(items[0].invalid).toBe(true);
    expect(vgFree).toBe(200000000000);
    expect(vgSize).toBe(900000000000);
  });

  it('snapshot warnings: 70%+ full, full (invalid), or no room for the next one', () => {
    const { items } = parseLvs(LVS_OUT);
    expect(snapshotWarning(items, 200000000000, 15 * G)).toMatch(/^snap-20261009-2036 is 72\.5% full \(of 16G\)/);
    expect(snapshotWarning(items.filter((s) => s.pct! < 70), 200000000000, 15 * G)).toBeUndefined();
    expect(snapshotWarning([{ ...items[0], invalid: true }], null, null)).toMatch(/full and no longer usable/);
    expect(snapshotWarning([], 10 * G, 15 * G)).toBe("Only 10G is free in ubuntu-vg, so the next 15G snapshot won't fit.");
    expect(gib(200000000000)).toBe('186G');
    expect(gib(15.5 * G)).toBe('15.5G');
  });

  it('snap script: the -L size (comments ignored; no suffix means MiB)', () => {
    expect(parseSnapSize(SNAP_SCRIPT_TEXT)).toBe(12 * G);
    expect(parseSnapSize('# lvcreate -L 50G\nlvcreate -s -L 20480 -n x vg/lv\n')).toBe(20480 * 1024 ** 2);
    expect(parseSnapSize('lvcreate --size=2T -s x\n')).toBe(2 * 1024 ** 4);
    expect(parseSnapSize('echo nothing here\n')).toBeNull();
    expect(snapName(new Date(2026, 9, 10, 9, 5).getTime())).toBe('snap-20261010-0905');
  });

  it('tailscale: names, IPv4 first, online first, never keys or the auth URL', () => {
    const t = parseTailscale(TS_JSON)!;
    expect(t.state).toBe('Running');
    expect(t.self).toEqual({ name: 'buildbox', dns: 'buildbox.tail0000.ts.net', ip: '100.64.0.2' });
    expect(t.peers).toEqual([
      { name: 'a-phone', dns: 'a-phone.tail0000.ts.net', ip: '100.64.0.3', os: 'iOS', online: true, lastSeen: Date.parse('2026-10-10T16:30:00.1Z') },
      { name: 'otherbox', dns: 'otherbox.tail0000.ts.net', ip: '100.64.0.5', os: 'linux', online: true, lastSeen: null },
      { name: 'desk-pc', dns: 'desk-pc.tail0000.ts.net', ip: '100.64.0.4', os: 'windows', online: false, lastSeen: Date.parse('2026-10-01T15:27:54.1Z') },
    ]);
    expect(JSON.stringify(t)).not.toMatch(/nodekey|SECRETAUTHURL|PublicKey/);
    expect(parseTailscale('not json')).toBeNull();
  });

  it('ufw: inactive, active with default policy and rules, unexpected output', () => {
    expect(parseUfw(UFW_INACTIVE)).toEqual({ active: false, summary: 'Inactive: ufw is not filtering anything', rules: [] });
    const a = parseUfw(UFW_ACTIVE);
    expect(a.active).toBe(true);
    expect(a.rules).toEqual(['22/tcp  ALLOW IN  192.168.202.0/24', '7443/tcp  ALLOW IN  192.168.202.0/24', '22/tcp (v6)  DENY IN  Anywhere (v6)']);
    expect(a.summary).toBe('Active · default deny (incoming), allow (outgoing), disabled (routed) · 3 rules');
    expect(parseUfw('ERROR: problem running').active).toBeNull();
  });

  it('systemctl: list-units JSON (and plain text), show blocks, unix timestamps', () => {
    const u = parseUnitList(UNITS_JSON);
    expect(u.find((x) => x.unit === 'apache2.service')).toEqual({ unit: 'apache2.service', load: 'loaded', active: 'active', sub: 'running', description: 'The Apache HTTP Server' });
    expect(parseUnitList('● apache2.service loaded active running The Apache HTTP Server\ncron.service loaded active running Regular background program processing daemon\n'))
      .toEqual([{ unit: 'apache2.service', load: 'loaded', active: 'active', sub: 'running', description: 'The Apache HTTP Server' }, { unit: 'cron.service', load: 'loaded', active: 'active', sub: 'running', description: 'Regular background program processing daemon' }]);
    const s = parseShow(showBlocks(['apache2.service', 'nope.service']));
    expect(s.get('apache2.service')).toMatchObject({ LoadState: 'loaded', ActiveEnterTimestamp: '@1791543947', Description: 'The Apache HTTP Server' });
    expect(s.get('nope.service')?.LoadState).toBe('not-found');
    expect(unixStamp('@1791543947')).toBe(1791543947000);
    expect(unixStamp('')).toBeNull();
  });

  it('Apache: SSLCertificateFile per vhost (quotes, relative paths, comments, ${VARS} skipped)', () => {
    const refs = parseApacheCertRefs([
      { file: 'a.conf', text: '<VirtualHost *:443>\n  ServerName Shop.Example.com\n  SSLCertificateFile "/etc/ssl/my certs/shop.crt"\n</VirtualHost>\n<VirtualHost [2001:db8::1]:8443>\n  SSLCertificateFile ssl/local.pem\n  # SSLCertificateFile /old.pem\n  SSLCertificateFile ${X}/y.pem\n</VirtualHost>\n' },
      { file: 'b.conf', text: 'SSLCertificateFile /etc/ssl/global.pem\n<VirtualHost *:443>\n  ServerName other.example.com\n  SSLCertificateFile "/etc/ssl/my certs/shop.crt"\n</VirtualHost>\n' },
    ], '/etc/apache2');
    expect(refs).toEqual([
      { file: '/etc/ssl/my certs/shop.crt', sites: ['shop.example.com:443 (a.conf)', 'other.example.com:443 (b.conf)'], names: ['shop.example.com', 'other.example.com'] },
      { file: '/etc/apache2/ssl/local.pem', sites: ['default site:8443 (a.conf)'], names: [] },
      { file: '/etc/ssl/global.pem', sites: ['b.conf'], names: [] },
    ]);
  });

  it('openssl x509 output: expiry (GMT, padded day) and subject CN', () => {
    expect(parseX509(X509_SITE)).toEqual({ notAfter: Date.UTC(2027, 0, 6, 0, 34, 5), subject: 'CN=buildbox.tail0000.ts.net', cn: 'buildbox.tail0000.ts.net' });
    expect(parseX509(X509_CW)).toMatchObject({ notAfter: Date.UTC(2029, 0, 10, 3, 8, 31), cn: null });
    expect(parseX509('subject=C = US, O = Example, CN = example.org\nnotAfter=Sep 10 12:44:52 2036 GMT\n')).toMatchObject({ cn: 'example.org', notAfter: Date.UTC(2036, 8, 10, 12, 44, 52) });
    expect(parseX509('Could not open file').notAfter).toBeNull();
  });

  it('cron: schedules, users, notes; environment lines never returned; secrets masked', () => {
    const mine = parseCron(CRONTAB, 'crontab (sam)', false, 'sam');
    expect(mine.map((c) => c.schedule)).toEqual(['0 2 * * *', '*/5 * * * *', '@reboot']);
    expect(mine[0]).toEqual({ source: 'crontab (sam)', schedule: '0 2 * * *', user: 'sam', command: 'mysqldump -u root -p•••• shop > /srv/backups/shop.sql', note: 'nightly dump' });
    expect(mine[1].command).toBe('curl -s -H "Authorization: ••••" "https://x.example/…"'); // header value hidden whole, URL cut to scheme://host/…
    expect(mine[2]).toEqual({ source: 'crontab (sam)', schedule: '@reboot', user: 'sam', command: '/usr/bin/php /srv/www/cron.php' });
    const text = JSON.stringify(mine);
    for (const secret of ['hunter2hunter2', 'S3cretPass', 'abcdef0123456789abcdef', 'zzz123', 'MAILTO', 'DB_PASSWORD']) expect(text).not.toContain(secret);
    expect(parseCron(CRON_D_BACKUP, '/etc/cron.d/app-backup', true, '')).toEqual([{
      source: '/etc/cron.d/app-backup', schedule: '30 1 * * *', user: 'root', command: '/usr/local/bin/app-backup >> /var/log/backup.log 2>&1',
      note: "Nightly app backup (database and uploads), before the 02:30 snapshot.",
    }]);
    expect(parseCron('* * * * * root\n@weird root x\n', 'f', true, '')).toEqual([]);
    // Real cron field grammar (names, ranges, steps, lists); words are not schedules.
    expect(parseCron('09,39 * * * * a\n*/15 8-17 * jan,dec mon-fri b\n0 0 1 1 * c d\nthis is not a cron line\nthe cat sat on mat now\n', 'f', false, 'u').map((c) => c.command))
      .toEqual(['a', 'b', 'c d']);
    // crontab's template header and a lone "#" are not notes; env lines between a comment and its entry are fine.
    const tpl = parseCron('# Edit this file to introduce tasks\n#\n# m h  dom mon dow   command\n0 1 * * * /x\n# about y\nSHELL=/bin/bash\n0 2 * * * /y\n', 'f', false, 'u');
    expect(tpl).toEqual([{ source: 'f', schedule: '0 1 * * *', user: 'u', command: '/x' }, { source: 'f', schedule: '0 2 * * *', user: 'u', command: '/y', note: 'about y' }]);
  });

  it('maskSecrets hides secret-looking values and leaves ordinary commands alone', () => {
    const cases: Array<[string, string]> = [
      ['API_KEY=abc123 /usr/bin/x', 'API_KEY=•••• /usr/bin/x'],
      ['run --password hunter2 --verbose', 'run --password •••• --verbose'],
      ['run --token=xyz', 'run --token=••••'],
      ['curl https://user:pa55word@example.com/x', 'curl https://user:••••@example.com/x'],
      ['curl -u admin:pa55 https://x', 'curl -u admin:•••• https://x'],
      ['curl -H "Authorization: Bearer abcdef.ghijk"', 'curl -H "Authorization: ••••"'],
      ['mariadb-dump -uroot -pS3cret db', 'mariadb-dump -uroot -p•••• db'],
      ['echo sk-' + 'ant-api03-AAAAAAAAAAAAAAAAAAAA', 'echo ••••'],
      ['GITHUB=gh' + 'p_ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789', 'GITHUB=••••'],
      ['x a1b2c3d4e5f6a7b8c9d0e1f2a3b4c5d6e7f8 y', 'x •••• y'],
      ['https://h/x?api_key=k1&page=2', 'https://h/x?api_key=••••&page=2'],
    ];
    for (const [input, out] of cases) expect(maskSecrets(input), input).toBe(out);
    for (const keep of ['/usr/local/bin/app-backup >> /var/log/backup.log 2>&1', 'cp -pr /a /b', 'mkdir -p /x', 'tailscale cert --cert-file /etc/app/tls/buildbox.crt buildbox.tail0000.ts.net',
      'test -x /usr/lib/php/sessionclean && /usr/lib/php/sessionclean', '/var/backups/0123456789abcdef0123456789abcdef01.tar.gz']) {
      expect(maskSecrets(keep), keep).toBe(keep);
    }
  });
});

/* ------------------------------------------------ routes ------------------------------------------------ */

describe('routes /api/control/box', () => {
  let t: TestCtx;
  let app: FastifyInstance;
  let fake: FakeBox;
  let box: BoxControl;
  let store: TokenStore;
  const post = (url: string, payload: unknown = {}, csrf = true) => app.inject({ method: 'POST', url: `/api/control/box${url}`, payload: payload as object, headers: { cookie: t.cookie, ...(csrf ? { 'x-csrf-token': t.csrf } : {}) } });
  const get = (url: string) => app.inject({ method: 'GET', url: `/api/control/box${url}`, headers: { cookie: t.cookie } });
  const overview = async (q = '') => { const r = await get(`/overview${q}`); expect(r.statusCode).toBe(200); return r.json() as BoxOverview; };
  async function start(f: FakeBox = standardBox()) {
    if (app) await app.close();
    fake = f;
    ({ box, store } = makeBox(fake));
    app = await buildApp(t.ctx, [controlBoxRoutesFor(box)]);
  }

  beforeAll(() => { t = makeCtx(); });
  beforeEach(async () => { await start(); });
  afterEach(() => { expect(fake.violations).toEqual([]); });
  afterAll(async () => { await app?.close(); await t.cleanup(); });

  it('the default export wires the real service (these refusals happen before any command runs)', async () => {
    const real = await buildApp(t.ctx, [controlBoxRoutes]);
    const h = { cookie: t.cookie, 'x-csrf-token': t.csrf };
    expect((await real.inject({ method: 'POST', url: '/api/control/box/service/preview', payload: { unit: 'codeworks', action: 'restart' }, headers: h })).statusCode).toBe(403);
    expect((await real.inject({ method: 'POST', url: '/api/control/box/service/apply', payload: { token: 'y'.repeat(40) }, headers: h })).statusCode).toBe(400);
    expect((await real.inject({ method: 'POST', url: '/api/control/box/snapshot/apply', payload: { token: 'y'.repeat(40) }, headers: h })).statusCode).toBe(400);
    await real.close();
    // Real deps use the store every Control route shares: single-use, whichever side takes it.
    const tok = realBoxDeps().tokens.create({ kind: 'box-test', n: 1 });
    expect(takeShared(tok)).toEqual({ kind: 'box-test', n: 1 });
    expect(realBoxDeps().tokens.take(tok)).toBeNull();
  });

  it('needs a login, and CSRF for changes', async () => {
    expect((await app.inject({ method: 'GET', url: '/api/control/box/overview' })).statusCode).toBe(401);
    expect((await post('/snapshot/preview', {}, false)).statusCode).toBe(403);
    expect((await post('/service/preview', { unit: 'mariadb', action: 'restart' }, false)).statusCode).toBe(403);
    expect(fake.calls).toEqual([]);
  });

  it.skipIf(IN_CLEAN_SOURCE)('GET /overview describes the box', async () => {
    const o = await overview();
    expect(o).toMatchObject({
      at: NOW, host: 'buildbox', os: 'Ubuntu 26.04.1 LTS', uptime: 340764, load: [3.23, 2.57, 1.76],
      cpu: { cores: 12, model: 'AMD Ryzen 7 Example CPU' },
      mem: { total: 16000000 * 1024, used: 8000000 * 1024, avail: 8000000 * 1024, swapTotal: 2000000 * 1024, swapUsed: 500000 * 1024 },
    });
    expect(o.disks.map((d) => [d.mount, d.coveredBySnapshots])).toEqual([['/', true], ['/boot', false], ['/srv', false], ['/backup/my disk', false]]);
    // Snapshots, with the 70% warning and the remove command the owner can copy (never run here).
    expect(o.snapshots).toMatchObject({ available: true, vg: 'ubuntu-vg', vgFree: 200000000000, vgSize: 900000000000, snapSize: 12 * G });
    expect(o.snapshots.items.map((s) => [s.name, s.pct])).toEqual([['snap-20261009-2036', 72.5], ['snap-20261010-1145', 2.27]]);
    expect(o.snapshots.items[0].removeCommand).toBe('sudo lvremove ubuntu-vg/snap-20261009-2036');
    expect(o.snapshots.warning).toMatch(/snap-20261009-2036 is 72\.5% full/);
    expect(o.tailscale).toMatchObject({ available: true, state: 'Running', self: { name: 'buildbox', ip: '100.64.0.2' } });
    expect(o.tailscale.peers).toHaveLength(3);
    expect(o.firewall).toEqual({ available: true, active: false, summary: 'Inactive: ufw is not filtering anything' }); // the rule lines never leave the server
    // Services in a fixed order; not-found units dropped; restartable only for the allowlist.
    expect(o.services.map((s) => s.unit)).toEqual(['codeworks.service', 'apache2.service', 'mariadb.service', ...[WORKER, QUEUE, TIMER].sort(), 'tailscaled.service', 'ssh.service', 'cron.service']);
    const svc = Object.fromEntries(o.services.map((s) => [s.unit, s]));
    expect(svc['apache2.service']).toEqual({ unit: 'apache2.service', description: 'The Apache HTTP Server', load: 'loaded', active: 'active', sub: 'running', since: 1791543947000, restartable: true, reloadable: true });
    expect(svc[TIMER]).toMatchObject({ active: 'inactive', since: 1791652860000, restartable: false, triggeredBy: `${UNIT}timer.timer` });
    expect(svc[QUEUE]).toMatchObject({ active: 'failed', restartable: true, since: 1791600000000 });
    for (const u of ['codeworks.service', 'ssh.service', 'tailscaled.service']) expect(svc[u]).toMatchObject({ restartable: false, note: expect.any(String) });
    expect(svc['cron.service'].restartable).toBe(false);
    // Certificates: soonest expiry first; the root-only one read through sudo -n; keys and /etc/ssl/private never read.
    expect(o.certs.map((c) => [c.name, c.daysLeft])).toEqual([
      ['buildbox.tail0000.ts.net', Math.floor((Date.UTC(2027, 0, 6, 0, 34, 5) - NOW) / 86_400_000)],
      ['buildbox', Math.floor((Date.UTC(2029, 0, 10, 3, 8, 31) - NOW) / 86_400_000)],
      ['snakeoil.pem', null],
    ]);
    const cw = o.certs.find((c) => c.name === 'buildbox')!;
    expect(cw).toMatchObject({ file: path.join(realTmp, 'cw-tls', 'codeworks.pem'), sites: ['buildbox:7443 (codeworks.conf)', 'buildbox:7444 (codeworks.conf)'] });
    expect(cw).not.toHaveProperty('subject'); // the certificate subject is never sent either
    expect(o.certs[2]).toMatchObject({ file: '/etc/ssl/private/snakeoil.pem', sites: ['default site:8443 (odd.conf)'], error: expect.stringMatching(/private keys/) });
    expect(fake.calls.filter((c) => /\.key\b|\/etc\/ssl\/private|never\/read|commented/.test(c))).toEqual([]);
    expect(fake.calls).toContain(`sudo -n /usr/bin/openssl x509 -noout -enddate -subject -in ${SITE_CERT}`);
    // Cron: crontab + /etc/cron.d (names with dots skipped, like cron does), secrets masked.
    expect(o.cron.map((c) => `${c.source} | ${c.schedule} | ${c.user}`)).toEqual([
      'crontab (sam) | 0 2 * * * | sam', 'crontab (sam) | */5 * * * * | sam', 'crontab (sam) | @reboot | sam',
      `${path.join(realTmp, 'cron.d', 'app-backup')} | 30 1 * * * | root`,
    ]);
    const body = JSON.stringify(o);
    for (const secret of ['hunter2hunter2', 'S3cretPass', 'abcdef0123456789abcdef', 'zzz123', 'SECRETAUTHURL', 'nodekey', 'PRIVATE KEY', '/should/not/appear']) expect(body).not.toContain(secret);
  });

  it('caches the overview 15 s, sudo probes longer, and ?fresh=1 re-reads', async () => {
    await overview();
    const first = fake.calls.length;
    await overview();
    expect(fake.calls.length).toBe(first); // cached
    clock.t += 16_000;
    await overview();
    expect(fake.count(/^df /)).toBe(2);
    expect(fake.count(/^sudo -n \/usr\/sbin\/lvs /)).toBe(1); // snapshots: 60 s
    expect(fake.count(/^sudo -n \/usr\/sbin\/ufw /)).toBe(1); // firewall: 5 min
    expect(fake.count(/x509/)).toBe(2); // certs: 10 min (two certificates read once)
    clock.t += 60_000;
    await overview();
    expect(fake.count(/^sudo -n \/usr\/sbin\/lvs /)).toBe(2);
    expect(fake.count(/^sudo -n \/usr\/sbin\/ufw /)).toBe(1);
    clock.t += 5_000;
    await overview('?fresh=1');
    expect(fake.count(/^df /)).toBe(4);
  });

  it('shows a section as unavailable when sudo is refused or a tool is missing', async () => {
    await start(standardBox()
      .on(`sudo -n ${SUDO.lvs} ${LVS_ARGS.join(' ')}`, { code: 1, stderr: 'sudo: a password is required\n' })
      .on(`sudo -n ${SUDO.ufw} status verbose`, { code: 1, stderr: 'sudo: /usr/sbin/ufw: command not found\n' })
      .on('tailscale status --json', { code: -1, missing: true, stderr: 'spawn /usr/bin/tailscale ENOENT' })
      .on(`sudo -n ${SUDO.openssl} x509 -noout -enddate -subject -in ${SITE_CERT}`, { code: 1, stderr: 'sudo: a password is required\n' }));
    const o = await overview();
    expect(o.snapshots).toMatchObject({ available: false, reason: 'sudo refused: sudo: a password is required', items: [] });
    expect(o.firewall).toMatchObject({ available: false, active: null, reason: expect.stringMatching(/^not installed/) });
    expect(o.tailscale).toEqual({ available: false, reason: 'Tailscale is not installed', self: null, peers: [] });
    expect(o.certs.find((c) => c.file === SITE_CERT)).toMatchObject({ notAfter: null, error: 'sudo refused: sudo: a password is required' });
    expect(o.disks).toHaveLength(4); // the rest still loads
  });

  it('a section that breaks does not take the overview down', async () => {
    await start(standardBox()
      .on(`df ${DF_ARGS.join(' ')}`, () => { throw new Error('boom'); })
      .on(`sudo -n ${SUDO.lvs} ${LVS_ARGS.join(' ')}`, () => { throw new Error('lvs exploded with password=hunter2'); }));
    const o = await overview();
    expect(o.disks).toEqual([]);
    expect(o.snapshots).toMatchObject({ available: false, reason: 'error: lvs exploded with password=••••' });
    expect(o.services.length).toBeGreaterThan(0);
  });

  describe('service restart', () => {
    it('validates the request and never offers CodeWorks, SSH, Tailscale or unlisted units', async () => {
      expect((await post('/service/preview', { unit: 'mariadb', action: 'stop' })).statusCode).toBe(400);
      expect((await post('/service/preview', { unit: '../etc/passwd', action: 'restart' })).statusCode).toBe(400);
      expect((await post('/service/preview', { unit: 'a b', action: 'restart' })).statusCode).toBe(400);
      expect((await post('/service/preview', { action: 'restart' })).statusCode).toBe(400);
      for (const unit of ['codeworks', 'ssh.service', 'tailscaled', 'cron', TIMER, 'docker']) {
        const r = await post('/service/preview', { unit, action: 'restart' });
        expect(r.statusCode, unit).toBe(403);
        expect(r.json().token).toBeUndefined();
      }
      expect((await post('/service/preview', { unit: 'codeworks', action: 'restart' })).json().error).toMatch(/CodeWorks itself/);
      expect(fake.calls).toEqual([]);
      expect(store.size()).toBe(0);
    });

    it.skipIf(IN_CLEAN_SOURCE)('404 when an allowlisted unit is not installed', async () => {
      await start(standardBox().on(new RegExp(`^systemctl show -p ${SHOW_PROPS} --timestamp=unix ${WORKER.replace(/\./g, '\\.')}$`), { stdout: showBlocks([WORKER], { [WORKER]: { LoadState: 'not-found' } }) }));
      expect((await post('/service/preview', { unit: base(WORKER), action: 'restart' })).statusCode).toBe(404);
      expect(store.size()).toBe(0);
    });

    it('preview → apply runs exactly the previewed command, once', async () => {
      const p = await post('/service/preview', { unit: 'mariadb', action: 'restart' });
      expect(p.statusCode).toBe(200);
      const pv = p.json();
      expect(pv).toMatchObject({ command: 'sudo -n /usr/bin/systemctl restart mariadb.service', unit: 'mariadb.service', state: 'active (running)', dropsConnection: false });
      expect(pv.effect).toMatch(/MariaDB/);
      expect(pv.token).toMatch(/^[A-Za-z0-9_-]{32,64}$/);
      expect(fake.count(/restart/)).toBe(0); // preview runs nothing
      const a = await post('/service/apply', { token: pv.token });
      expect(a.statusCode).toBe(200);
      expect(a.json()).toEqual({ ok: true, output: 'mariadb.service is now active (running).', unit: 'mariadb.service', state: 'active (running)' });
      expect(fake.calls.filter((c) => c.startsWith('sudo '))).toEqual(['sudo -n /usr/bin/systemctl restart mariadb.service']);
      const again = await post('/service/apply', { token: pv.token });
      expect(again.statusCode).toBe(400);
      expect(fake.count(/restart/)).toBe(1);
    });

    it('apache2: config test first, --no-block, and refused when the config is broken', async () => {
      const pv = (await post('/service/preview', { unit: 'apache2.service', action: 'restart' })).json();
      expect(pv).toMatchObject({ command: 'sudo -n /usr/bin/systemctl restart --no-block apache2.service', dropsConnection: true });
      expect(pv.effect).toMatch(/including|includes this page/);
      expect(pv.effect).toMatch(/Config check: Syntax OK/);
      expect(fake.calls).toContain('sudo -n /usr/sbin/apache2ctl configtest');
      const a = (await post('/service/apply', { token: pv.token })).json();
      expect(a).toMatchObject({ ok: true, unit: 'apache2.service', state: null });
      expect(a.output).toMatch(/Restart queued/);
      expect(fake.calls).toContain('sudo -n /usr/bin/systemctl restart --no-block apache2.service');

      await start(standardBox().on(`sudo -n ${SUDO.apache2ctl} configtest`, { code: 1, stderr: 'AH00526: Syntax error on line 3 of /etc/apache2/sites-enabled/x.conf:\nInvalid command \'Foo\'\n' }));
      const bad = await post('/service/preview', { unit: 'apache2', action: 'restart' });
      expect(bad.statusCode).toBe(409);
      expect(bad.json()).toMatchObject({ error: expect.stringMatching(/config test failed/), output: expect.stringMatching(/AH00526/) });
      expect(store.size()).toBe(0);
      expect(fake.count(/restart/)).toBe(0);
    });

    it('apache2 reload: config test first, sites stay up, Apache only', async () => {
      await start(standardBox().on('sudo -n /usr/bin/systemctl reload apache2.service', { code: 0 }));
      const pv = (await post('/service/preview', { unit: 'apache2', action: 'reload' })).json();
      expect(pv).toMatchObject({ command: 'sudo -n /usr/bin/systemctl reload apache2.service', unit: 'apache2.service', dropsConnection: false });
      expect(pv.effect).toMatch(/Every site stays up, this page included/);
      expect(fake.calls).toContain('sudo -n /usr/sbin/apache2ctl configtest');
      const a = (await post('/service/apply', { token: pv.token })).json();
      expect(a).toMatchObject({ ok: true, unit: 'apache2.service' });
      expect(a.output).toMatch(/re-read its configuration/);
      expect(fake.calls).toContain('sudo -n /usr/bin/systemctl reload apache2.service');
      expect((await post('/service/preview', { unit: 'mariadb', action: 'reload' })).statusCode).toBe(400);
      await start(standardBox().on(`sudo -n ${SUDO.apache2ctl} configtest`, { code: 1, stderr: 'AH00526: Syntax error\n' }));
      const bad = await post('/service/preview', { unit: 'apache2', action: 'reload' });
      expect(bad.statusCode).toBe(409);
      expect(bad.json().error).toMatch(/Nothing was reloaded/);
    });

    it.skipIf(IN_CLEAN_SOURCE)('a failed restart reports ok:false with what systemctl said', async () => {
      await start(standardBox().on(`sudo -n /usr/bin/systemctl restart ${QUEUE}`, { code: 1, stderr: `Job for ${QUEUE} failed because the control process exited with error code.\n` }));
      const pv = (await post('/service/preview', { unit: base(QUEUE), action: 'restart' })).json();
      const a = (await post('/service/apply', { token: pv.token })).json();
      expect(a).toEqual({ ok: false, output: `Job for ${QUEUE} failed because the control process exited with error code.`, unit: QUEUE, state: null });
    });

    it('rejects unknown, expired and wrong-kind tokens without running anything', async () => {
      expect((await post('/service/apply', { token: 'x'.repeat(40) })).statusCode).toBe(400);
      expect((await post('/service/apply', {})).statusCode).toBe(400);
      expect((await post('/service/apply', { token: { $ne: 1 } })).statusCode).toBe(400);
      const pv = (await post('/service/preview', { unit: 'mariadb', action: 'restart' })).json();
      clock.t += 10 * 60_000 + 1;
      expect((await post('/service/apply', { token: pv.token })).statusCode).toBe(400);
      clock.t = NOW;
      const snap = (await post('/snapshot/preview')).json();
      expect((await post('/service/apply', { token: snap.token })).statusCode).toBe(400);
      // A forged payload in the shared store (e.g. another route's bug) still can't restart an unlisted unit.
      const forged = store.create({ kind: 'box-service-restart', unit: 'codeworks.service', argv: ['-n', '/usr/bin/systemctl', 'restart', 'codeworks.service'] });
      expect((await post('/service/apply', { token: forged })).statusCode).toBe(400);
      const forged2 = store.create({ kind: 'box-service-restart', unit: 'mariadb.service', argv: ['-n', '/usr/bin/systemctl', 'stop', 'mariadb.service'] });
      expect((await post('/service/apply', { token: forged2 })).statusCode).toBe(400);
      expect(fake.count(/restart|snap$|stop/)).toBe(0);
    });

    it('one change at a time', async () => {
      let release!: () => void;
      const gate = new Promise<void>((r) => { release = r; });
      await start(standardBox().on('sudo -n /usr/bin/systemctl restart mariadb.service', async () => { await gate; return {}; }));
      const t1 = (await post('/service/preview', { unit: 'mariadb', action: 'restart' })).json().token;
      const t2 = (await post('/snapshot/preview')).json().token;
      const first = post('/service/apply', { token: t1 });
      for (let i = 0; i < 200 && !fake.calls.includes('sudo -n /usr/bin/systemctl restart mariadb.service'); i++) await new Promise((r) => setTimeout(r, 5));
      expect(fake.calls).toContain('sudo -n /usr/bin/systemctl restart mariadb.service');
      const second = await post('/snapshot/apply', { token: t2 });
      expect(second.statusCode).toBe(409);
      release();
      expect((await first).statusCode).toBe(200);
      expect((await post('/snapshot/apply', { token: t2 })).statusCode).toBe(200); // the 409 did not use up the token
    });
  });

  describe('snapshot', () => {
    it('preview shows the exact command and that /data is not covered; apply runs snap once', async () => {
      await overview();
      const p = await post('/snapshot/preview');
      expect(p.statusCode).toBe(200);
      const pv = p.json();
      expect(pv).toMatchObject({ command: 'sudo -n /usr/local/bin/snap', size: 12 * G, vgFree: 200000000000, name: expect.stringMatching(/^snap-\d{8}-\d{4}$/) });
      expect(pv.effect).toContain(`NOT for ${profile().dataRoot}:`); // the profile's data disk
      expect(pv.effect).toMatch(/CodeWorks never does it/);
      expect(pv.warning).toMatch(/72\.5% full/);
      expect(fake.count(/^sudo -n \/usr\/local\/bin\/snap$/)).toBe(0);
      const lvsBefore = fake.count(/^sudo -n \/usr\/sbin\/lvs /);
      const a = await post('/snapshot/apply', { token: pv.token });
      expect(a.json()).toEqual({ ok: true, output: 'Created snap-20261010-1200\n  Logical volume "snap-20261010-1200" created.', name: 'snap-20261010-1200', warnings: [] });
      expect(fake.count(/^sudo -n \/usr\/local\/bin\/snap$/)).toBe(1);
      expect((await post('/snapshot/apply', { token: pv.token })).statusCode).toBe(400);
      await overview(); // the change invalidated the caches: snapshots are read again
      expect(fake.count(/^sudo -n \/usr\/sbin\/lvs /)).toBe(lvsBefore + 1);
    });

    it("surfaces snap's WARNING lines", async () => {
      await start(standardBox().on(`sudo -n ${SUDO.snap}`, { stdout: 'Created snap-20261010-1201\nWARNING: snap-20261009-2036 is 81.00% full (of 16.00g). The snapshot size may need increasing.\n' }));
      const pv = (await post('/snapshot/preview')).json();
      const a = (await post('/snapshot/apply', { token: pv.token })).json();
      expect(a.name).toBe('snap-20261010-1201');
      expect(a.warnings).toEqual(['WARNING: snap-20261009-2036 is 81.00% full (of 16.00g). The snapshot size may need increasing.']);
    });

    it('refuses when the next snapshot would not fit, or when sudo is refused', async () => {
      await start(standardBox().on(`sudo -n ${SUDO.lvs} ${LVS_ARGS.join(' ')}`, { stdout: [lvRow('snap-20261009-2036', 16 * G, '10.00', '2026-10-09 20:36:24 +0100', 'ubuntu-lv', 'swi-a-s---', 4 * G)].join('\n') }));
      const r = await post('/snapshot/preview');
      expect(r.statusCode).toBe(409);
      expect(r.json()).toMatchObject({ error: expect.stringMatching(/Only 4G is free/), removeCommands: ['sudo lvremove ubuntu-vg/snap-20261009-2036'] });
      await start(standardBox().on(`sudo -n ${SUDO.lvs} ${LVS_ARGS.join(' ')}`, { code: 1, stderr: 'sudo: a password is required\n' }));
      expect((await post('/snapshot/preview')).statusCode).toBe(409);
      expect(store.size()).toBe(0);
      expect(fake.count(/\/usr\/local\/bin\/snap$/)).toBe(0);
    });
  });
});
