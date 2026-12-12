import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { makeConnections } from '../src/services/remote/connections.js';
import { namesOffLimits, offLimitsMessage } from '../src/services/remote/offLimits.js';
import { profile } from '../src/profile/index.js';
import { BoxOffLimits, checkSshArgv, ctlBaseName, ForwardingRefused, HostUnreachable, MAX_CTL_PATH, NO_FORWARDING, RemoteCommandError, SshBox, type SshTarget } from '../src/services/remote/ssh.js';
import { IN_CLEAN_SOURCE } from './edition.js';

/**
 * Nothing here reaches a real machine: every ssh call goes to a stand-in program written into a temp folder. It records
 * its argv (one file per call, NUL between arguments) and its stdin, and behaves by marker files in that folder:
 *   up            the held connection is running (-O check succeeds)
 *   master-fail   a new master fails at once, printing ssh-like errors (exit 255)
 *   master-slow   a new master never comes up
 *   run-mode      "255" (ssh failure), "fail" (the command exits 1 with stderr), "slow" (never finishes),
 *                 "big" (prints 5000 bytes, then never finishes), "signal" (ssh is ended by SIGTERM)
 */
const STAND_IN = `#!/bin/bash
F=__DIR__
n=$(date +%s%N)-$$
printf '%s\\0' "$@" > "$F/calls/$n"
mode=run; prev=; ctl=
for a in "$@"; do
  [ "$a" = "-M" ] && mode=master
  [ "$prev" = "-O" ] && mode="O-$a"
  [ "$prev" = "-S" ] && ctl="$a"
  prev="$a"
done
case "$mode" in
  O-check)
    if [ -f "$F/up" ]; then echo "Master running (pid=$(cat "$F/master-pid" 2>/dev/null))" >&2; exit 0; fi
    echo "Control socket connect($ctl): Connection refused" >&2; exit 255;;
  O-exit)
    [ -f "$F/master-pid" ] && kill "$(cat "$F/master-pid")" 2>/dev/null
    rm -f "$F/up" "$ctl"; echo "Exit request sent." >&2; exit 0;;
  master)
    echo $$ > "$F/master-pid"
    if [ -f "$F/master-fail" ]; then
      echo "Warning: something harmless" >&2
      echo "ssh: connect to host 192.168.200.102 port 22: Connection refused" >&2
      exit 255
    fi
    [ -f "$F/master-slow" ] && exec sleep 300
    sleep 0.2; touch "$ctl" "$F/up"; exec sleep 300;;
esac
cat > "$F/stdin-$n"
case "$(cat "$F/run-mode" 2>/dev/null)" in
  255) echo "mux_client_request_session: read from master failed: Broken pipe" >&2; exit 255;;
  fail) echo "can't find session: cw-lamp2-site-9" >&2; exit 1;;
  slow) exec sleep 30;;
  big) head -c 5000 /dev/zero; exec sleep 30;;
  signal) kill -TERM $$;;
esac
printf 'remote:%s' "\${@: -1}"
`;

let dir: string;
let sshBin: string;
const BOX: SshTarget = { id: 'lamp2', address: '192.168.200.102', user: 'owner', sshPort: 2222 };
const BASE = ctlBaseName(BOX);
const NF = NO_FORWARDING;

function opts(extra: Record<string, unknown> = {}) {
  return {
    sshBin,
    statePaths: { stateDir: path.join(dir, 'state'), keyFile: path.join(dir, 'id_test'), knownHosts: path.join(dir, 'known_hosts') },
    connectWaitMs: 3000,
    ...extra,
  };
}

/** Every call the stand-in saw, oldest first, as argv arrays (with the id used for its stdin file). */
function calls(): { id: string; argv: string[] }[] {
  return fs.readdirSync(path.join(dir, 'calls')).sort().map((id) => ({ id, argv: fs.readFileSync(path.join(dir, 'calls', id), 'utf8').split('\0').slice(0, -1) }));
}
const masterCalls = () => calls().filter((c) => c.argv.includes('-M'));
const mark = (name: string, text = '') => fs.writeFileSync(path.join(dir, name), text);
const alive = (pid: number) => { try { process.kill(pid, 0); return true; } catch { return false; } };
const masterPid = () => Number(fs.readFileSync(path.join(dir, 'master-pid'), 'utf8').trim());

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cw-ssh-'));
  fs.mkdirSync(path.join(dir, 'calls'));
  sshBin = path.join(dir, 'ssh');
  fs.writeFileSync(sshBin, STAND_IN.replace('__DIR__', `'${dir}'`), { mode: 0o755 });
});

afterEach(() => {
  // Never leave a stand-in master sleeping in the background.
  try { process.kill(masterPid(), 'SIGKILL'); } catch { /* none, or already gone */ }
  fs.rmSync(dir, { recursive: true, force: true });
});

