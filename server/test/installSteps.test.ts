import { describe, it, expect, afterEach } from 'vitest';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DEFAULT_INSTALL_DIR, InstallStepsError, readInstallFinish, readInstallFunctions, readInstallLib, readInstallSteps, renderStep, stepLabel } from '../src/lib/installSteps.js';
import { loadPins, pinnedDownloads, PinsError } from '../src/services/code/pins.js';

// The rented server's install script built from these files, and the install options its steps name, are tested with the
// home-only Client servers feature: server/test/homeFeatures/clients/installScript.steps.test.ts.

const bashSyntax = (text: string) => spawnSync('bash', ['-n'], { input: text, encoding: 'utf8' });
const made: string[] = [];
afterEach(() => { for (const d of made.splice(0)) fs.rmSync(d, { recursive: true, force: true }); });

/** A scratch install folder: lib.sh, finish.sh and the given step files ({ '010-a.sh': text, '010-a.step': text, ... }). */
function scratch(files: Record<string, string>): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cwsteps-'));
  made.push(dir);
  fs.mkdirSync(path.join(dir, 'steps'));
  fs.writeFileSync(path.join(dir, 'init.sh'), '# init\n');
  fs.writeFileSync(path.join(dir, 'lib.sh'), '# lib\n');
  fs.writeFileSync(path.join(dir, 'finish.sh'), '# finish\n');
  for (const [n, t] of Object.entries(files)) fs.writeFileSync(path.join(dir, 'steps', n), t);
  return dir;
}

