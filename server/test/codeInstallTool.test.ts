import { describe, it, expect, afterAll } from 'vitest';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { IN_CLEAN_SOURCE } from './edition.js';
import { HOME_PROFILE } from '../src/profile/home.js';

// deploy/dos/codeworks-code-install: the tool that puts code-server on a server (the Code window's editor). It is run
// for real only on a server; these tests run its --check mode, which reads the pins file and the user and changes nothing.
const TOOL = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'deploy', 'dos', 'codeworks-code-install');
const PINS_FILE = path.resolve(path.dirname(TOOL), '..', 'install', 'pins', 'code-server.json');
const me = os.userInfo().username;
const isRoot = process.getuid?.() === 0;

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'cwcodetool-'));
afterAll(() => { fs.rmSync(tmp, { recursive: true, force: true }); });

const SHA_A = 'a'.repeat(64);
const SHA_B = 'b'.repeat(64);
const SHA_D = 'd'.repeat(64);
const ext = (over: Record<string, unknown>) => ({
  id: 'ms-python.python', name: 'Python', what: 'x', version: '2026.1.0', platform: null,
  url: 'https://open-vsx.org/api/ms-python/python/2026.1.0/file/ms-python.python-2026.1.0.vsix', sha256: SHA_A,
  licence: 'MIT', publisher: 'x', publisherVerified: true, preinstall: true, dependsOn: [], checked: { on: '2026-10-30', notes: 'ok' }, ...over,
});
function pinsFile(name: string, extensions: unknown[], version = '9.8.7'): string {
  const file = path.join(tmp, name);
  fs.writeFileSync(file, JSON.stringify({
    codeServer: { version, deb: { url: `https://example.org/code-server_${version}_amd64.deb`, sha256: SHA_D }, licence: 'MIT', copyright: 'c', home: 'https://example.org' },
    extensions,
  }));
  return file;
}

function run(args: string[], env: NodeJS.ProcessEnv = process.env) {
  return spawnSync('/usr/bin/env', ['bash', TOOL, ...args], { encoding: 'utf8', env });
}