describe('SshBox paths', () => {
  it('keeps the control socket at STATE_DIR/ssh/<id>-<6 hex>.ctl', () => {
    const b = new SshBox(BOX, opts());
    expect(BASE).toMatch(/^lamp2-[0-9a-f]{6}$/);
    expect(b.ctlPath).toBe(path.join(dir, 'state', 'ssh', `${BASE}.ctl`));
  });

  it('names the control socket after the target, so a changed user, address or port never reuses the old master', () => {
    const names = [BOX, { ...BOX, user: 'other' }, { ...BOX, address: '192.168.200.104' }, { ...BOX, sshPort: 22 }]
      .map((t) => new SshBox(t, opts()).ctlPath);
    expect(new Set(names).size).toBe(names.length);
    // The same target always gets the same name (a restart of CodeWorks finds its master again).
    expect(new SshBox({ ...BOX }, opts()).ctlPath).toBe(names[0]);
  });

  it('fits the socket length ssh allows, for the longest box id under the real state folder', () => {
    const realState = path.join(os.homedir(), '.local', 'state', 'codeworks');
    const b = new SshBox({ ...BOX, id: 'abcdefghijklmnop' }, { statePaths: { stateDir: realState } });
    // ssh binds "<ctl>.<16 letters>" first, and Linux allows 107 bytes in a socket path.
    expect(Buffer.byteLength(b.ctlPath)).toBeLessThanOrEqual(MAX_CTL_PATH);
    expect(Buffer.byteLength(b.ctlPath) + 17).toBeLessThanOrEqual(107);
  });

  it('refuses a state folder too deep for a socket path', () => {
    expect(() => new SshBox(BOX, { statePaths: { stateDir: '/tmp/' + 'x'.repeat(90) } })).toThrow(/too long/);
  });

  it('refuses a user or address that could be read as an ssh option or another destination', () => {
    for (const bad of [{ user: 'root' }, { user: '-oProxyCommand=x' }, { user: 'a@b' }, { address: '-oProxyCommand=x' }, { address: 'a b' }, { address: 'u@host' }]) {
      expect(() => new SshBox({ ...BOX, ...bad }, opts()), JSON.stringify(bad)).toThrow(/Bad box/);
    }
  });
});

describe('SshBox.masterArgs', () => {
  it('is exactly the held connection of the build contracts, one-way: every forward off and none asked for', () => {
    const b = new SshBox(BOX, opts());
    expect(b.masterArgs()).toEqual([
      '-M', '-N',
      '-F', '/dev/null',
      '-o', 'ClearAllForwardings=yes',
      '-o', 'ForwardAgent=no',
      '-o', 'ForwardX11=no',
      '-o', 'PermitLocalCommand=no',
      '-o', 'Tunnel=no',
      '-o', 'GSSAPIDelegateCredentials=no',
      '-S', path.join(dir, 'state', 'ssh', `${BASE}.ctl`),
      '-o', 'BatchMode=yes',
      '-o', 'ServerAliveInterval=15',
      '-o', 'ServerAliveCountMax=3',
      '-o', 'ConnectTimeout=10',
      '-o', 'StrictHostKeyChecking=accept-new',
      '-o', `UserKnownHostsFile=${path.join(dir, 'known_hosts')}`,
      '-o', 'IdentitiesOnly=yes',
      '-o', 'HostKeyAlias=[192.168.200.102]:2222',
      '-o', 'CheckHostIP=no',
      '-i', path.join(dir, 'id_test'),
      '-p', '2222',
      '--', 'owner@192.168.200.102',
    ]);
    expect(() => checkSshArgv(b.masterArgs())).not.toThrow();
  });
});

