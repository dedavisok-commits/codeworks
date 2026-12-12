import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { hasPackage, loadPins, type PinnedExtension, type Pins } from './pins.js';
import { codeExtensionsDir, codeServerBin, codeServerDataDir, vsixDir } from './settings.js';

/**
 * The Code window's add-on installer. Only add-ons on CodeWorks' checked list can be added;
 * each is downloaded from its pinned Open VSX address, checked against its sha256, handed to code-server's own command
 * line and then deleted. One job at a time. Nothing here talks to Microsoft's Marketplace.
 */

/** An error with the HTTP code the route answers with. */
export class CodeExtError extends Error {
  constructor(public status: number, message: string) { super(message); }
}

/** Add-ons that only work with Microsoft's own editor or Marketplace terms: refused whatever the list says (matched in lower-case). */
export const MS_ONLY: RegExp[] = [
  /^ms-vscode\.cpptools/,
  /^ms-python\.vscode-pylance$/,
  /^ms-dotnettools\./,
  /^ms-vscode-remote\./,
  /^ms-vsliveshare\./,
  /^github\.copilot/,
  /^ms-vscode\.remote/,
];
export const isMsOnly = (id: string): boolean => MS_ONLY.some((re) => re.test(id.toLowerCase()));

export const DOWNLOAD_MS = 600_000; // Claude Code's package is 137 MB: ten minutes covers a slow server
export const INSTALL_MS = 120_000;
export const MAX_VSIX_BYTES = 200 * 1024 * 1024;
const LIST_MS = 60_000;

/** Things a test replaces. Real use passes none. */
export interface InstallerOpts {
  pins?: Pins;
  bin?: string;
  fetch?: typeof fetch;
  maxBytes?: number;
  downloadMs?: number;
  installMs?: number;
}

export interface ExtensionItem extends PinnedExtension { installed: string | null }
export interface ExtensionList { items: ExtensionItem[]; others: Array<{ id: string; version: string }>; busy: string | null }

/** The id being worked on, or null. */
let busy: string | null = null;

const trim = (s: string) => s.replace(/\s+/g, ' ').trim().slice(0, 300);

function run(bin: string, args: string[], timeout: number): Promise<string> {
  return new Promise((resolve, reject) => {
    // EXTENSIONS_GALLERY={}: the same "no store" the service has. Without it the command line follows an add-on's extension
    // pack to the open store and installs versions nobody pinned or checked.
    execFile(bin, args, { timeout, maxBuffer: 16 * 1024 * 1024, env: { ...process.env, EXTENSIONS_GALLERY: '{}' } }, (err, stdout, stderr) => {
      if (err) {
        const why = (err as { killed?: boolean }).killed ? 'it took too long' : trim(String(stderr) || String(stdout) || err.message);
        return reject(new Error(why));
      }
      resolve(String(stdout));
    });
  });
}

// --config /dev/null: without a --config, code-server's command line writes a default config, with a password, into the user's home.
const dirArgs = () => ['--config', '/dev/null', '--extensions-dir', codeExtensionsDir(), '--user-data-dir', codeServerDataDir()];

/** The add-ons code-server has now, id (lower-case) -> version. */
async function installedMap(bin: string): Promise<Map<string, string>> {
  if (!fs.existsSync(bin)) return new Map();
  let out: string;
  try { out = await run(bin, [...dirArgs(), '--list-extensions', '--show-versions'], LIST_MS); } catch (e) {
    throw new CodeExtError(502, `Could not read the list of installed add-ons from code-server: ${(e as Error).message}`);
  }
  const m = new Map<string, string>();
  for (const line of out.split('\n')) {
    const t = line.trim();
    const at = t.lastIndexOf('@');
    if (at > 0) m.set(t.slice(0, at).toLowerCase(), t.slice(at + 1));
  }
  return m;
}

/** The list the window shows: slot entries with nothing to download are left out. */
function shown(pins: Pins): PinnedExtension[] {
  return pins.extensions.filter((e) => hasPackage(e));
}

async function listWith(pins: Pins, bin: string): Promise<{ items: ExtensionItem[]; others: Array<{ id: string; version: string }> }> {
  const have = await installedMap(bin);
  const items = shown(pins).map((e) => ({ ...e, installed: have.get(e.id) ?? null }));
  const listed = new Set(pins.extensions.map((e) => e.id));
  const others = [...have].filter(([id]) => !listed.has(id)).map(([id, version]) => ({ id, version })).sort((a, b) => a.id.localeCompare(b.id));
  return { items, others };
}

function pinsOf(o: InstallerOpts): Pins {
  try { return o.pins ?? loadPins(); } catch (e) { throw new CodeExtError(502, (e as Error).message); }
}

export async function listExtensions(o: InstallerOpts = {}): Promise<ExtensionList> {
  const { items, others } = await listWith(pinsOf(o), o.bin ?? codeServerBin());
  return { items, others, busy };
}

/** The listed add-on for an id, or the refusal that explains why not. */
function entryOf(pins: Pins, rawId: string): PinnedExtension {
  const id = rawId.toLowerCase();
  if (isMsOnly(id)) throw new CodeExtError(403, `${id} only works with Microsoft's own editor and Marketplace terms, so CodeWorks never installs it.`);
  const e = pins.extensions.find((x) => x.id === id);
  if (!e || !hasPackage(e)) throw new CodeExtError(404, `${id} is not on CodeWorks' checked add-on list.`);
  return e;
}