describe('codeworks-code-install', () => {
  it('is valid bash, stops on errors and is executable', () => {
    const text = fs.readFileSync(TOOL, 'utf8');
    expect(text.startsWith('#!/usr/bin/env bash\n')).toBe(true);
    expect(text).toContain('set -euo pipefail');
    const r = spawnSync('bash', ['-n', TOOL], { encoding: 'utf8' });
    expect(r.status, r.stderr).toBe(0);
    expect(fs.statSync(TOOL).mode & 0o111).not.toBe(0);
  });

  it('refuses every Microsoft-only id the server refuses', () => {
    const text = fs.readFileSync(TOOL, 'utf8');
    for (const part of ['ms-python\\.vscode-pylance', 'ms-vscode\\.cpptools', 'ms-dotnettools\\.', 'ms-vscode-remote\\.', 'ms-vscode\\.remote', 'ms-vsliveshare\\.', 'github\\.copilot']) expect(text).toContain(part);
  });

  // (in the clean source the owner's words in this check were rewritten to neutral ones the tool may well use, and the
  // clean source's own check already holds it to having none of the owner's: so this one runs at home only)
  it.skipIf(IN_CLEAN_SOURCE)('names no person, box or project of the owner\'s', () => {
    const text = fs.readFileSync(TOOL, 'utf8');
    // The home edition's words, read from the home profile at run time: the owner's name, the automatic sessions' prefix,
    // the box's name, its data disk, the tailnet part of its address and the rented servers' domain.
    const H = HOME_PROFILE;
    const words = [H.ownerName ?? '', H.automaticSessionPrefix.replace(/[^a-z0-9]+$/i, ''), H.boxName, H.dataRoot ? `${H.dataRoot}/` : '',
      /\.(tail[0-9a-f]+)\.ts\.net/.exec(H.openclawControlUrl)?.[1] ?? '', H.clientServers?.domain ?? ''].filter(Boolean);
    expect(words.length).toBeGreaterThan(3);
    for (const w of words) expect(text.toLowerCase(), 'a word of the owner\'s').not.toContain(w.toLowerCase());
  });

  it('names no address but 127.0.0.1, and never VS Code', () => {
    const text = fs.readFileSync(TOOL, 'utf8');
    expect(text).not.toMatch(/VS ?Code|Visual Studio/);
    const ips = text.match(/\b\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3}\b/g) ?? [];
    expect([...new Set(ips)]).toEqual(['127.0.0.1']);
  });

  it('writes the config and service exactly as the contract says: a private socket, and no port at all', () => {
    const text = fs.readFileSync(TOOL, 'utf8');
    for (const line of [
      'socket: $SOCKET', 'socket-mode: \\"600\\"', 'auth: none', 'cert: false', 'disable-telemetry: true', 'disable-update-check: true',
      'disable-proxy: true', 'disable-getting-started-override: true', 'app-name: CodeWorks Code',
      'user-data-dir: $DATA_DIR', 'extensions-dir: $EXT_DIR',
      'Environment=EXTENSIONS_GALLERY={}', 'ExecStart=$CS_BIN --config $CONFIG_FILE', 'Type=exec', 'Restart=on-failure', 'RestartSec=3',
      'WantedBy=multi-user.target', 'User=$USER_NAME', 'Group=$GROUP_NAME', 'RuntimeDirectory=codeworks-code', 'RuntimeDirectoryMode=0700',
    ]) expect(text).toContain(line);
    expect(text).toContain('CONFIG_FILE=$CONFIG_DIR/config.yaml');
    expect(text).toContain('CONFIG_DIR=/etc/codeworks-code');
    expect(text).toContain('/etc/systemd/system/$UNIT_NAME.service');
    expect(text).toContain('mktemp -d /var/tmp/codeworks-code.XXXXXX');
    expect(text).toContain('sha256sum -c');
    expect(text).toContain('"chat.disableAIFeatures": true');
    expect(text).toContain('SOCKET=$RUN_DIR/code.sock');
    expect(text).not.toMatch(/bind-addr|0\.0\.0\.0|ufw |iptables/);
    // Every run of the program names a config, so code-server never writes a default one with a password into the home folder.
    expect(text).toContain('"$CS_BIN" --config /dev/null --version');
    expect(text).toContain('as_user "$CS_BIN" --config "$CONFIG_FILE"');
  });

  describe.skipIf(isRoot)('--check', () => {
    it('prints the pinned version and the add-on list, and skips slot, listed-only and Microsoft-only entries', () => {
      const pins = pinsFile('mixed.json', [
        ext({}),
        ext({ id: 'vadimcn.vscode-lldb', version: '1.11.0', sha256: SHA_B, platform: 'linux-x64' }),
        ext({ id: 'codeworks.codeworks-code', version: '0.0.0', url: '', sha256: '', slot: 'repo' }),
        ext({ id: 'anthropic.claude-code', version: '2.0.0', preinstall: false }),
        ext({ id: 'ms-vscode.cpptools', version: '1.0.0' }),
      ]);
      const r = run(['--check', '--user', me, '--pins', pins]);
      expect(r.status, r.stderr).toBe(0);
      expect(r.stdout).toContain('code-server 9.8.7');
      expect(r.stdout).toContain(`https://example.org/code-server_9.8.7_amd64.deb`);
      expect(r.stdout).toContain(`user: ${me} (home ${os.homedir()})`);
      expect(r.stdout).toContain('listens on: the socket /run/codeworks-code/code.sock (no port)');
      expect(r.stdout).toContain('install ms-python.python 2026.1.0');
      expect(r.stdout).toContain('install vadimcn.vscode-lldb 1.11.0');
      expect(r.stdout).toMatch(/codeworks\.codeworks-code: skip: a slot/);
      expect(r.stdout).toMatch(/anthropic\.claude-code: skip: listed for the user/);
      expect(r.stdout).toMatch(/ms-vscode\.cpptools: skip: a Microsoft-only/);
      expect(r.stdout).not.toMatch(/install codeworks\.codeworks-code|install anthropic|install ms-vscode/);
    });

    it('reads the real pins file next to the script when --pins is left out', () => {
      const real = JSON.parse(fs.readFileSync(PINS_FILE, 'utf8'));
      const r = run(['--check', '--user', me]);
      expect(r.status, r.stderr).toBe(0);
      expect(r.stdout).toContain(`code-server ${real.codeServer.version}`);
      for (const e of real.extensions as { id: string; version: string; slot?: string; preinstall: boolean }[]) {
        // A slot's built copy may or may not be in this working copy (extensions/.../build isn't committed): its own test is below.
        if (e.slot) continue;
        if (!e.preinstall || /^(ms-python\.vscode-pylance|ms-vscode\.cpptools|ms-dotnettools\.|ms-vscode-remote\.|ms-vsliveshare\.|github\.copilot)/i.test(e.id)) {
          expect(r.stdout).not.toContain(`install ${e.id} `);
        } else {
          expect(r.stdout).toContain(`install ${e.id} ${e.version}`);
        }
      }
    });

    it('works with an empty add-on list', () => {
      const r = run(['--check', '--user', me, '--pins', pinsFile('empty.json', [])]);
      expect(r.status, r.stderr).toBe(0);
      expect(r.stdout).toContain('add-ons (0 in the pins file):');
    });

    it('reads the pins file with python3 when node is missing', () => {
      const bin = path.join(tmp, 'bin-no-node');
      fs.mkdirSync(bin, { recursive: true });
      const need = ['bash', 'getent', 'cut', 'id', 'dirname', 'readlink', 'python3', 'cat'];
      let have = true;
      for (const c of need) {
        const found = ['/usr/bin', '/bin'].map((d) => path.join(d, c)).find((p) => fs.existsSync(p));
        if (!found) { have = false; break; }
        fs.symlinkSync(found, path.join(bin, c));
      }
      if (!have) return; // no python3 here: nothing to try
      const pins = pinsFile('py.json', [ext({})]);
      const r = spawnSync(path.join(bin, 'bash'), [TOOL, '--check', '--user', me, '--pins', pins], { encoding: 'utf8', env: { PATH: bin } });
      expect(r.status, r.stderr).toBe(0);
      expect(r.stdout).toContain('code-server 9.8.7');
      expect(r.stdout).toContain('install ms-python.python 2026.1.0');
    });

    it('refuses a pins file it cannot trust, in plain words', () => {
      const badSha = run(['--check', '--user', me, '--pins', pinsFile('badsha.json', [ext({ sha256: 'xyz' })])]);
      expect(badSha.status).toBe(1);
      expect(badSha.stderr).toMatch(/no usable sha256 for ms-python\.python/);
      const badUrl = run(['--check', '--user', me, '--pins', pinsFile('badurl.json', [ext({ url: 'http://open-vsx.org/x.vsix' })])]);
      expect(badUrl.status).toBe(1);
      expect(badUrl.stderr).toMatch(/no usable https address for ms-python\.python/);
      const noJson = path.join(tmp, 'nojson.json');
      fs.writeFileSync(noJson, '{ not json');
      const r = run(['--check', '--user', me, '--pins', noJson]);
      expect(r.status).toBe(1);
      expect(r.stderr).toMatch(/could not read the pins file/);
      const missing = run(['--check', '--user', me, '--pins', path.join(tmp, 'nope.json')]);
      expect(missing.status).toBe(1);
      expect(missing.stderr).toMatch(/does not exist/);
    });
  });

  describe('arguments', () => {
    const pins = () => pinsFile('args.json', []);
    it('refuses a missing, unknown, root or nonexistent user', () => {
      expect(run(['--check', '--pins', pins()]).stderr).toMatch(/--user is required/);
      expect(run(['--check', '--user', 'root', '--pins', pins()]).stderr).toMatch(/must not run as root/);
      const nobody = run(['--check', '--user', 'no_such_user_zz', '--pins', pins()]);
      expect(nobody.status).toBe(1);
      expect(nobody.stderr).toMatch(/no user called 'no_such_user_zz'/);
      expect(run(['--check', '--user', 'Bad Name', '--pins', pins()]).status).toBe(1);
      expect(run(['--check', '--user', me, '--bogus']).stderr).toMatch(/I don't know '--bogus'/);
    });

    it('skips a slot only while it is empty: a filled one installs', () => {
      const f = path.join(tmp, 'filled.json');
      const real = JSON.parse(fs.readFileSync(PINS_FILE, 'utf8'));
      real.extensions = [{ id: 'codeworks.codeworks-code', version: '1.0.0', url: 'https://example.org/c.vsix', sha256: 'a'.repeat(64), slot: 'repo', preinstall: true }];
      fs.writeFileSync(f, JSON.stringify(real));
      expect(run(['--check', '--user', me, '--pins', f]).stdout).toContain('install codeworks.codeworks-code 1.0.0');
    });

    it('a slot with no built copy is skipped, and one with a built copy in the package beside the tool installs from it', () => {
      const pkg = path.join(tmp, 'pkg');
      const dos = path.join(pkg, 'deploy', 'dos');
      fs.mkdirSync(dos, { recursive: true });
      fs.copyFileSync(TOOL, path.join(dos, 'codeworks-code-install'));
      fs.chmodSync(path.join(dos, 'codeworks-code-install'), 0o755);
      const pins = pinsFile('slot.json', [ext({ id: 'codeworks.codeworks-editor', version: '0.1.0', url: '', sha256: '', slot: 'repo' })]);
      const check = () => spawnSync('bash', [path.join(dos, 'codeworks-code-install'), '--check', '--user', me, '--pins', pins], { encoding: 'utf8' });
      expect(check().stdout).toMatch(/codeworks\.codeworks-editor: skip: a slot/);
      const build = path.join(pkg, 'extensions', 'codeworks-editor', 'build');
      fs.mkdirSync(build, { recursive: true });
      fs.writeFileSync(path.join(build, 'codeworks-editor-0.1.0.vsix'), 'x');
      // The exact line the Add code-server button looks for (sshDos.ts codeStart).
      expect(check().stdout).toMatch(/^ {2}install codeworks\.codeworks-editor 0\.1\.0 \(from the CodeWorks package\)$/m);
      // Only a listed version, and only one marked to install.
      fs.renameSync(path.join(build, 'codeworks-editor-0.1.0.vsix'), path.join(build, 'codeworks-editor-0.2.0.vsix'));
      expect(check().stdout).toMatch(/codeworks\.codeworks-editor: skip: a slot/);
      fs.renameSync(path.join(build, 'codeworks-editor-0.2.0.vsix'), path.join(build, 'codeworks-editor-0.1.0.vsix'));
      const off = pinsFile('slot-off.json', [ext({ id: 'codeworks.codeworks-editor', version: '0.1.0', url: '', sha256: '', slot: 'repo', preinstall: false })]);
      expect(spawnSync('bash', [path.join(dos, 'codeworks-code-install'), '--check', '--user', me, '--pins', off], { encoding: 'utf8' }).stdout).toMatch(/codeworks\.codeworks-editor: skip: a slot/);
    });

    it('the pinned CodeWorks extension is the version the package builds', () => {
      const pinned = (JSON.parse(fs.readFileSync(PINS_FILE, 'utf8')).extensions as { id: string; version: string }[]).find((e) => e.id === 'codeworks.codeworks-editor');
      const built = JSON.parse(fs.readFileSync(path.resolve(path.dirname(TOOL), '..', '..', 'extensions', 'codeworks-editor', 'package.json'), 'utf8'));
      expect(pinned?.version).toBe(built.version);
    });

    it('takes --update', () => {
      expect(run(['--check', '--update', '--user', me, '--pins', pins()]).status).toBe(0);
    });

    it('has no port to give it', () => {
      expect(run(['--check', '--user', me, '--port', '7640', '--pins', pins()]).stderr).toMatch(/I don't know '--port'/);
    });

    it.skipIf(isRoot)('without --check it needs root and stops at once, changing nothing', () => {
      const r = run(['--user', me, '--pins', pins()]);
      expect(r.status).toBe(1);
      expect(r.stderr).toMatch(/run this as root/);
    });
  });
});