describe('checkSshArgv: no path back from a box, ever', () => {
  const tail = ['-S', '/x/lamp2.ctl', '--', 'owner@192.168.200.102', 'true'];
  const ok = [...NO_FORWARDING, ...tail];
  /** NO_FORWARDING with extra options put in before the destination. */
  const withExtra = (...extra: string[]) => [...NO_FORWARDING, ...extra, ...tail];
  const refused = (argv: string[]) => { expect(() => checkSshArgv(argv), JSON.stringify(argv)).toThrow(ForwardingRefused); };

  it('takes the command lines CodeWorks builds', () => {
    expect(() => checkSshArgv(ok)).not.toThrow();
    expect(() => checkSshArgv(withExtra('-M', '-N', '-o', 'BatchMode=yes', '-p', '22', '-i', '/k'))).not.toThrow();
    expect(() => checkSshArgv(withExtra('-o', 'ControlMaster=no', '-o', 'ProxyCommand=false'))).not.toThrow();
    expect(() => checkSshArgv([...NO_FORWARDING, '-S', '/x.ctl', '-O', 'check', '--', 'owner@192.168.200.102'])).not.toThrow();
    expect(() => checkSshArgv([...NO_FORWARDING, '-S', '/x.ctl', '-O', 'exit', '--', 'owner@192.168.200.102'])).not.toThrow();
  });

  it('refuses every forwarding flag, alone, attached to its value, or bundled with other flags', () => {
    for (const f of ['-R', '-L', '-D', '-W', '-w', '-J']) {
      refused(withExtra(f, '127.0.0.1:7600:/run/x.sock'));
      refused(withExtra(`${f}7600:localhost:22`));
    }
    for (const f of ['-A', '-X', '-Y', '-K']) refused(withExtra(f));
    refused(withExtra('-qK'));
    refused(withExtra('-NR', '7600:localhost:22'));
    refused(withExtra('-MNA'));
    refused(withExtra('-qX'));
    // Ahead of the no-forwarding options too, not only after them.
    refused(['-R', '7600:localhost:22', ...ok]);
  });

  it('refuses every forwarding -o option, however it is written', () => {
    for (const o of [
      'RemoteForward=7600 /run/x.sock', 'RemoteForward 7600 /run/x.sock', 'remoteforward=7600:localhost:22',
      'LocalForward=8080 localhost:80', 'DynamicForward=1080', 'LocalCommand=touch /tmp/x', 'TunnelDevice=any:any',
      'ProxyJump=elsewhere', 'Include=/etc/ssh/ssh_config', 'GatewayPorts=yes', 'ForwardX11Trusted=yes',
      'ForwardAgent=yes', 'ForwardAgent=/run/agent.sock', 'FORWARDAGENT = yes', 'ForwardX11=yes', 'Tunnel=yes',
      'Tunnel=point-to-point', 'PermitLocalCommand=yes', 'ClearAllForwardings=no', 'ProxyCommand=nc %h %p',
      'ControlMaster=auto', 'ForwardAgent="yes"', 'GSSAPIDelegateCredentials=yes', 'gssapidelegatecredentials yes',
    ]) {
      refused(withExtra('-o', o));
      refused(withExtra(`-o${o}`));
    }
  });

  it('refuses a missing no-forwarding option, a config file other than /dev/null, and -O forward', () => {
    for (let i = 0; i < NO_FORWARDING.length; i += 2) {
      refused([...NO_FORWARDING.slice(0, i), ...NO_FORWARDING.slice(i + 2), ...tail]);
    }
    refused(withExtra('-F', '/home/owner/.ssh/config'));
    refused(['-F', '/home/owner/.ssh/config', ...ok]);
    refused([...NO_FORWARDING, '-S', '/x.ctl', '-O', 'forward', '-o', 'BatchMode=yes', '--', 'owner@192.168.200.102']);
    refused([...NO_FORWARDING, '-S', '/x.ctl', '-O', 'proxy', '--', 'owner@192.168.200.102']);
    // A second, different value for an option ssh would take the first of is refused rather than reasoned about.
    refused(['-o', 'ForwardAgent=yes', ...ok]);
    refused(withExtra('-o', 'ProxyCommand=false', '-o', 'ProxyCommand=sh'));
    // Something it can't read is refused, not let through.
    refused(withExtra('-Z'));
    refused(withExtra('-o', '=yes'));
    refused([...NO_FORWARDING, '-p']);
  });

  it('refuses a destination with no "--" before it: ssh would go on reading options after it', () => {
    // `ssh -G` (OpenSSH 10.2) on these prints "forwardagent yes" and "remoteforward 1 [x]:1": the options after the
    // destination are read, -A even over the -o ForwardAgent=no given before it. With "--" first, neither is read.
    refused([...NO_FORWARDING, 'u@h', '-A']);
    refused([...NO_FORWARDING, 'u@h', '-R', '1:x:1']);
    refused([...NO_FORWARDING, '-S', '/x.ctl', 'owner@192.168.200.102', 'true']);
    refused([...NO_FORWARDING, '-S', '/x.ctl', 'owner@192.168.200.102']);
    refused([...NO_FORWARDING, '-', 'owner@192.168.200.102']);
    // "--" with nothing after it, and no destination at all.
    refused([...NO_FORWARDING, '--']);
    refused([...NO_FORWARDING]);
    expect(() => checkSshArgv([...NO_FORWARDING, '--', 'u@h', '-A'])).not.toThrow();
  });

  it('reads only the options: words after "--" (the remote command) can say anything', () => {
    expect(() => checkSshArgv([...NO_FORWARDING, '-S', '/x.ctl', '--', 'owner@192.168.200.102', "tmux -R -L x -o 'RemoteForward 1 2'"])).not.toThrow();
  });

  it('is what SshBox runs every command line through: a refused one never starts ssh', async () => {
    const b = new SshBox(BOX, opts());
    // A future change that slips a forward in before "--", where ssh would read it as an option.
    const args = b.masterArgs();
    (b as unknown as { masterArgs: () => string[] }).masterArgs = () => [...args.slice(0, -2), '-R', '7600:localhost:22', ...args.slice(-2)];
    await expect(b.ensureConnected()).rejects.toBeInstanceOf(ForwardingRefused);
    expect(masterCalls()).toHaveLength(0);
    (b as unknown as { clientArgs: (r: string) => string[] }).clientArgs = (r) => ['-A', ...NO_FORWARDING, '--', 'owner@192.168.200.102', r];
    fs.mkdirSync(path.dirname(b.ctlPath), { recursive: true });
    fs.writeFileSync(b.ctlPath, '');
    await expect(b.run(['true'])).rejects.toBeInstanceOf(ForwardingRefused);
    expect(() => b.spawn(['true'])).toThrow(ForwardingRefused);
    expect(calls().filter((c) => !c.argv.includes('-O'))).toHaveLength(0);
  });

  it('every ssh command line SshBox ran in a full connect, run, spawn and disconnect passes it', async () => {
    const b = new SshBox(BOX, opts());
    await b.ensureConnected();
    await b.run(['true']);
    const child = b.spawn(['true']);
    child.stdin?.end();
    await new Promise((r) => child.on('close', r));
    await b.disconnect();
    const all = calls();
    expect(all.length).toBeGreaterThanOrEqual(4);
    for (const c of all) {
      expect(() => checkSshArgv(c.argv)).not.toThrow();
      expect(c.argv.slice(0, NO_FORWARDING.length + (c.argv[0] === '-M' ? 2 : 0)).slice(c.argv[0] === '-M' ? 2 : 0)).toEqual([...NO_FORWARDING]);
    }
  });
});

