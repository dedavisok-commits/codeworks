import { describe, it, expect, afterAll } from 'vitest';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DEFAULT_INSTALL_DIR, readInstallSteps } from '../src/lib/installSteps.js';
import { buildStandaloneInstaller, DEFAULT_PICKS, DOORS, sq, standaloneOptions } from '../../scripts/make-installer.ts';

// The standalone installer (scripts/make-installer.ts) and the door's Apache sites (deploy/install/standalone/). Never run
// for real here: rendered, read, checked with `bash -n`, and Apache's own config test on a scratch folder of its own
// (`apache2 -t -d <scratch> -f <scratch conf>`, which binds nothing and touches nothing of this server's Apache).
// npx vitest run server/test/standaloneInstaller.test.ts

const SA = path.join(DEFAULT_INSTALL_DIR, 'standalone');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'cwinstaller-'));
afterAll(() => fs.rmSync(tmp, { recursive: true, force: true }));
const bashN = (text: string) => spawnSync('bash', ['-n'], { input: text, encoding: 'utf8' });
const script = buildStandaloneInstaller();

describe('the standalone installer', () => {
  it('is valid bash, takes the standalone steps in order, and installs OpenClaw only when it is picked', () => {
    const r = bashN(script);
    expect(r.status, r.stderr).toBe(0);
    const begins = [...script.matchAll(/^begin ([a-z-]+)$/gm)].map((m) => m[1]);
    expect(begins).toEqual(readInstallSteps('clean', DEFAULT_INSTALL_DIR, 'standalone').map((s) => s.id));
    expect(begins).toEqual(['check', 'ubuntu', 'door', 'upgrade', 'user', 'web', 'lamp', 'tools', 'claude', 'browser', 'openclaw', 'extras', 'share', 'codeworks', 'codeserver', 'opengrep', 'sandbox', 'restic', 'mise', 'gh', 'ready']);
    // OpenClaw is in both editions, an option that is off unless picked (--with openclaw):
    // its step runs only inside its option's test, and it is not one of the default picks.
    expect(script).toMatch(/if cw_opt openclaw; then\n(?:[^\n]*\n)*?begin openclaw\n/);
    expect(DEFAULT_PICKS).not.toContain('openclaw');
    expect(script).not.toMatch(/\{\{|^#@/m);
  });

  it('never makes a temporary web login, never runs the rented steps, never opens a web port to the internet', () => {
    expect(script).not.toContain('new-temp');
    expect(script).not.toContain('codeworks-dos-setup');
    for (const id of ['ssh', 'firewall', 'tailscale', 'cloudflared', 'pieces']) expect(script, id).not.toMatch(new RegExp(`^begin ${id}$`, 'm'));
    // the only rules it adds: SSH's own ports, and the door's two from the tailnet
    expect(script).not.toMatch(/ufw allow (?!"\$CW_PORT\/tcp"|in on tailscale0)/);
    expect(script).toContain("ufw allow in on tailscale0 to any port 743:744 proto tcp");
    expect(script).toContain('[ "$CW_UFW_WAS" = active ] || ufw --force enable');
  });

  it('knows the options its steps have, picks Claude Code and code-server by default, and only takes the three doors', () => {
    const opts = standaloneOptions(readInstallSteps('clean', DEFAULT_INSTALL_DIR, 'standalone'));
    expect(opts).toEqual(['browser', 'claude', 'codeserver', 'extras', 'lamp', 'openclaw', 'share']);
    expect(DEFAULT_PICKS).toEqual(['claude', 'codeserver']);
    expect(DOORS).toEqual(['tailscale', 'ssh', 'cloudflare']);
    expect(script).toContain('declare -A CW_OPT=([browser]=false [claude]=false [codeserver]=false [extras]=false [lamp]=false [openclaw]=false [share]=false)');
    expect(script).toContain('case "$CW_DOOR" in tailscale|ssh|cloudflare) ;;');
  });

  it('refuses to run without its door, its package, or as anyone but root (run for real only up to the argument checks)', () => {
    const file = path.join(tmp, 'codeworks-install');
    fs.writeFileSync(file, script, { mode: 0o755 });
    const run = (...args: string[]) => spawnSync('bash', [file, ...args], { encoding: 'utf8', env: { PATH: process.env.PATH ?? '/usr/bin:/bin' } });
    expect(run('--door', 'open').stderr).toMatch(/I don't know|pick a door|run me as root/);
    expect(run('--bogus').stderr).toMatch(/I don't know "--bogus"/);
    // As this test's own user, it stops at the root check before it reads, writes or installs anything.
    const r = run('--door', 'ssh', '--package', '/nonexistent.tar.gz');
    expect(r.status).toBe(2);
    expect(r.stderr).toMatch(/run me as root/);
    expect(fs.existsSync('/var/lib/codeworks-install/status.json') && fs.statSync('/var/lib/codeworks-install/status.json').mtimeMs > Date.now() - 5000).toBe(false);
  });

  it('installs Claude Code from Anthropic\'s stable channel, never a pinned version (100-claude.sh rendered for clean)', () => {
    expect(bashN(script).status).toBe(0);
    const at = script.indexOf('\nbegin claude\n');
    expect(at).toBeGreaterThan(-1);
    const claude = script.slice(at, script.indexOf('\nbegin ', at + 1));
    expect(claude).not.toMatch(/\{\{|CLAUDE_/);
    expect(claude).toContain('npm install -g @anthropic-ai/claude-code@stable');
    expect(claude).not.toContain('DISABLE_UPDATES');
  });

  it('quotes words for bash safely', () => {
    expect(sq("Putting CodeWorks' pieces in place")).toBe("'Putting CodeWorks'\\'' pieces in place'");
    expect(bashN(`x=${sq("a'b\"c$d`e")}`).status).toBe(0);
  });
});

describe('the door\'s Apache sites', () => {
  const ssh = fs.readFileSync(path.join(SA, 'apache-door-ssh.conf'), 'utf8');
  const ts = fs.readFileSync(path.join(SA, 'apache-door-tailscale.conf'), 'utf8');
  const dos = fs.readFileSync(path.join(DEFAULT_INSTALL_DIR, '..', 'dos', 'apache-codeworks.conf'), 'utf8');
  const code = (t: string) => t.split('\n').filter((l) => !/^\s*#/.test(l)).join('\n');

  it('every door denies the program-only routes (whatever the door: CodeWorks refuses them too)', () => {
    for (const [name, t] of [['ssh', ssh], ['tailscale', ts], ['cloudflare', dos]] as const) {
      expect(code(t), name).toContain('<LocationMatch "^/api/hooks/?$">');
      expect(code(t), name).toContain('<Location /api/mod/>');
      expect(code(t), name).toContain('<Location /api/editor/>');
    }
  });

  it('a private door listens only on its own addresses, stamps every visit after dropping the visitor\'s copy, and refuses other names', () => {
    for (const [name, t] of [['ssh', ssh], ['tailscale', ts]] as const) {
      const c = code(t);
      const listens = [...c.matchAll(/^Listen\s+(\S+)/gm)].map((m) => m[1]);
      expect(listens.length, name).toBeGreaterThan(1);
      // ports below 1024 on the server's side: only root can listen there
      for (const l of listens) expect(l, name).toMatch(name === 'ssh' ? /^127\.0\.0\.1:74[34]$/ : /^(@IP4@|\[@IP6@\]):74[34]$/);
      expect(c.match(/RequestHeader unset X-Forwarded-For early/g)?.length, name).toBe(2);
      expect(c.match(/<Location \/server-status>\n\s+Require all denied/g)?.length, name).toBe(2);
      expect(c.match(/<Location \/server-info>\n\s+Require all denied/g)?.length, name).toBe(2);
      expect(c, name).not.toMatch(/<VirtualHost[^>]*(\*|0\.0\.0\.0|_default_)/);
      expect(c.match(/RequestHeader unset X-CW-Door early/g)?.length, name).toBe(2);
      expect(c, name).toContain('RequestHeader set X-CW-Door "${CW_DOOR_APP_STAMP}"');
      expect(c, name).toContain('RequestHeader set X-CW-Door "${CW_DOOR_PREVIEW_STAMP}"');
      expect(c, name).toContain('Include /etc/apache2/codeworks-door-secret.conf');
      expect(c, name).toContain('ServerName codeworks-door-refused.invalid');
      expect(c.indexOf('codeworks-door-refused.invalid'), name).toBeLessThan(c.indexOf('ProxyPass'));
    }
    expect(code(ts)).toContain('Require ip 100.64.0.0/10 fd7a:115c:a1e0::/48');
    expect(code(ts)).toContain('Require not ip @IP4@ @IP6@');
  });

  const apache = '/usr/sbin/apache2';
  const mods = '/usr/lib/apache2/modules';
  const haveApache = fs.existsSync(apache) && fs.existsSync(path.join(mods, 'mod_ssl.so'));

  /** Apache's own config test of a rendered site, in a scratch ServerRoot (nothing bound, nothing of this server's Apache read). */
  function configTest(site: string): { status: number | null; out: string } {
    const root = fs.mkdtempSync(path.join(tmp, 'root-'));
    fs.mkdirSync(path.join(root, 'logs'));
    fs.mkdirSync(path.join(root, 'run'));
    const secret = path.join(root, 'secret.conf');
    fs.writeFileSync(secret, 'Define CW_DOOR_APP_STAMP aaaa\nDefine CW_DOOR_PREVIEW_STAMP bbbb\n');
    const crt = path.join(root, 'door.crt');
    const key = path.join(root, 'door.key');
    const ssl = spawnSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '1', '-subj', '/CN=box.tail0000.ts.net', '-keyout', key, '-out', crt], { encoding: 'utf8' });
    if (ssl.status !== 0) throw new Error(`openssl: ${ssl.stderr}`);
    const rendered = site.replaceAll('/etc/apache2/codeworks-door-secret.conf', secret).replaceAll('/etc/codeworks/tls/door.crt', crt).replaceAll('/etc/codeworks/tls/door.key', key);
    fs.writeFileSync(path.join(root, 'site.conf'), rendered);
    const load = ['mpm_event', 'authz_core', 'authz_host', 'headers', 'proxy', 'proxy_http', 'proxy_wstunnel', 'ssl', 'rewrite', 'remoteip']
      .map((m) => `LoadModule ${m}_module ${mods}/mod_${m}.so`).join('\n');
    fs.writeFileSync(path.join(root, 'apache2.conf'), [
      `ServerRoot ${root}`, `DefaultRuntimeDir ${root}/run`, `PidFile ${root}/run/apache.pid`, `Mutex file:${root}/run default`,
      `Define APACHE_LOG_DIR ${root}/logs`, `ErrorLog ${root}/logs/error.log`, 'ServerName localhost', load, `Include ${root}/site.conf`, '',
    ].join('\n'));
    const r = spawnSync(apache, ['-t', '-d', root, '-f', path.join(root, 'apache2.conf')], { encoding: 'utf8', env: { PATH: '/usr/sbin:/usr/bin:/bin' } });
    return { status: r.status, out: `${r.stdout}${r.stderr}` };
  }

  it.skipIf(!haveApache)('Apache takes the ssh door as installed', () => {
    const r = configTest(ssh);
    expect(r.status, r.out).toBe(0);
    expect(r.out).toMatch(/Syntax OK/);
  });

  it.skipIf(!haveApache)('Apache takes the tailscale door as the installer fills it in, with an IPv6 address and without one', () => {
    const fill = (t: string) => t.replaceAll('@HOST@', 'box.tail0000.ts.net').replaceAll('@IP4@', '100.64.0.6');
    // the same sed lines as deploy/install/steps/155-codeworks.sh
    const withV6 = fill(ts).replaceAll('@IP6@', 'fd7a:115c:a1e0::1').replace(/[ \t]*#ip6only$/gm, '');
    const withoutV6 = fill(ts).split('\n').filter((l) => !/#ip6only$/.test(l)).join('\n').replace(/ \[@IP6@\]:[0-9]*/g, '').replace(/ @IP6@/g, '');
    for (const [name, t] of [['with IPv6', withV6], ['without', withoutV6]] as const) {
      expect(code(t), name).not.toMatch(/@[A-Z0-9]+@|#ip6only/);
      const r = configTest(t);
      expect(r.status, `${name}: ${r.out}`).toBe(0);
    }
  });

  it('the installer fills the tailscale door with the same sed lines this test uses', () => {
    const step = fs.readFileSync(path.join(DEFAULT_INSTALL_DIR, 'steps', '155-codeworks.sh'), 'utf8');
    expect(step).toContain(`sed -i -e "s/@IP6@/$CW_IP6/g" -e 's/[[:space:]]*#ip6only$//'`);
    expect(step).toContain(`sed -i -e '/#ip6only$/d' -e 's/ \\[@IP6@\\]:[0-9]*//g' -e 's/ @IP6@//g'`);
    expect(step).toContain(`-e "s/@HOST@/$CW_HOST/g" -e "s/@IP4@/$CW_IP4/g"`);
  });
});

describe('the door\'s tools', () => {
  it('are valid bash, refuse to run as anyone but root, and never take a password as an argument', () => {
    for (const tool of ['codeworks-setup', 'codeworks-door']) {
      const file = path.join(SA, tool);
      const text = fs.readFileSync(file, 'utf8');
      expect(bashN(text).status, tool).toBe(0);
      expect(text, tool).toContain('[ "$(id -u)" = 0 ] || die');
      const r = spawnSync('bash', [file, 'status'], { encoding: 'utf8' });
      expect(r.status, tool).not.toBe(0);
      expect(r.stderr, tool).toMatch(/run this as root/);
    }
    const setup = fs.readFileSync(path.join(SA, 'codeworks-setup'), 'utf8');
    expect(setup).toContain('read -rs');
    expect(setup).toContain("printf '%s\\n%s\\n' \"$A\" \"$B\" | run_cli set-password");
  });
});

describe('the ssh door\'s change to SSH (045-door.sh), on a scratch sshd config only', () => {
  const step = fs.readFileSync(path.join(DEFAULT_INSTALL_DIR, 'steps', '045-door.sh'), 'utf8');
  const sshBody = step.slice(step.indexOf('  ssh)\n') + '  ssh)\n'.length, step.indexOf('  cloudflare)\n')).replace(/;;\s*$/, '');
  const haveSshd = fs.existsSync('/usr/sbin/sshd') && spawnSync('ssh-keygen', ['-?'], { encoding: 'utf8' }).error === undefined;

  /** Runs the ssh branch against a scratch sshd config (its own folder of drop-ins and host key); never this server's SSH. */
  function run(mainLines: string[], opts: { failTest?: boolean; dropIns?: Record<string, string> } = {}) {
    const dir = fs.mkdtempSync(path.join(tmp, 'sshd-'));
    const d = path.join(dir, 'sshd_config.d');
    fs.mkdirSync(d);
    for (const [n, t] of Object.entries(opts.dropIns ?? {})) fs.writeFileSync(path.join(d, n), t);
    const key = path.join(dir, 'hostkey');
    const kg = spawnSync('ssh-keygen', ['-q', '-t', 'ed25519', '-N', '', '-f', key], { encoding: 'utf8' });
    if (kg.status !== 0) throw new Error(`ssh-keygen: ${kg.stderr}`);
    const main = path.join(dir, 'sshd_config');
    fs.writeFileSync(main, [`Include ${d}/*.conf`, `HostKey ${key}`, 'UsePAM no', ...mainLines, ''].join('\n'));
    let body = sshBody.replace('CW_SSHD_MAIN=/etc/ssh/sshd_config', `CW_SSHD_MAIN=${main}`).replace('CW_SSHD_DIR=/etc/ssh/sshd_config.d', `CW_SSHD_DIR=${d}`);
    if (opts.failTest) body = body.replace('if ! /usr/sbin/sshd -t -f', 'if ! cw_sshd_refuses -t -f');
    const harness = [
      'set -Eeuo pipefail',
      'fail() { echo "FAIL: $*" >&2; exit 1; }',
      'systemctl() { echo "systemctl $*"; }',
      'cw_sshd_refuses() { echo "sshd: refused" >&2; return 1; }',
      'CW_SSH_USER=tess',
      'id() { return 0; }',
      body,
    ].join('\n');
    const r = spawnSync('bash', ['-c', harness], { encoding: 'utf8' });
    const drop = path.join(d, 'zz-codeworks-door.conf');
    const eff = (user: string) => {
      const t = spawnSync('/usr/sbin/sshd', ['-T', '-f', main, '-C', `user=${user},host=localhost,addr=127.0.0.1`], { encoding: 'utf8' }).stdout;
      const get = (k: string) => t.split('\n').find((l) => l.startsWith(`${k} `))?.slice(k.length + 1) ?? '';
      return { forwarding: get('allowtcpforwarding'), permitopen: get('permitopen'), password: get('passwordauthentication') };
    };
    return { r, drop: fs.existsSync(drop) ? fs.readFileSync(drop, 'utf8') : null, eff, sshdTest: spawnSync('/usr/sbin/sshd', ['-t', '-f', main], { encoding: 'utf8' }) };
  }

  it.skipIf(!haveSshd)('with forwarding off, turns it on for the tunnel\'s account only, local only, to the door\'s two ports, and says so', () => {
    const x = run(['PasswordAuthentication no', 'AllowTcpForwarding no']);
    expect(x.r.status, x.r.stderr).toBe(0);
    expect(x.r.stdout).toMatch(/Changed SSH: wrote .*zz-codeworks-door\.conf\. For tess only: AllowTcpForwarding local and PermitOpen 127\.0\.0\.1:743 127\.0\.0\.1:744/);
    expect(x.r.stdout).toMatch(/Every other account keeps AllowTcpForwarding no/);
    expect(x.r.stdout).toContain('systemctl reload ssh');
    expect(x.drop).toMatch(/^Match User tess$/m);
    expect(x.sshdTest.status, x.sshdTest.stderr).toBe(0);
    expect(x.eff('tess')).toEqual({ forwarding: 'local', permitopen: '127.0.0.1:743 127.0.0.1:744', password: 'no' });
    // everyone else: exactly as before, and the main config's lines after the Include still count for them
    expect(x.eff('someone')).toEqual({ forwarding: 'no', permitopen: 'any', password: 'no' });
    expect(x.eff('root').forwarding).toBe('no');
  });

  it.skipIf(!haveSshd)('with forwarding already allowed, changes nothing', () => {
    const x = run(['AllowTcpForwarding yes']);
    expect(x.r.status, x.r.stderr).toBe(0);
    expect(x.r.stdout).toMatch(/already lets tess open the tunnel \(AllowTcpForwarding yes\): SSH was not changed/);
    expect(x.drop).toBeNull();
    expect(x.r.stdout).not.toContain('systemctl');
  });

  it.skipIf(!haveSshd)('leaves an admin\'s own Match block for that account alone: stops and says what to set', () => {
    const x = run(['AllowTcpForwarding no', 'Match User tess', '    X11Forwarding no']);
    expect(x.r.status).toBe(1);
    expect(x.r.stderr).toMatch(/already have a Match block for tess.*AllowTcpForwarding local.*PermitOpen 127\.0\.0\.1:743 127\.0\.0\.1:744/);
    expect(x.drop).toBeNull();
    const y = run(['AllowTcpForwarding no'], { dropIns: { '50-admin.conf': 'Match Group staff User alice,tess\n    X11Forwarding no\n' } });
    expect(y.r.status).toBe(1);
    expect(y.drop).toBeNull();
  });

  it.skipIf(!haveSshd)('takes its change out again when SSH\'s own test refuses it, and changes nothing', () => {
    const x = run(['AllowTcpForwarding no'], { failTest: true });
    expect(x.r.status).toBe(1);
    expect(x.r.stderr).toMatch(/SSH's own test refused the change.*taken out again; SSH was not changed/);
    expect(x.drop).toBeNull();
    expect(x.r.stdout).not.toContain('systemctl reload');
  });
});

describe('never on a server that runs the home edition (deploy/install/standalone/home-check.sh)', () => {
  const checkFile = path.join(SA, 'home-check.sh');
  const stepTexts = ['005-check.sh', '045-door.sh', '145-share.sh', '155-codeworks.sh'].map((n) => [n, fs.readFileSync(path.join(DEFAULT_INSTALL_DIR, 'steps', n), 'utf8')] as const);

  it('each step that changes the server refuses first thing, right after it begins; the installer asks before it writes anything', () => {
    for (const [name, text] of stepTexts) {
      const lines = text.split('\n');
      const begin = lines.findIndex((l) => /^begin /.test(l));
      const call = lines.findIndex((l) => l === 'cw_refuse_home');
      expect(begin, name).toBeGreaterThan(-1);
      expect(call, name).toBeGreaterThan(begin);
      expect(lines.slice(begin + 1, call).every((l) => l.startsWith('#')), name).toBe(true);
    }
    const s = buildStandaloneInstaller();
    expect(s.match(/^cw_refuse_home$/gm)?.length).toBe(4);
    const asked = s.indexOf('CW_HOME_REASON="$(cw_home_reason)"');
    expect(asked).toBeGreaterThan(s.indexOf('cw_die "run me as root'));
    for (const later of ['CW_STATE_DIR=/var/lib/codeworks-install', 'install -d -m 0755 "$CW_STATE_DIR"', 'exec > >(tee -a "$CW_LOG")']) expect(s.indexOf(later), later).toBeGreaterThan(asked);
  });

  /** cw_home_reason against a made-up server folder (CW_ROOT), with no systemctl to ask. */
  function reason(files: Record<string, string | { mode: number; text?: string; dir?: boolean }>): { out: string; status: number | null } {
    const root = fs.mkdtempSync(path.join(tmp, 'home-'));
    for (const [rel, v] of Object.entries(files)) {
      const f = path.join(root, rel);
      fs.mkdirSync(path.dirname(f), { recursive: true });
      if (typeof v === 'string') fs.writeFileSync(f, v);
      else if (v.dir) { fs.mkdirSync(f, { recursive: true }); fs.chmodSync(f, v.mode); }
      else { fs.writeFileSync(f, v.text ?? ''); fs.chmodSync(f, v.mode); }
    }
    const r = spawnSync('bash', ['-c', 'set -Eeuo pipefail\nCW_ROOT="$1"\n. "$2"\ncw_home_reason', '_', root, checkFile], { encoding: 'utf8' });
    return { out: r.stdout.trim(), status: r.status };
  }
  const homeUnit = '[Service]\nUser=someone\nExecStart=/usr/bin/node server/dist/index.js\nEnvironment=NODE_ENV=production\n';
  const cleanUnit = fs.readFileSync(path.join(DEFAULT_INSTALL_DIR, '..', 'dos', 'codeworks.service'), 'utf8');

  it('says nothing for a fresh server or a standalone one (clean unit), and names every sign of the home edition', () => {
    expect(reason({})).toEqual({ out: '', status: 0 });
    expect(reason({ 'etc/systemd/system/codeworks.service': cleanUnit, 'etc/apache2/sites-enabled/codeworks-door.conf': 'RequestHeader set X-CW-Door "x"\n' })).toEqual({ out: '', status: 0 });
    for (const [what, files] of [
      ['a home unit', { 'etc/systemd/system/codeworks.service': homeUnit }],
      ['a home unit in /lib', { 'lib/systemd/system/codeworks.service': homeUnit }],
      ['a home unit with a drop-in', { 'etc/systemd/system/codeworks.service': homeUnit, 'etc/systemd/system/codeworks.service.d/x.conf': '[Service]\nUser=x\n' }],
      ['only a drop-in', { 'etc/systemd/system/codeworks.service.d/x.conf': '[Service]\nUser=x\n' }],
      ['the home certificate', { 'etc/codeworks/tls/codeworks.pem': 'cert' }],
      ['a home Apache site', { 'etc/apache2/sites-enabled/codeworks.conf': 'RequestHeader set X-CW-Device "secret"\n' }],
    ] as Array<[string, Record<string, string>]>) {
      expect(reason(files).out, what).toMatch(/home edition/);
    }
  });

  const asRoot = process.getuid?.() === 0;
  it.skipIf(asRoot)('fails closed: a sign it can\'t read stops the install', () => {
    expect(reason({ 'etc/systemd/system/codeworks.service': { mode: 0o000, text: cleanUnit } }).out).toMatch(/can't read .*codeworks\.service/);
    expect(reason({ 'etc/apache2/sites-enabled/other.conf': { mode: 0o000, text: 'x' } }).out).toMatch(/can't read .*other\.conf/);
    expect(reason({ 'etc/systemd/system/codeworks.service': { dir: true, mode: 0o755 } }).out).toMatch(/can't read/);
  });

  it('in a step, a reason stops the install (cw_refuse_home calls fail)', () => {
    const r = spawnSync('bash', ['-c', 'set -Eeuo pipefail\nfail() { echo "FAIL: $*" >&2; exit 1; }\n. "$1"\ncw_home_reason() { echo "home here"; }\ncw_refuse_home\necho went-on', '_', checkFile], { encoding: 'utf8' });
    expect(r.status).toBe(1);
    expect(r.stderr).toContain('FAIL: home here');
  });

  const real = spawnSync('systemctl', ['cat', 'codeworks.service'], { encoding: 'utf8' });
  const homeHere = real.status === 0 && !/^Environment=CODEWORKS_EDITION=clean$/m.test(real.stdout);
  it.skipIf(!homeHere)('refuses on this server, which runs the home edition (its real files and unit, only read)', () => {
    const r = spawnSync('bash', ['-c', 'set -Eeuo pipefail\n. "$1"\ncw_home_reason', '_', checkFile], { encoding: 'utf8' });
    expect(r.stdout).toMatch(/home edition/);
  });
});

describe('the door step\'s firewall (045-door.sh): SSH\'s own ports, and nothing else cut off quietly', () => {
  const step = fs.readFileSync(path.join(DEFAULT_INSTALL_DIR, 'steps', '045-door.sh'), 'utf8');
  const fnText = (name: string) => step.slice(step.indexOf(`${name}() {`), step.indexOf('\n}\n', step.indexOf(`${name}() {`)) + 3);
  const haveSshd = fs.existsSync('/usr/sbin/sshd');

  it.skipIf(!haveSshd)('takes every port SSH listens on, from sshd itself and from ssh.socket', () => {
    const dir = fs.mkdtempSync(path.join(tmp, 'ports-'));
    const key = path.join(dir, 'hostkey');
    expect(spawnSync('ssh-keygen', ['-q', '-t', 'ed25519', '-N', '', '-f', key]).status).toBe(0);
    const main = path.join(dir, 'sshd_config');
    fs.writeFileSync(main, `HostKey ${key}\nUsePAM no\nPort 2222\nPort 22\nListenAddress 0.0.0.0:2022\n`);
    const socket = '[Socket]\nListenStream=0.0.0.0:2200\nListenStream=[::]:22\nListenStream=2201\nListenStream=/run/ssh.sock\n';
    const r = spawnSync('bash', ['-c', [
      'set -Eeuo pipefail',
      `cw_fake_sshd() { /usr/sbin/sshd -f ${sq(main)} "$@"; }`,
      'CW_SSHD_BIN=cw_fake_sshd',
      `systemctl() { if [ "$1 $2" = "cat ssh.socket" ]; then printf '%s' ${sq(socket)}; fi; }`,
      fnText('cw_ssh_ports'),
      'cw_ssh_ports | tr "\\n" " "',
    ].join('\n')], { encoding: 'utf8' });
    expect(r.status, r.stderr).toBe(0);
    expect(r.stdout.trim().split(' ').map(Number)).toEqual([22, 2022, 2200, 2201, 2222]);
  });

  it('lists what listens on a public address, leaving out loopback, the tailnet, SSH\'s ports and a DHCP client', () => {
    const ss = [
      'tcp LISTEN 0 128 0.0.0.0:22 0.0.0.0:* users:(("sshd",pid=1,fd=3))',
      'tcp LISTEN 0 128 [::]:2222 [::]:* users:(("sshd",pid=1,fd=4))',
      'tcp LISTEN 0 511 127.0.0.1:80 0.0.0.0:* users:(("apache2",pid=2,fd=4))',
      'tcp LISTEN 0 4096 127.0.0.53%lo:53 0.0.0.0:* users:(("systemd-resolve",pid=3,fd=15))',
      'tcp LISTEN 0 511 100.64.0.6:743 0.0.0.0:* users:(("apache2",pid=2,fd=5))',
      'tcp LISTEN 0 511 [::1]:5432 [::]:* users:(("postgres",pid=4,fd=6))',
      'udp UNCONN 0 0 0.0.0.0%eth0:68 0.0.0.0:* users:(("systemd-network",pid=5,fd=20))',
      'tcp LISTEN 0 70 0.0.0.0:3306 0.0.0.0:* users:(("mariadbd",pid=6,fd=20))',
      'udp UNCONN 0 0 0.0.0.0:51820 0.0.0.0:*',
    ].join('\n');
    const r = spawnSync('bash', ['-c', ['set -Eeuo pipefail', `ss() { printf '%s\\n' ${sq(ss)}; }`, fnText('cw_public_listeners'), 'cw_public_listeners "22 2222"'].join('\n')], { encoding: 'utf8' });
    expect(r.status, r.stderr).toBe(0);
    expect(r.stdout.trim().split('\n').map((l) => l.trim())).toEqual(['0.0.0.0:3306/tcp users:(("mariadbd",pid=6,fd=20))', '0.0.0.0:51820/udp']);
  });

  it('never closes what it can\'t see: no SSH port found stops it; a firewall that was off is turned on only with nothing else listening', () => {
    expect(step).toContain('[ -n "$CW_SSH_PORTS" ] || fail "The installer couldn\'t tell which port SSH listens on');
    expect(step).toMatch(/if \[ "\$CW_UFW_WAS" = active \]; then[\s\S]*else\n {2}CW_PUBLIC="\$\(cw_public_listeners "\$CW_SSH_PORTS"\)"\n {2}if \[ -n "\$CW_PUBLIC" \]; then\n {4}fail/);
    expect(step.indexOf('ufw default deny incoming')).toBeGreaterThan(step.indexOf('CW_PUBLIC="$(cw_public_listeners'));
    // SSH's ports are opened only when the installer turns the firewall on itself: never over an admin's own rules
    const off = step.slice(step.indexOf('CW_PUBLIC="$(cw_public_listeners'), step.indexOf('\nfi\n', step.indexOf('CW_PUBLIC="$(cw_public_listeners')));
    expect(off).toContain('for CW_PORT in $CW_SSH_PORTS; do ufw allow "$CW_PORT/tcp"');
    expect(step.match(/ufw allow "\$CW_PORT\/tcp"/g)?.length).toBe(1);
    expect(step).not.toMatch(/ufw allow 22\/tcp/);
    expect(buildStandaloneInstaller()).toMatch(/^export LC_ALL=C$/m);
  });

  /**
   * The firewall part of 045-door.sh, run for real against stand-in programs (sshd, systemctl, ss, ufw) put first on PATH in
   * a temp folder: what it asks, and every ufw command it gives, written to a log. Never this server's firewall.
   */
  function firewall(opts: { ufw: 'active' | 'inactive'; sshd?: string | null; socket?: string | null; ss?: string; translated?: boolean }) {
    const dir = fs.mkdtempSync(path.join(tmp, 'fw-'));
    const bin = path.join(dir, 'bin');
    fs.mkdirSync(bin);
    const log = path.join(dir, 'ufw.log');
    const prog = (name: string, body: string) => { fs.writeFileSync(path.join(bin, name), `#!/bin/bash\n${body}\n`, { mode: 0o755 }); };
    prog('sshd', opts.sshd === null ? 'exit 255' : `printf '%s' ${sq(opts.sshd ?? 'port 22\nlistenaddress 0.0.0.0:22\n')}`);
    prog('systemctl', opts.socket === null || opts.socket === undefined ? 'exit 1' : `[ "$1 $2" = "cat ssh.socket" ] && printf '%s' ${sq(opts.socket)}`);
    prog('ss', `printf '%s\\n' ${sq(opts.ss ?? 'tcp LISTEN 0 128 0.0.0.0:22 0.0.0.0:* users:(("sshd",pid=1,fd=3))')}`);
    // ufw: says its status (translated unless LC_ALL=C, when asked to be), and logs every other command
    const status = opts.ufw === 'active' ? 'active' : 'inactive';
    prog('ufw', `if [ "$1" = status ]; then if [ "${opts.translated ? '1' : ''}" = 1 ] && [ "\${LC_ALL:-}" != C ]; then echo "Estado: ${status === 'active' ? 'activo' : 'inactivo'}"; else echo "Status: ${status}"; fi; else echo "$*" >> ${sq(log)}; fi`);
    const part = step.slice(step.indexOf('CW_SSHD_BIN=/usr/sbin/sshd'), step.indexOf('case "$CW_DOOR" in'));
    const r = spawnSync('bash', ['-c', [
      'set -Eeuo pipefail',
      'export LC_ALL=C',
      'fail() { echo "FAIL: $*" >&2; exit 1; }',
      'CW_DOOR=ssh',
      part.replace('CW_SSHD_BIN=/usr/sbin/sshd', 'CW_SSHD_BIN=sshd'),
      '[ "$CW_UFW_WAS" = active ] || ufw --force enable',
    ].join('\n')], { encoding: 'utf8', env: { PATH: `${bin}:/usr/bin:/bin`, LC_ALL: 'C' } });
    return { r, ufw: fs.existsSync(log) ? fs.readFileSync(log, 'utf8').trim().split('\n') : [] };
  }

  it('with the firewall off and nothing else public: deny by default, every SSH port, then on', () => {
    const x = firewall({ ufw: 'inactive', sshd: 'port 22\nport 2222\n', socket: '[Socket]\nListenStream=0.0.0.0:2200\n' });
    expect(x.r.status, x.r.stderr).toBe(0);
    expect(x.ufw).toEqual([
      'default deny incoming', 'default allow outgoing',
      'allow 22/tcp comment SSH (sign in to the server; keys only is best)',
      'allow 2200/tcp comment SSH (sign in to the server; keys only is best)',
      'allow 2222/tcp comment SSH (sign in to the server; keys only is best)',
      '--force enable',
    ]);
  });

  it('with the firewall already on: changes nothing of the admin\'s (no SSH rule over theirs, no defaults, no enable)', () => {
    const x = firewall({ ufw: 'active' });
    expect(x.r.status, x.r.stderr).toBe(0);
    expect(x.ufw).toEqual([]);
    expect(x.r.stdout).toMatch(/already on: its rules and defaults stay as they are/);
  });

  it('with the firewall off and something else public: stops and changes nothing', () => {
    const x = firewall({ ufw: 'inactive', ss: 'tcp LISTEN 0 128 0.0.0.0:22 0.0.0.0:*\ntcp LISTEN 0 70 0.0.0.0:3306 0.0.0.0:* users:(("mariadbd",pid=6,fd=20))' });
    expect(x.r.status).toBe(1);
    expect(x.r.stderr).toMatch(/0\.0\.0\.0:3306\/tcp/);
    expect(x.ufw).toEqual([]);
  });

  it('when sshd and ssh.socket both fail to answer, it reaches its own check (no port: stops, firewall untouched)', () => {
    const x = firewall({ ufw: 'inactive', sshd: null, socket: null });
    expect(x.r.status).toBe(1);
    expect(x.r.stderr).toMatch(/couldn't tell which port SSH listens on/);
    expect(x.ufw).toEqual([]);
  });

  it('reads ufw\'s status in English whatever the server\'s language (LC_ALL=C)', () => {
    const x = firewall({ ufw: 'active', translated: true });
    expect(x.r.status, x.r.stderr).toBe(0);
    expect(x.ufw).toEqual([]);
  });
});