describe('the repo\'s install steps', () => {
  const steps = readInstallSteps('home');

  it('are the rented server\'s sixteen, in today\'s order, then the sandbox and mise steps; the standalone installer\'s five besides; one pair of files each', () => {
    const rented = readInstallSteps('home', DEFAULT_INSTALL_DIR, 'rented');
    expect(rented.map((s) => s.id)).toEqual(['ubuntu', 'ssh', 'firewall', 'tailscale', 'upgrade', 'user', 'web', 'lamp', 'tools', 'claude', 'browser', 'openclaw', 'extras', 'cloudflared', 'pieces', 'codeserver', 'sandbox', 'mise', 'gh']);
    expect(rented.map((s) => s.order)).toEqual(rented.map((_, i) => (i + 1) * 10));
    expect(readInstallSteps('clean', DEFAULT_INSTALL_DIR, 'standalone').map((s) => s.id)).toEqual(['check', 'ubuntu', 'door', 'upgrade', 'user', 'web', 'lamp', 'tools', 'claude', 'browser', 'openclaw', 'extras', 'share', 'codeworks', 'codeserver', 'opengrep', 'sandbox', 'restic', 'mise', 'gh', 'ready']);
    expect(steps.filter((s) => s.runner === 'standalone').map((s) => s.id)).toEqual(['check', 'door', 'share', 'codeworks', 'opengrep', 'restic', 'ready']);
    expect(steps.filter((s) => s.runner === 'rented').map((s) => s.id)).toEqual(['ssh', 'firewall', 'tailscale', 'cloudflared', 'pieces']);
    const files = fs.readdirSync(path.join(DEFAULT_INSTALL_DIR, 'steps')).sort();
    expect(files).toHaveLength(steps.length * 2);
    for (const s of steps) {
      const base = `${String(s.order).padStart(3, '0')}-${s.id}`;
      expect(files, s.id).toContain(`${base}.sh`);
      expect(files, s.id).toContain(`${base}.step`);
    }
  });

  it('keep today\'s words, and the pieces step has its second wording', () => {
    const on = () => true;
    expect(readInstallSteps('home', DEFAULT_INSTALL_DIR, 'rented').map((s) => stepLabel(s, on))).toEqual([
      'Preparing Ubuntu and turning on security updates', 'Locking SSH down to keys only', 'Turning the firewall on', 'Joining Tailscale',
      'Installing the latest Ubuntu updates', 'Making the working user', 'Setting up the web server', 'Installing PHP 8.5 and MariaDB',
      'Installing Node, tmux and git', 'Installing Claude Code', 'Installing Chrome and the invisible screen', 'Installing OpenClaw',
      'Installing the extras', 'Installing the Cloudflare Tunnel program', 'Putting CodeWorks\' pieces in place', 'Installing code-server for the Code window',
      'Installing bubblewrap (the sandbox for commands CodeWorks runs)', 'Installing mise (pinned language versions for projects)', 'Installing the GitHub command line (gh) for the Pull request strip',
    ]);
    const pieces = steps.find((s) => s.id === 'pieces')!;
    expect(stepLabel(pieces, (o) => o !== 'codeworks')).toBe('Putting the Tunnel helpers in place');
  });

  it('are all for both editions: OpenClaw\'s too, an option a person picks', () => {
    expect(steps.filter((s) => s.edition === 'home').map((s) => s.id)).toEqual([]);
    expect(readInstallSteps('clean').map((s) => s.id)).toEqual(steps.map((s) => s.id));
    expect(steps.find((s) => s.id === 'openclaw')).toMatchObject({ edition: 'both', option: 'openclaw' });
  });

  it('each begin with their own `begin <id>` line and are valid bash once decided', () => {
    const vars = { tailscale: true, NODE_MAJOR: 24, NODE_MIN: '24.22.1', NODE_MIN_MINOR: 22, NODE_MIN_PATCH: 1, xdebug: '', pieces: 'true', CLAUDE_PINNED: true, CLAUDE_VERSION: '2.1.316', CLAUDE_CHANNEL: 'stable' };
    for (const s of steps) {
      expect(s.script, s.id).toMatch(new RegExp(`^begin ${s.id}$`, 'm'));
      for (const [tailscale, CLAUDE_PINNED] of [[true, true], [false, false]] as const) {
        const text = renderStep(s.script, { ...vars, tailscale, CLAUDE_PINNED }, s.id);
        expect(text, s.id).not.toMatch(/\{\{|#@/);
        const r = bashSyntax(text);
        expect(r.status, `${s.id}: ${r.stderr}`).toBe(0);
      }
    }
    expect(bashSyntax(readInstallLib()).status).toBe(0);
    expect(bashSyntax(readInstallFunctions()).status).toBe(0);
    expect(bashSyntax(readInstallFinish()).status).toBe(0);
  });

  it('lib.sh and init.sh joined are the rented script\'s opening block; lib.sh alone writes nothing when it is read', () => {
    expect(readInstallLib()).toBe(fs.readFileSync(path.join(DEFAULT_INSTALL_DIR, 'init.sh'), 'utf8') + readInstallFunctions());
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cwlib-'));
    made.push(dir);
    // Read with every path a helper writes to pointed into an empty folder: nothing may appear there.
    const r = spawnSync('bash', ['-c', `set -Eeuo pipefail\nCW_STATE_DIR="$1/state" CW_LOG="$1/log" CW_STATUS="$1/state/status.json"\n. "$2"\ndeclare -F begin fail retry apt_get as_dev >/dev/null && echo read`, '_', dir, path.join(DEFAULT_INSTALL_DIR, 'lib.sh')], { encoding: 'utf8' });
    expect(r.status, r.stderr).toBe(0);
    expect(r.stdout.trim()).toBe('read');
    expect(fs.readdirSync(dir)).toEqual([]);
  });

  it('do not set shell options of their own (the runner sets them)', () => {
    for (const s of steps) expect(s.script, s.id).not.toMatch(/^\s*set\s+-[A-Za-z]*[eu]/m);
  });
});

describe('readInstallSteps: the files', () => {
  it('reads a pair, sorts by order, keeps the option, edition and feature, and drops home steps for clean', () => {
    const dir = scratch({
      '020-b.sh': 'begin b\n', '020-b.step': '# a comment\nlabel=Second\noption=lamp\nedition=home\nfeature=zed-thing\n',
      '010-a.sh': 'begin a\necho hi\n', '010-a.step': 'label=First\noption=\n',
    });
    const home = readInstallSteps('home', dir);
    expect(home).toEqual([
      { id: 'a', order: 10, label: 'First', edition: 'both', runner: 'both', script: 'begin a\necho hi' },
      { id: 'b', order: 20, label: 'Second', option: 'lamp', edition: 'home', feature: 'zed-thing', runner: 'both', script: 'begin b' },
    ]);
    expect(readInstallSteps('clean', dir).map((s) => s.id)).toEqual(['a']);
    expect(readInstallLib(dir)).toBe('# init\n# lib');
    expect(readInstallFunctions(dir)).toBe('# lib');
    expect(readInstallFinish(dir)).toBe('# finish');
  });

  it('keeps only the steps an installer runs when asked for its runner', () => {
    const dir = scratch({
      '010-a.sh': 'begin a\n', '010-a.step': 'label=A\n',
      '020-b.sh': 'begin b\n', '020-b.step': 'label=B\nrunner=rented\n',
      '030-c.sh': 'begin c\n', '030-c.step': 'label=C\nrunner=standalone\n',
    });
    expect(readInstallSteps('home', dir).map((s) => s.id)).toEqual(['a', 'b', 'c']);
    expect(readInstallSteps('home', dir, 'rented').map((s) => s.id)).toEqual(['a', 'b']);
    expect(readInstallSteps('clean', dir, 'standalone').map((s) => s.id)).toEqual(['a', 'c']);
  });

  const rejects: Array<[string, Record<string, string>, RegExp]> = [
    ['a .sh with no .step', { '010-a.sh': 'x\n' }, /has no 010-a\.step beside it/],
    ['a .step with no .sh', { '010-a.step': 'label=A\n' }, /has no 010-a\.sh beside it/],
    ['a file named wrongly', { '10-a.sh': 'x\n', '10-a.step': 'label=A\n' }, /named <NNN>-<id>/],
    ['an uppercase id', { '010-Ab.sh': 'x\n', '010-Ab.step': 'label=A\n' }, /named <NNN>-<id>/],
    ['two steps with one order', { '010-a.sh': 'x\n', '010-a.step': 'label=A\n', '010-b.sh': 'x\n', '010-b.step': 'label=B\n' }, /same order \(10\)/],
    ['the same id with two orders', { '010-a.sh': 'x\n', '010-a.step': 'label=A\n', '020-a.sh': 'x\n', '020-a.step': 'label=A\n' }, /two different orders/],
    ['no label', { '010-a.sh': 'x\n', '010-a.step': 'option=lamp\n' }, /needs a label=/],
    ['an unknown key', { '010-a.sh': 'x\n', '010-a.step': 'label=A\ncolour=red\n' }, /don't know "colour"/],
    ['a key twice', { '010-a.sh': 'x\n', '010-a.step': 'label=A\nlabel=B\n' }, /given twice/],
    ['a line without =', { '010-a.sh': 'x\n', '010-a.step': 'label=A\njust words\n' }, /must be key=value/],
    ['a bad edition', { '010-a.sh': 'x\n', '010-a.step': 'label=A\nedition=cloud\n' }, /edition must be both or home/],
    ['a bad runner', { '010-a.sh': 'x\n', '010-a.step': 'label=A\nrunner=cloud\n' }, /runner must be both, rented or standalone/],
    ['a bad option name', { '010-a.sh': 'x\n', '010-a.step': 'label=A\noption=Bad Name\n' }, /not an option name/],
    ['a bad feature id', { '010-a.sh': 'x\n', '010-a.step': 'label=A\nfeature=Not A Feature\n' }, /not a feature id/],
    ['a pipe in the label', { '010-a.sh': 'x\n', '010-a.step': 'label=A|B\n' }, /may not hold a double quote, a backslash, a \|/],
    ['a double quote in the label', { '010-a.sh': 'x\n', '010-a.step': 'label=Say "hi"\n' }, /may not hold a double quote/],
    ['a backslash in the label', { '010-a.sh': 'x\n', '010-a.step': 'label=A\\B\n' }, /may not hold a double quote/],
    ['a control character in the label', { '010-a.sh': 'x\n', '010-a.step': 'label=A\tB\n' }, /may not hold a double quote/],
    ['a bad character in a label-unless line', { '010-a.sh': 'x\n', '010-a.step': 'label=A\nlabel-unless-lamp=B"C\n' }, /label-unless-lamp may not hold/],
    ['a stray file in steps/', { '010-a.sh': 'x\n', '010-a.step': 'label=A\n', 'notes.txt': 'hi\n' }, /named <NNN>-<id>/],
  ];
  for (const [what, files, re] of rejects) {
    it(`refuses ${what}`, () => {
      expect(() => readInstallSteps('home', scratch(files))).toThrow(InstallStepsError);
      expect(() => readInstallSteps('home', scratch(files))).toThrow(re);
    });
  }

  it('skips names that start with a dot (swap files, .gitkeep) and keeps an apostrophe in a label', () => {
    const dir = scratch({ '010-a.sh': 'begin a\n', '010-a.step': "label=Putting CodeWorks' pieces in place\n", '.gitkeep': '', '.010-a.sh.swp': 'junk' });
    expect(readInstallSteps('home', dir).map((s) => [s.id, s.label])).toEqual([['a', "Putting CodeWorks' pieces in place"]]);
  });

  it('says plainly when the folder is missing', () => {
    expect(() => readInstallSteps('home', path.join(os.tmpdir(), 'cwsteps-nothing-here'))).toThrow(/steps folder .* can't be read/);
  });
});

describe('renderStep', () => {
  it('fills {{NAME}} words, keeps bash ${...} alone, and decides #@if blocks', () => {
    const text = ['echo {{N}} "${HOME}" {{S}}', '#@if on', 'one', '#@else', 'two', '#@end', '#@if !on', 'three', '#@end', 'end'].join('\n');
    expect(renderStep(text, { N: 24, S: 'x y', on: true })).toBe('echo 24 "${HOME}" x y\none\nend');
    expect(renderStep(text, { N: 24, S: '', on: false })).toBe('echo 24 "${HOME}" \ntwo\nthree\nend');
  });

  it('nests, and a value with $ or {{ in it is put in as it is', () => {
    const text = ['#@if a', '#@if b', 'ab', '#@else', 'a-only', '#@end', '#@else', 'not-a', '#@end', '{{V}}'].join('\n');
    expect(renderStep(text, { a: true, b: true, V: '$1 {{a}}' })).toBe('ab\n$1 {{a}}');
    expect(renderStep(text, { a: true, b: false, V: '' })).toBe('a-only\n');
    expect(renderStep(text, { a: false, b: true, V: '' })).toBe('not-a\n');
  });

  it('refuses a name with no value, a non-true/false #@if, an unclosed block and a stray directive', () => {
    expect(() => renderStep('{{MISSING}}', {}, 'step x')).toThrow(/step x: "\{\{MISSING\}\}" has no value/);
    expect(() => renderStep('{{flag}}', { flag: true })).toThrow(/has no value/);
    expect(() => renderStep('#@if n\nx\n#@end', { n: 'text' })).toThrow(/needs a true\/false value for n/);
    expect(() => renderStep('#@if n\nx', { n: true })).toThrow(/never closed/);
    expect(() => renderStep('x\n#@end', {})).toThrow(/without an open/);
    expect(() => renderStep('x\n#@else', {})).toThrow(/without an open/);
    expect(() => renderStep('#@include other', {})).toThrow(/don't know the directive/);
  });
});

describe('the pinned downloads', () => {
  it('code-server\'s pins file is in deploy/install/pins/ and loads in full', () => {
    const pins = loadPins();
    expect(pins.codeServer.version).toMatch(/^\d+\.\d+\.\d+$/);
    expect(pins.extensions.length).toBeGreaterThan(0);
    expect(fs.existsSync(path.join(DEFAULT_INSTALL_DIR, 'pins', 'code-server.json'))).toBe(true);
    expect(fs.existsSync(path.join(DEFAULT_INSTALL_DIR, '..', 'dos', 'code-server-pins.json'))).toBe(false);
  });

  it('every pin file in the folder reads as one download with its licence', () => {
    const all = pinnedDownloads();
    const cs = all.find((p) => p.name === 'code-server')!;
    expect(cs).toMatchObject({ licence: 'MIT', version: loadPins().codeServer.version, url: loadPins().codeServer.deb.url });
    for (const p of all) {
      expect(p.sha256, p.name).toMatch(/^[0-9a-f]{64}$/);
      expect(p.url, p.name).toMatch(/^https:\/\//);
      for (const k of ['version', 'licence', 'copyright', 'home'] as const) expect(p[k].length, `${p.name}.${k}`).toBeGreaterThan(0);
    }
  });

  it('reads a flat pin file and refuses a bad one in plain words', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cwpins-'));
    made.push(dir);
    const good = { version: '1.2.3', url: 'https://example.org/x.tgz', sha256: 'ab'.repeat(32), licence: 'MIT', copyright: 'Copyright (c) Someone', home: 'https://example.org' };
    fs.writeFileSync(path.join(dir, 'zed.json'), JSON.stringify(good));
    expect(pinnedDownloads(dir)).toEqual([{ name: 'zed', ...good }]);
    fs.writeFileSync(path.join(dir, 'bad.json'), JSON.stringify({ ...good, sha256: 'xyz' }));
    expect(() => pinnedDownloads(dir)).toThrow(PinsError);
    expect(() => pinnedDownloads(dir)).toThrow(/sha256 must be 64 hex/);
    fs.writeFileSync(path.join(dir, 'bad.json'), JSON.stringify({ ...good, url: 'http://example.org/x' }));
    expect(() => pinnedDownloads(dir)).toThrow(/url must start with https/);
    fs.writeFileSync(path.join(dir, 'bad.json'), '{nope');
    expect(() => pinnedDownloads(dir)).toThrow(/can't be read as JSON/);
  });

  it('pack-clean\'s pins lines point at the new place', () => {
    const pack = fs.readFileSync(PACK_CLEAN, 'utf8');
    expect(pack).toContain("require('./deploy/install/pins/code-server.json')");
    expect(pack).not.toMatch(/deploy\/dos\/code-server-pins\.json'\)/);
  });
});

/**
 * pack-clean.sh's install-steps block, run for real: cut out between its two marker comments and run under the same
 * `set -euo pipefail`, in a scratch copy of the repo's deploy/ folder. (The whole script builds the web app and the editor
 * extension, which takes minutes; this block is what a silent stop would hide in.)
 */
const PACK_CLEAN = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'scripts', 'pack-clean.sh');
const REPO = path.resolve(path.dirname(PACK_CLEAN), '..');

describe('pack-clean: the install-steps block', () => {
  const block = (): string => {
    const text = fs.readFileSync(PACK_CLEAN, 'utf8');
    const a = text.indexOf('# install-steps: begin');
    const b = text.indexOf('# install-steps: end');
    expect(a, 'the begin marker').toBeGreaterThan(-1);
    expect(b, 'the end marker').toBeGreaterThan(a);
    return text.slice(a, b);
  };
  /** A scratch "repo" holding a copy of deploy/install and deploy/dos, and an empty package folder. */
  function setup(): { repo: string; pkg: string } {
    const repo = fs.mkdtempSync(path.join(os.tmpdir(), 'cwpackblock-'));
    made.push(repo);
    fs.mkdirSync(path.join(repo, 'deploy'));
    fs.cpSync(path.join(REPO, 'deploy', 'install'), path.join(repo, 'deploy', 'install'), { recursive: true });
    const pkg = path.join(repo, 'pkg');
    fs.mkdirSync(pkg);
    return { repo, pkg };
  }
  const run = (repo: string, pkg: string) => spawnSync('bash', ['-c', `set -euo pipefail\nPKG="${pkg}"\n${block()}\necho reached-the-end`], { cwd: repo, encoding: 'utf8' });

  it('copies the steps (OpenClaw\'s too: no step is home-only now), the helpers and the pins, and does not stop', () => {
    const { repo, pkg } = setup();
    const r = run(repo, pkg);
    expect(r.stderr).toBe('');
    expect(r.status).toBe(0);
    expect(r.stdout).toContain('reached-the-end');
    const steps = fs.readdirSync(path.join(pkg, 'deploy', 'install', 'steps'));
    expect(steps).toHaveLength(readInstallSteps('clean').length * 2);
    expect(steps.filter((n) => n.includes('openclaw')).sort()).toEqual(['120-openclaw.sh', '120-openclaw.step']);
    for (const f of ['lib.sh', 'init.sh', 'standalone/apache-door-ssh.conf', 'standalone/apache-door-tailscale.conf', 'standalone/codeworks-setup', 'standalone/codeworks-door']) {
      expect(fs.existsSync(path.join(pkg, 'deploy', 'install', f)), f).toBe(true);
    }
    expect(fs.existsSync(path.join(pkg, 'deploy', 'install', 'pins', 'code-server.json'))).toBe(true);
  });

  it('leaves a copy of the pins in deploy/dos/ for servers whose installer still looks there', () => {
    const { repo, pkg } = setup();
    expect(run(repo, pkg).status).toBe(0);
    const old = path.join(pkg, 'deploy', 'dos', 'code-server-pins.json');
    expect(fs.readFileSync(old, 'utf8')).toBe(fs.readFileSync(path.join(REPO, 'deploy', 'install', 'pins', 'code-server.json'), 'utf8'));
  });

  it('takes out a home-only step\'s pair of files and keeps the rest', () => {
    const { repo, pkg } = setup();
    const lamp = path.join(repo, 'deploy', 'install', 'steps', '080-lamp.step');
    fs.writeFileSync(lamp, fs.readFileSync(lamp, 'utf8').replace('edition=both', 'edition=home'));
    const r = run(repo, pkg);
    expect(r.status, r.stderr).toBe(0);
    const steps = fs.readdirSync(path.join(pkg, 'deploy', 'install', 'steps'));
    expect(steps.filter((n) => n.includes('lamp'))).toEqual([]);
    expect(steps).toHaveLength((readInstallSteps('clean').length - 1) * 2);
    expect(readInstallSteps('clean', path.join(pkg, 'deploy', 'install')).map((s) => s.id)).not.toContain('lamp');
    // the source stays whole
    expect(fs.existsSync(path.join(repo, 'deploy', 'install', 'steps', '080-lamp.sh'))).toBe(true);
  });

  it('is a no-op without deploy/install', () => {
    const { repo, pkg } = setup();
    fs.rmSync(path.join(repo, 'deploy', 'install'), { recursive: true });
    const r = run(repo, pkg);
    expect(r.status, r.stderr).toBe(0);
    expect(fs.existsSync(path.join(pkg, 'deploy'))).toBe(false);
  });
});