describe('SshBox.ensureConnected', () => {
  it('starts a master when none is running, detached in its own process group with no pipes back', async () => {
    const b = new SshBox(BOX, opts());
    await b.ensureConnected();
    const m = masterCalls();
    expect(m).toHaveLength(1);
    expect(m[0].argv).toEqual(b.masterArgs());
    const pid = masterPid();
    expect(alive(pid)).toBe(true);
    // Its own process group: a CodeWorks restart (KillMode=process) leaves it running.
    expect(Number(execFileSync('ps', ['-o', 'pgid=', '-p', String(pid)], { encoding: 'utf8' }).trim())).toBe(pid);
    // stdin and stdout are /dev/null and stderr the box's log file, never a pipe that would break when CodeWorks exits.
    expect(fs.readlinkSync(`/proc/${pid}/fd/0`)).toBe('/dev/null');
    expect(fs.readlinkSync(`/proc/${pid}/fd/1`)).toBe('/dev/null');
    expect(fs.readlinkSync(`/proc/${pid}/fd/2`)).toBe(path.join(dir, 'state', 'ssh', `${BASE}.log`));
    expect(fs.statSync(path.join(dir, 'state', 'ssh')).mode & 0o777).toBe(0o700);
    expect(b.status()).toMatchObject({ connected: true, lastError: null });
    expect(b.status().since).toBeTypeOf('number');
  });

  it('only checks when the master is already up (as after a CodeWorks restart)', async () => {
    const b = new SshBox(BOX, opts());
    fs.mkdirSync(path.dirname(b.ctlPath), { recursive: true });
    fs.writeFileSync(b.ctlPath, '');
    mark('up');
    await b.ensureConnected();
    expect(masterCalls()).toHaveLength(0);
    const all = calls();
    expect(all).toHaveLength(1);
    expect(all[0].argv).toEqual([...NF, '-S', b.ctlPath, '-O', 'check', '--', 'owner@192.168.200.102']);
    expect(b.status().connected).toBe(true);
  });

  it('removes a dead master\'s leftover socket and starts a new one', async () => {
    const b = new SshBox(BOX, opts());
    fs.mkdirSync(path.dirname(b.ctlPath), { recursive: true });
    fs.writeFileSync(b.ctlPath, 'stale');
    await b.ensureConnected();
    expect(masterCalls()).toHaveLength(1);
    expect(fs.readFileSync(b.ctlPath, 'utf8')).toBe('');
  });

  it('asks a leftover socket\'s master to exit (-O exit) after a failed -O check, before starting a new one', async () => {
    const b = new SshBox(BOX, opts());
    fs.mkdirSync(path.dirname(b.ctlPath), { recursive: true });
    fs.writeFileSync(b.ctlPath, 'stale');
    await b.ensureConnected();
    const kinds = calls().map((c) => (c.argv.includes('-M') ? 'master' : c.argv.includes('-O') ? `O-${c.argv[c.argv.indexOf('-O') + 1]}` : 'run'));
    expect(kinds.slice(0, 3)).toEqual(['O-check', 'O-exit', 'master']);
    expect(calls()[1].argv).toEqual([...NF, '-S', b.ctlPath, '-O', 'exit', '--', 'owner@192.168.200.102']);
  });

  it('makes the ssh state folder 0700 even when it was already there with a looser mode', async () => {
    const b = new SshBox(BOX, opts());
    const sshDir = path.dirname(b.ctlPath);
    fs.mkdirSync(sshDir, { recursive: true, mode: 0o755 });
    fs.chmodSync(sshDir, 0o755);
    await b.ensureConnected();
    expect(fs.statSync(sshDir).mode & 0o777).toBe(0o700);
  });

  it('two callers at once share one master', async () => {
    const b = new SshBox(BOX, opts());
    await Promise.all([b.ensureConnected(), b.ensureConnected(), b.ensureConnected()]);
    expect(masterCalls()).toHaveLength(1);
  });

  it('throws HostUnreachable with ssh\'s last error line when the master fails', async () => {
    mark('master-fail');
    const b = new SshBox(BOX, opts());
    const err = await b.ensureConnected().catch((e: unknown) => e);
    expect(err).toBeInstanceOf(HostUnreachable);
    expect((err as HostUnreachable).detail).toBe('ssh: connect to host 192.168.200.102 port 22: Connection refused');
    expect(b.status()).toMatchObject({ connected: false, lastError: 'ssh: connect to host 192.168.200.102 port 22: Connection refused' });
  });

  it('times out with HostUnreachable and stops the half-started master', async () => {
    mark('master-slow');
    const b = new SshBox(BOX, opts({ connectWaitMs: 600 }));
    const t0 = Date.now();
    const err = await b.ensureConnected().catch((e: unknown) => e);
    expect(err).toBeInstanceOf(HostUnreachable);
    expect((err as HostUnreachable).detail).toBe('timed out connecting');
    expect(Date.now() - t0).toBeLessThan(3000);
    const pid = masterPid();
    for (let i = 0; i < 20 && alive(pid); i++) await new Promise((r) => setTimeout(r, 50));
    expect(alive(pid)).toBe(false);
  });

  it.skipIf(IN_CLEAN_SOURCE)('refuses the off-limits server before running ssh at all, by its address and by a name that resolves to it', async () => {
    // The address comes from the home profile's off-limits list, so it is never typed here.
    const address = profile().offLimitsHosts.addresses.find((a) => namesOffLimits(a));
    expect(address).toBeTruthy();

    const direct = new SshBox({ ...BOX, address: address! }, opts());
    await expect(direct.ensureConnected()).rejects.toBeInstanceOf(BoxOffLimits);
    await expect(direct.ensureConnected()).rejects.toThrow(offLimitsMessage());
    await expect(direct.run(['true'])).rejects.toBeInstanceOf(BoxOffLimits);
    expect(() => direct.spawn(['true'])).toThrow(BoxOffLimits);

    const alias = new SshBox({ ...BOX, address: 'innocent-alias' }, opts({ lookup: async () => ['192.168.200.106', address!] }));
    await expect(alias.ensureConnected()).rejects.toBeInstanceOf(BoxOffLimits);
    expect(alias.status().lastError).toBe(offLimitsMessage());

    expect(calls()).toHaveLength(0);
  });
});