/** Download a package into dir, checking its size cap and sha256 as it arrives. Returns the file path. */
async function download(e: PinnedExtension, dir: string, o: InstallerOpts): Promise<string> {
  const f = o.fetch ?? globalThis.fetch;
  const cap = o.maxBytes ?? MAX_VSIX_BYTES;
  const file = path.join(dir, `${e.id}-${e.version}.vsix`);
  const fail = (why: string) => new CodeExtError(502, `Could not download ${e.name} ${e.version}: ${why}`);
  let res: Response;
  try {
    res = await f(e.url, { redirect: 'follow', signal: AbortSignal.timeout(o.downloadMs ?? DOWNLOAD_MS) });
  } catch (err) {
    throw fail((err as Error).name === 'TimeoutError' ? 'it took too long.' : (err as Error).message);
  }
  if (res.status !== 200) { res.body?.cancel().catch(() => {}); throw fail(`the server answered ${res.status}.`); }
  const len = Number(res.headers.get('content-length'));
  if (Number.isFinite(len) && len > cap) { res.body?.cancel().catch(() => {}); throw fail('the file is bigger than the 200 MB limit.'); }
  if (!res.body) throw fail('the server sent nothing.');
  const hash = crypto.createHash('sha256');
  let total = 0;
  const fh = await fs.promises.open(file, 'w', 0o600);
  try {
    const reader = res.body.getReader();
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.length;
      if (total > cap) { reader.cancel().catch(() => {}); throw fail('the file is bigger than the 200 MB limit.'); }
      hash.update(value);
      await fh.write(value);
    }
  } catch (err) {
    if (err instanceof CodeExtError) throw err;
    throw fail((err as Error).name === 'TimeoutError' ? 'it took too long.' : (err as Error).message);
  } finally {
    await fh.close();
  }
  const got = hash.digest('hex');
  if (got !== e.sha256) {
    fs.rmSync(file, { force: true });
    throw new CodeExtError(502, `${e.name} ${e.version} was refused: the download's sha256 is ${got} but the checked list says ${e.sha256}.`);
  }
  return file;
}

async function installOne(e: PinnedExtension, bin: string, o: InstallerOpts): Promise<void> {
  const root = vsixDir();
  fs.mkdirSync(root, { recursive: true, mode: 0o700 });
  // One job at a time, so a folder here now is what a crash or a restart left behind.
  for (const left of fs.readdirSync(root)) if (left.startsWith('job-')) fs.rmSync(path.join(root, left), { recursive: true, force: true });
  const dir = fs.mkdtempSync(path.join(root, 'job-'));
  fs.chmodSync(dir, 0o700);
  try {
    const file = await download(e, dir, o);
    try {
      await run(bin, [...dirArgs(), '--install-extension', file, '--force'], o.installMs ?? INSTALL_MS);
    } catch (err) {
      throw new CodeExtError(502, `code-server could not install ${e.name}: ${(err as Error).message}`);
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

/** Run one job; a second while one runs is refused. */
async function job<T>(id: string, work: () => Promise<T>): Promise<T> {
  if (busy) throw new CodeExtError(409, `CodeWorks is already working on ${busy}. Wait for it to finish.`);
  busy = id;
  try { return await work(); } finally { busy = null; }
}

export async function installExtension(rawId: string, o: InstallerOpts = {}): Promise<ExtensionList> {
  const pins = pinsOf(o);
  const bin = o.bin ?? codeServerBin();
  const target = entryOf(pins, rawId);
  return job(target.id, async () => {
    if (!fs.existsSync(bin)) throw new CodeExtError(502, 'code-server is not installed on this server, so add-ons cannot be installed yet.');
    const have = await installedMap(bin);
    const done = new Set<string>();
    const visit = async (e: PinnedExtension, top: boolean): Promise<void> => {
      if (done.has(e.id)) return;
      done.add(e.id);
      for (const d of e.dependsOn) {
        const dep = pins.extensions.find((x) => x.id === d);
        if (!dep || !hasPackage(dep)) throw new CodeExtError(502, `${e.name} needs ${d}, which is not available on the checked list.`);
        if (isMsOnly(dep.id)) throw new CodeExtError(403, `${e.name} needs ${d}, which only works with Microsoft's own editor, so CodeWorks never installs it.`);
        await visit(dep, false);
      }
      // A needed add-on that is already there is left alone; the one asked for is put in at its pinned version.
      if (!top && have.has(e.id)) return;
      if (top && have.get(e.id) === e.version) return;
      await installOne(e, bin, o);
    };
    await visit(target, true);
    return { ...(await listWith(pins, bin)) };
  }).then((r) => ({ items: r.items, others: r.others, busy: null }));
}

export async function uninstallExtension(rawId: string, o: InstallerOpts = {}): Promise<ExtensionList> {
  const pins = pinsOf(o);
  const bin = o.bin ?? codeServerBin();
  const target = entryOf(pins, rawId);
  return job(target.id, async () => {
    if (!fs.existsSync(bin)) throw new CodeExtError(502, 'code-server is not installed on this server.');
    const have = await installedMap(bin);
    if (!have.has(target.id)) return listWith(pins, bin);
    const users = pins.extensions.filter((x) => x.dependsOn.includes(target.id) && have.has(x.id));
    if (users.length) throw new CodeExtError(409, `${target.name} can't be removed while ${users.map((u) => u.name).join(', ')} ${users.length === 1 ? 'needs' : 'need'} it. Remove ${users.length === 1 ? 'that one' : 'those'} first.`);
    try {
      await run(bin, [...dirArgs(), '--uninstall-extension', target.id], o.installMs ?? INSTALL_MS);
    } catch (err) {
      throw new CodeExtError(502, `code-server could not remove ${target.name}: ${(err as Error).message}`);
    }
    return listWith(pins, bin);
  }).then((r) => ({ items: r.items, others: r.others, busy: null }));
}