describe('SshBox: the off-limits check and the connection use the same address', () => {
  /** The off-limits address, from the home profile's off-limits list so it is never typed here. */
  const offLimitsIp = () => {
    const address = profile().offLimitsHosts.addresses.find((a) => namesOffLimits(a));
    expect(address).toBeTruthy();
    return address!;
  };
  const NAMED: SshTarget = { ...BOX, address: 'lamp-two.lan' };

  it.skipIf(IN_CLEAN_SOURCE)('a name is looked up once per connect, and ssh gets the IP that was checked, never the name', async () => {
    // The name's answer changes after the check: the second answer must never be where ssh goes.
    const answers = [['192.168.200.109'], [offLimitsIp()]];
    let lookups = 0;
    const b = new SshBox(NAMED, opts({ lookup: async () => answers[Math.min(lookups++, answers.length - 1)]! }));
    await b.ensureConnected();
    await b.run(['true']);
    const child = b.spawn(['true']);
    child.stdin?.end();
    await new Promise((r) => child.on('close', r));
    expect(lookups).toBe(1);
    const m = masterCalls();
    expect(m).toHaveLength(1);
    expect(m[0].argv.slice(-2)).toEqual(['--', 'owner@192.168.200.109']);
    // known_hosts stays keyed by the name as typed (with the port, as ssh writes it), and ssh files nothing under the IP.
    expect(m[0].argv).toEqual(expect.arrayContaining(['HostKeyAlias=[lamp-two.lan]:2222', 'CheckHostIP=no']));
    for (const c of calls()) {
      expect(() => checkSshArgv(c.argv)).not.toThrow();
      const dest = c.argv[c.argv.indexOf('--') + 1];
      expect(dest, c.argv.join(' ')).toBe('owner@192.168.200.109');
      // The name appears only as the master's HostKeyAlias, which names the known_hosts entry and is never looked up.
      expect(c.argv.filter((a) => a.includes('lamp-two.lan'))).toEqual(c.argv.includes('-M') ? ['HostKeyAlias=[lamp-two.lan]:2222'] : []);
    }
  });

  it.skipIf(IN_CLEAN_SOURCE)('the next connect looks the name up again and checks it: an answer that turned off limits is refused, and nothing reaches it', async () => {
    const answers = [['192.168.200.109'], ['192.168.200.110', offLimitsIp()]];
    let lookups = 0;
    const b = new SshBox(NAMED, opts({ lookup: async () => answers[Math.min(lookups++, answers.length - 1)]! }));
    await b.ensureConnected();
    const before = calls().length;
    await expect(b.ensureConnected()).rejects.toBeInstanceOf(BoxOffLimits);
    expect(lookups).toBe(2);
    expect(b.status().lastError).toBe(offLimitsMessage());
    // The IP checked earlier is forgotten with the new answer: no command goes anywhere until a connect checks again.
    await expect(b.run(['true'])).rejects.toBeInstanceOf(HostUnreachable);
    expect(() => b.spawn(['true'])).toThrow(HostUnreachable);
    expect(calls().length).toBe(before);
  });

  it('while the next connect looks the name up again, commands keep going to the address checked last; the new answer replaces it once checked', async () => {
    let lookups = 0;
    let release: (ips: string[]) => void = () => undefined;
    const b = new SshBox(NAMED, opts({
      lookup: () => (++lookups === 1 ? Promise.resolve(['192.168.200.109']) : new Promise<string[]>((r) => { release = r; })),
    }));
    await b.ensureConnected();
    // The reconnect check: its lookup hangs, and a command sent meanwhile still runs, to the address checked before.
    const again = b.ensureConnected();
    await new Promise((r) => setTimeout(r, 20));
    expect(lookups).toBe(2);
    expect(b.destination).toBe('owner@192.168.200.109');
    await expect(b.run(['echo', 'during'])).resolves.toBe('remote:echo during');
    const during = calls().filter((c) => c.argv.includes('echo during'));
    expect(during).toHaveLength(1);
    expect(during[0].argv[during[0].argv.indexOf('--') + 1]).toBe('owner@192.168.200.109');
    release(['192.168.200.110']);
    await again;
    expect(b.destination).toBe('owner@192.168.200.110');
  });

  it('a failed lookup on a later connect keeps the address checked last; only an off-limits answer drops it', async () => {
    let lookups = 0;
    const b = new SshBox(NAMED, opts({
      lookup: async () => { if (++lookups === 1) return ['192.168.200.109']; throw new Error('EAI_AGAIN lamp-two.lan'); },
    }));
    await b.ensureConnected();
    // A DNS hiccup while the held connection still answers: the box stays connected on the address checked last.
    await expect(b.ensureConnected()).resolves.toBeUndefined();
    expect(b.status().connected).toBe(true);
    expect(b.destination).toBe('owner@192.168.200.109');
    await expect(b.run(['true'])).resolves.toBe('remote:true');
  });

  it('a name never looked up runs nothing, even with a control socket there; a name with no answer is unreachable', async () => {
    const b = new SshBox(NAMED, opts({ lookup: async () => { throw new Error('ENOTFOUND lamp-two.lan'); } }));
    fs.mkdirSync(path.dirname(b.ctlPath), { recursive: true });
    fs.writeFileSync(b.ctlPath, '');
    expect(b.destination).toBeNull();
    await expect(b.run(['true'])).rejects.toBeInstanceOf(HostUnreachable);
    const err = await b.ensureConnected().catch((e: unknown) => e);
    expect(err).toBeInstanceOf(HostUnreachable);
    expect((err as HostUnreachable).detail).toMatch(/^Could not resolve lamp-two\.lan/);
    const none = new SshBox(NAMED, opts({ lookup: async () => [] }));
    await expect(none.ensureConnected()).rejects.toBeInstanceOf(HostUnreachable);
    expect(calls()).toHaveLength(0);
  });
});

describe('SshBox.run', () => {
  async function connected(): Promise<SshBox> {
    const b = new SshBox(BOX, opts());
    await b.ensureConnected();
    return b;
  }
  const runCalls = () => calls().filter((c) => !c.argv.includes('-M') && !c.argv.includes('-O'));

  it('sends one quoted command string through the master, with free text only on stdin', async () => {
    const b = await connected();
    const out = await b.run(['tmux', '-L', 'codeworks', 'has-session', '-t', "=cw-lamp2-it's $(x)"], { input: 'a prompt with "quotes"\nand $HOME\n' });
    const [c] = runCalls();
    expect(c.argv).toEqual([
      ...NF, '-S', b.ctlPath, '-o', 'ControlMaster=no', '-o', 'BatchMode=yes', '-o', 'ProxyCommand=false',
      '--', 'owner@192.168.200.102', "tmux -L codeworks has-session -t '=cw-lamp2-it'\\''s $(x)'",
    ]);
    expect(fs.readFileSync(path.join(dir, `stdin-${c.id}`), 'utf8')).toBe('a prompt with "quotes"\nand $HOME\n');
    expect(out).toBe("remote:tmux -L codeworks has-session -t '=cw-lamp2-it'\\''s $(x)'");
  });

  it('gives a command with no input an empty stdin at once', async () => {
    const b = await connected();
    await b.run(['true']);
    const [c] = runCalls();
    expect(fs.readFileSync(path.join(dir, `stdin-${c.id}`), 'utf8')).toBe('');
  });

  it('maps ssh exit 255 to HostUnreachable', async () => {
    const b = await connected();
    mark('run-mode', '255');
    const err = await b.run(['true']).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(HostUnreachable);
    expect((err as HostUnreachable).detail).toContain('Broken pipe');
    expect(b.status()).toMatchObject({ connected: false });
  });

  it('maps any other failure to RemoteCommandError with its exit code and stderr', async () => {
    const b = await connected();
    mark('run-mode', 'fail');
    const err = await b.run(['tmux', 'has-session']).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(RemoteCommandError);
    expect((err as RemoteCommandError).exitCode).toBe(1);
    expect((err as RemoteCommandError).stderr).toBe("can't find session: cw-lamp2-site-9\n");
    expect(b.status().connected).toBe(true);
  });

  it('gives up after timeoutMs with HostUnreachable', async () => {
    const b = await connected();
    mark('run-mode', 'slow');
    const t0 = Date.now();
    const err = await b.run(['sleep', '100'], { timeoutMs: 300 }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(HostUnreachable);
    expect((err as HostUnreachable).detail).toBe('timed out');
    expect(Date.now() - t0).toBeLessThan(2500);
  });

  it('throws HostUnreachable without running ssh when there is no master', async () => {
    const b = new SshBox(BOX, opts());
    await expect(b.run(['true'])).rejects.toBeInstanceOf(HostUnreachable);
    expect(calls()).toHaveLength(0);
  });

  it('spawn starts a long-lived command through the master and hands back its process', async () => {
    const b = await connected();
    const child = b.spawn(['tail', '-c', '+1', '-F', '/home/owner/.claude/projects/x/y.jsonl']);
    child.stdin?.end();
    let out = '';
    child.stdout?.on('data', (d: Buffer) => { out += d.toString(); });
    const code = await new Promise((r) => child.on('close', r));
    expect(code).toBe(0);
    expect(out).toBe('remote:tail -c +1 -F /home/owner/.claude/projects/x/y.jsonl');
    expect(runCalls()[0].argv.slice(0, NF.length + 9)).toEqual([...NF, '-S', b.ctlPath, '-o', 'ControlMaster=no', '-o', 'BatchMode=yes', '-o', 'ProxyCommand=false', '--']);
  });

  it('marks the box connected again once a command completes (exit 0 or a failing command)', async () => {
    const b = await connected();
    mark('run-mode', '255');
    await expect(b.run(['true'])).rejects.toBeInstanceOf(HostUnreachable);
    expect(b.status().connected).toBe(false);
    mark('run-mode', '');
    await b.run(['true']);
    expect(b.status()).toMatchObject({ connected: true, lastError: null });

    mark('run-mode', '255');
    await expect(b.run(['true'])).rejects.toBeInstanceOf(HostUnreachable);
    expect(b.status().connected).toBe(false);
    mark('run-mode', 'fail');
    await expect(b.run(['true'])).rejects.toBeInstanceOf(RemoteCommandError);
    expect(b.status()).toMatchObject({ connected: true, lastError: null });
  });

  it('stops a command whose output is too big with RemoteCommandError (the box answered), not HostUnreachable', async () => {
    const b = new SshBox(BOX, opts({ maxOutputBytes: 1000 }));
    await b.ensureConnected();
    mark('run-mode', '255');
    await expect(b.run(['true'])).rejects.toBeInstanceOf(HostUnreachable);
    mark('run-mode', 'big');
    const t0 = Date.now();
    const err = await b.run(['cat', '/dev/zero'], { timeoutMs: 10_000 }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(RemoteCommandError);
    expect((err as RemoteCommandError).stderr).toMatch(/Output passed 1000 bytes/);
    expect(Date.now() - t0).toBeLessThan(5000);
    expect(b.status()).toMatchObject({ connected: true, lastError: null });
  });

  it('maps a command ended by a signal to RemoteCommandError, not HostUnreachable', async () => {
    const b = await connected();
    mark('run-mode', '255');
    await expect(b.run(['true'])).rejects.toBeInstanceOf(HostUnreachable);
    mark('run-mode', 'signal');
    const err = await b.run(['true']).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(RemoteCommandError);
    expect((err as RemoteCommandError).exitCode).toBe(128 + os.constants.signals.SIGTERM);
    expect((err as RemoteCommandError).stderr).toMatch(/SIGTERM/);
    expect(b.status()).toMatchObject({ connected: true, lastError: null });
  });

  it('disconnect waits for a connect under way, then ends the master it brought up', async () => {
    const b = new SshBox(BOX, opts());
    const connecting = b.ensureConnected();
    await b.disconnect();
    await connecting;
    const pid = masterPid();
    for (let i = 0; i < 20 && alive(pid); i++) await new Promise((r) => setTimeout(r, 50));
    expect(alive(pid)).toBe(false);
    expect(fs.existsSync(b.ctlPath)).toBe(false);
    expect(b.status().connected).toBe(false);
    expect(calls().some((c) => c.argv.includes('-O') && c.argv.includes('exit'))).toBe(true);
  });

  it('disconnect ignores a failed connect under way', async () => {
    mark('master-fail');
    const b = new SshBox(BOX, opts());
    const connecting = b.ensureConnected().catch((e: unknown) => e);
    await expect(b.disconnect()).resolves.toBeUndefined();
    expect(await connecting).toBeInstanceOf(HostUnreachable);
    expect(b.status().connected).toBe(false);
  });

  it('disconnect ends the master with -O exit', async () => {
    const b = await connected();
    const pid = masterPid();
    await b.disconnect();
    expect(calls().some((c) => c.argv.includes('-O') && c.argv.includes('exit'))).toBe(true);
    for (let i = 0; i < 20 && alive(pid); i++) await new Promise((r) => setTimeout(r, 50));
    expect(alive(pid)).toBe(false);
    expect(fs.existsSync(b.ctlPath)).toBe(false);
    expect(b.status().connected).toBe(false);
  });
});

describe('the connections registry', () => {
  const exits = () => calls().filter((c) => c.argv.includes('-O') && c.argv.includes('exit'));

  it('adds boxes, keeps unchanged ones, replaces changed ones and ends removed ones', async () => {
    const reg = makeConnections(opts());
    await reg.sync([BOX, { ...BOX, id: 'lamp3', address: '192.168.200.104' }]);
    expect(reg.ids().sort()).toEqual(['lamp2', 'lamp3']);
    const first = reg.get('lamp2')!;
    await first.ensureConnected();
    expect(reg.status('lamp2')).toMatchObject({ connected: true, lastError: null });
    expect(reg.status('nope')).toBeUndefined();

    // Same list again: the same SshBox stays, nothing ends.
    await reg.sync([BOX, { ...BOX, id: 'lamp3', address: '192.168.200.104' }]);
    expect(reg.get('lamp2')).toBe(first);
    expect(exits()).toHaveLength(0);

    // A changed address: the old connection ends and a fresh SshBox takes its place.
    await reg.sync([{ ...BOX, address: '192.168.200.109' }, { ...BOX, id: 'lamp3', address: '192.168.200.104' }]);
    expect(exits()).toHaveLength(1);
    expect(reg.get('lamp2')).not.toBe(first);
    expect(reg.get('lamp2')!.box.address).toBe('192.168.200.109');

    // Removed from the list: gone from the registry.
    await reg.sync([{ ...BOX, address: '192.168.200.109' }]);
    expect(reg.ids()).toEqual(['lamp2']);
    expect(reg.get('lamp3')).toBeUndefined();
  });

  it('keeps going when one box can\'t be made, and reports why for that box', async () => {
    const reg = makeConnections(opts());
    const bad = { ...BOX, id: 'bad', user: 'root' };
    await expect(reg.sync([bad, { ...BOX, id: 'lamp3', address: '192.168.200.104' }])).resolves.toBeUndefined();
    expect(reg.ids()).toEqual(['lamp3']);
    expect(reg.get('bad')).toBeUndefined();
    expect(reg.status('bad')).toMatchObject({ connected: false, lastError: 'Bad box user: root' });
    expect(reg.status('bad')!.since).toBeTypeOf('number');
    expect(reg.status('lamp3')).toMatchObject({ connected: false });

    // Fixed on the next save: made and tracked, the old error gone.
    await reg.sync([{ ...bad, user: 'owner' }, { ...BOX, id: 'lamp3', address: '192.168.200.104' }]);
    expect(reg.ids().sort()).toEqual(['bad', 'lamp3']);
    expect(reg.status('bad')).toMatchObject({ connected: false, lastError: null });

    // Taken off the list while broken: unknown again.
    await reg.sync([bad]);
    await reg.sync([]);
    expect(reg.status('bad')).toBeUndefined();
  });

  it('reports the last error of a box that could not connect', async () => {
    mark('master-fail');
    const reg = makeConnections(opts());
    await reg.sync([BOX]);
    await expect(reg.get('lamp2')!.ensureConnected()).rejects.toBeInstanceOf(HostUnreachable);
    expect(reg.status('lamp2')).toMatchObject({ connected: false, lastError: 'ssh: connect to host 192.168.200.102 port 22: Connection refused' });
  });
});
