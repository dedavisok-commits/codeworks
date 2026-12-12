// Re-checks the Code window's add-on list (deploy/install/pins/code-server.json) against Open VSX,
// so a list someone edits by hand, or a version bump, is checked the same way every time before it ships:
//   npx tsx scripts/code-pins-verify.ts [pins file] [--no-download] [--with-deb] [--json]
// For every add-on with a package (a slot entry waiting for step 2 is skipped):
//   - the id is not one of the Microsoft-only add-ons CodeWorks never offers (MS_ONLY);
//   - the download address is Open VSX's, or for the one add-on taken from its author's release page that page
//     (AUTHOR_RELEASES); never Microsoft's Marketplace or any other host;
//   - Open VSX's record of that exact version (and platform): it exists, is not a pre-release, the namespace is verified
//     when the list says so, its own download address is the pinned one, its published sha256 is the pinned one, and its
//     licence is the listed one;
//   - the package itself is downloaded and its sha256 worked out as it streams in (nothing is written to disk);
//   - dependsOn names only add-ons listed earlier.
// With --with-deb, code-server's own .deb is downloaded and checked too (about 90 MB). Exit 1 when anything fails.
// It needs the internet, so ./scripts/check.sh does not run it; its tests (server/test/codePinsVerify.test.ts) use a local
// stand-in for Open VSX.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const OPEN_VSX = 'https://open-vsx.org';
/** The same rule as services/code/pins.ts: only this id, only this address (CodeLLDB's full package). */
export const AUTHOR_RELEASES: Readonly<Record<string, string>> = { 'vadimcn.vscode-lldb': 'https://github.com/vadimcn/codelldb/releases/download/' };
export const CODE_SERVER_RELEASES = 'https://github.com/coder/code-server/releases/download/';
/** Microsoft-only add-ons: refused whatever the list says. */
export const MS_ONLY = [
  /^ms-python\.vscode-pylance$/, /^ms-vscode\.cpptools(-.*)?$/, /^ms-dotnettools\./, /^ms-vscode-remote\./, /^ms-vsliveshare\./,
  /^github\.copilot/, /^ms-vscode\.remote-/,
];
const HEX64 = /^[0-9a-f]{64}$/;
/** The CodeWorks-built add-ons a list may carry as a slot (step 2's extension, built from this repo). */
export const SLOT_IDS: readonly string[] = ['codeworks.codeworks-editor'];
/** Download caps: an add-on as the installer's (nothing on the list comes near it); code-server's .deb is bigger. */
export const MAX_BYTES = 200 * 1024 * 1024;
export const MAX_DEB_BYTES = 800 * 1024 * 1024;

export interface PinEntry {
  id: string;
  version: string;
  platform: string | null;
  url: string;
  sha256: string;
  licence: string;
  publisherVerified: boolean;
  dependsOn: string[];
  slot?: string;
}

export interface PinsFile {
  codeServer: { version: string; deb: { url: string; sha256: string } };
  extensions: PinEntry[];
}

export interface Check { id: string; ok: boolean; problems: string[]; notes: string[] }

export interface VerifyOptions {
  /** Open VSX's base address; tests point it at a local stand-in. */
  apiBase?: string;
  /** Author release pages by id; tests point them at the local stand-in. */
  authorReleases?: Readonly<Record<string, string>>;
  fetch?: typeof fetch;
  /** false: check the records only, download nothing. */
  download?: boolean;
  withDeb?: boolean;
  /** code-server's own release page; tests point it at the local stand-in. */
  codeServerReleases?: string;
}

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

export function isMsOnly(id: string): boolean {
  const low = id.normalize('NFKC').toLowerCase();
  return MS_ONLY.some((re) => re.test(low));
}

/** Parses the file loosely (services/code/pins.ts is the strict loader); a shape this script can't use is one failure. */
export function readPins(text: string): PinsFile {
  const j: unknown = JSON.parse(text);
  if (!isObj(j) || !isObj(j.codeServer) || !isObj(j.codeServer.deb) || !Array.isArray(j.extensions)) {
    throw new Error('not a pins file: it needs "codeServer" (with "deb") and an "extensions" list');
  }
  return j as unknown as PinsFile;
}

/** The address Open VSX keeps that version's record at: /api/<namespace>/<name>[/<platform>]/<version>. */
export function recordUrl(apiBase: string, e: Pick<PinEntry, 'id' | 'version' | 'platform'>): string {
  const dot = e.id.indexOf('.');
  const enc = encodeURIComponent;
  const parts = [enc(e.id.slice(0, dot)), enc(e.id.slice(dot + 1))];
  if (e.platform) parts.push(enc(e.platform));
  parts.push(enc(e.version));
  return `${apiBase}/api/${parts.join('/')}`;
}

/** Download addresses are compared without case in the namespace part (Open VSX answers "Anthropic" for "anthropic"). */
const sameUrl = (a: string, b: string): boolean => a.toLowerCase() === b.toLowerCase();

/**
 * Whether an address is under a prefix as the server will read it: same origin, and the normalised path under the
 * prefix's path. A raw `..`, any `%2e`, a backslash or an encoded slash is refused outright, since URL parsing resolves
 * them and a plain string prefix would let `<release page>/%2e%2e/%2e%2e/elsewhere` through.
 */
export function under(url: string, prefix: string): boolean {
  if (/\.\.|%2e|%2f|%5c|\\/i.test(url)) return false;
  let u: URL, p: URL;
  try { u = new URL(url); p = new URL(prefix); } catch { return false; }
  if (u.username || u.password) return false;
  return u.origin === p.origin && u.pathname.startsWith(p.pathname.endsWith('/') ? p.pathname : `${p.pathname}/`);
}

async function sha256Of(f: typeof fetch, url: string, local: (u: string) => boolean, max = MAX_BYTES): Promise<string> {
  // Hashed as it streams in; nothing is written to disk. Redirects are followed by hand (Open VSX hands its files out from
  // its storage host, GitHub from its objects host) and the first address and every hop must be https (or the tests'
  // local stand-in): the pinned sha256 is what holds the content, whoever serves it.
  let at = url;
  for (let hop = 0; ; hop++) {
    if (hop > 5) throw new Error('too many redirects');
    if (!at.startsWith('https://') && !local(at)) throw new Error(`not an https address: ${at}`);
    const res = await f(at, { redirect: 'manual', signal: AbortSignal.timeout(300_000) });
    if (res.status >= 300 && res.status < 400) {
      await res.body?.cancel();
      const loc = res.headers.get('location');
      if (!loc) throw new Error(`redirect without an address from ${at}`);
      at = new URL(loc, at).toString();
      continue;
    }
    if (!res.ok || !res.body) { await res.body?.cancel(); throw new Error(`download answered ${res.status}`); }
    const hash = crypto.createHash('sha256');
    let n = 0;
    for await (const chunk of res.body as unknown as AsyncIterable<Uint8Array>) {
      n += chunk.length;
      if (n > max) throw new Error(`bigger than ${max} bytes`);
      hash.update(chunk);
    }
    return hash.digest('hex');
  }
}

async function getJson(f: typeof fetch, url: string): Promise<{ status: number; body: unknown }> {
  const res = await f(url, { signal: AbortSignal.timeout(30_000), headers: { accept: 'application/json' } });
  if (!res.ok) { await res.body?.cancel(); return { status: res.status, body: null }; }
  try { return { status: res.status, body: await res.json() }; } catch { return { status: res.status, body: null }; }
}

async function getText(f: typeof fetch, url: string): Promise<string | null> {
  const res = await f(url, { signal: AbortSignal.timeout(30_000) });
  if (!res.ok) { await res.body?.cancel(); return null; }
  return (await res.text()).trim();
}

const text = (v: unknown): v is string => typeof v === 'string' && v.trim().length > 0;

export async function verifyPins(pins: PinsFile, o: VerifyOptions = {}): Promise<Check[]> {
  const apiBase = (o.apiBase ?? OPEN_VSX).replace(/\/+$/, '');
  const releases = o.authorReleases ?? AUTHOR_RELEASES;
  const f = o.fetch ?? fetch;
  const download = o.download !== false;
  const checks: Check[] = [];
  // Plain http only when the tests point the script at a local stand-in (never with the real https address).
  const local = (u: string) => !apiBase.startsWith('https://') && /^http:\/\/(127\.0\.0\.1|localhost):\d+\//.test(u);
  const seen = new Set<string>();
  for (const e of pins.extensions) {
    const c: Check = { id: String(isObj(e) ? e.id : e), ok: true, problems: [], notes: [] };
    checks.push(c);
    const fail = (p: string) => { c.ok = false; c.problems.push(p); };
    try {
      await checkEntry(e, c, fail);
    } catch (err) { fail(`could not be checked: ${(err as Error).message}`); }
  }

  async function checkEntry(e: PinEntry, c: Check, fail: (p: string) => void): Promise<void> {
    if (!isObj(e) || typeof e.id !== 'string' || !/^[a-z0-9][a-z0-9_-]*\.[a-z0-9][a-z0-9._-]*$/.test(e.id)) { fail('not a valid entry (id)'); return; }
    if (seen.has(e.id)) fail('listed twice');
    for (const d of Array.isArray(e.dependsOn) ? e.dependsOn : []) if (!seen.has(d)) fail(`depends on ${String(d)}, which is not listed earlier`);
    seen.add(e.id);
    if (isMsOnly(e.id)) { fail('a Microsoft-only add-on: CodeWorks never offers it'); return; }
    // The fields the checks below read: a missing one is this entry's failure, never a crash of the whole run.
    for (const k of ['version', 'licence', 'url', 'sha256'] as const) if (typeof e[k] !== 'string') fail(`${k} must be text`);
    if (!text(e.version) || !/^[0-9A-Za-z][0-9A-Za-z._+-]*$/.test(e.version)) fail('version must be a plain version like 1.2.3');
    if (e.platform !== null && !(typeof e.platform === 'string' && /^[a-z0-9-]+$/.test(e.platform))) fail('platform must be a name like "linux-x64", or null');
    if (typeof e.publisherVerified !== 'boolean') fail('publisherVerified must be true or false');
    if (e.slot !== undefined && e.slot !== 'repo') fail('slot, when given, must be "repo"');
    if (e.slot === 'repo' && !SLOT_IDS.includes(e.id)) fail(`only ${SLOT_IDS.join(', ')} may be a slot entry`);
    if (!c.ok) return;
    if (e.slot === 'repo' && e.url === '') { c.notes.push('slot entry, nothing to download yet'); return; }
    if (!HEX64.test(e.sha256)) fail('sha256 is not 64 lower-case hex characters');

    const own = releases[e.id];
    const fromAuthor = !!own && under(e.url, own);
    const fromOpenVsx = !fromAuthor && under(e.url, `${apiBase}/`);
    if (e.slot === 'repo') {
      // A CodeWorks-built add-on (step 2): no Open VSX record; https only, the sha256 holds the content.
      c.notes.push('CodeWorks-built add-on: no Open VSX record to compare');
      if (!e.url.startsWith('https://') && !local(e.url)) { fail(`a slot entry's address must be https: ${e.url}`); return; }
    } else if (!fromOpenVsx && !fromAuthor) {
      fail(`download address is not Open VSX's${own ? ` or ${own}` : ''}: ${e.url}`);
      return;
    } else {
      // The record: for an author-release package, Open VSX's universal record of the same version stands for the
      // publisher check and the licence (the author publishes both).
      const rec = await getJson(f, recordUrl(apiBase, fromAuthor ? { ...e, platform: null } : e));
      if (rec.status !== 200 || !isObj(rec.body)) fail(`Open VSX has no record of ${e.id} ${e.version}${e.platform && !fromAuthor ? ` (${e.platform})` : ''} (answered ${rec.status})`);
      else {
        const r = rec.body;
        if (r.version !== e.version) fail(`Open VSX's record is version ${String(r.version)}, not ${e.version}`);
        if (r.preRelease === true) fail('that version is a pre-release');
        if (e.publisherVerified && r.verified !== true) fail('the list says the publisher is verified; Open VSX says it is not');
        if (!e.publisherVerified && r.verified === true) c.notes.push('Open VSX says the publisher is verified; the list says not');
        if (typeof r.license === 'string' && r.license.trim() && r.license.trim() !== e.licence) {
          // A LicenseRef- (a licence with no SPDX id, such as Anthropic's own terms) can't equal Open VSX's text.
          if (e.licence.startsWith('LicenseRef-')) c.notes.push(`licence on Open VSX is "${r.license}", the list says "${e.licence}"`);
          else fail(`licence on Open VSX is "${r.license}", the list says "${e.licence}"`);
        }
        const files = isObj(r.files) ? r.files : {};
        if (fromOpenVsx) {
          if (typeof files.download !== 'string' || !sameUrl(files.download, e.url)) fail(`Open VSX's download address is ${String(files.download)}, not the pinned one`);
          if (typeof files.sha256 === 'string' && under(files.sha256, `${apiBase}/`)) {
            const published = await getText(f, files.sha256);
            const val = published?.split(/\s+/)[0]?.toLowerCase();
            if (!val) fail('Open VSX published no sha256 for it');
            else if (val !== e.sha256) fail(`Open VSX's sha256 is ${val}, the list says ${e.sha256}`);
          } else fail('Open VSX published no sha256 for it');
        } else c.notes.push(`package from the author's release page (${own}); its sha256 is checked by download only`);
      }
    }

    if (download && c.ok) {
      try {
        const got = await sha256Of(f, e.url, local);
        if (got !== e.sha256) fail(`the downloaded file's sha256 is ${got}, the list says ${e.sha256}`);
        else c.notes.push('download matches the pinned sha256');
      } catch (err) { fail(`download failed: ${(err as Error).message}`); }
    }
  }

  if (o.withDeb) {
    const cs = isObj(pins.codeServer) ? pins.codeServer : ({} as Partial<PinsFile['codeServer']>);
    const c: Check = { id: `code-server ${String(cs.version)}`, ok: true, problems: [], notes: [] };
    checks.push(c);
    const url: unknown = cs.deb?.url;
    const sha256: unknown = cs.deb?.sha256;
    if (typeof url !== 'string' || typeof sha256 !== 'string' || !HEX64.test(sha256)) { c.ok = false; c.problems.push('codeServer.deb needs a url and a 64-hex sha256'); }
    else if (!under(url, o.codeServerReleases ?? CODE_SERVER_RELEASES)) { c.ok = false; c.problems.push(`not code-server's own release page: ${url}`); }
    else {
      try {
        const got = await sha256Of(f, url, local, MAX_DEB_BYTES);
        if (got !== sha256) { c.ok = false; c.problems.push(`the downloaded .deb's sha256 is ${got}, the list says ${sha256}`); }
        else c.notes.push('download matches the pinned sha256');
      } catch (err) { c.ok = false; c.problems.push(`download failed: ${(err as Error).message}`); }
    }
  }
  return checks;
}

export function report(checks: readonly Check[]): string {
  const lines: string[] = [];
  for (const c of checks) {
    lines.push(`${c.ok ? 'ok  ' : 'FAIL'} ${c.id}`);
    for (const p of c.problems) lines.push(`       problem: ${p}`);
    for (const n of c.notes) lines.push(`       ${n}`);
  }
  const bad = checks.filter((c) => !c.ok).length;
  lines.push(bad ? `${bad} of ${checks.length} failed.` : `All ${checks.length} checked.`);
  return lines.join('\n');
}

/** Exit code: 0 every check passed, 1 something failed, 2 the file couldn't be read as a pins file. */
export async function main(argv: string[], o: VerifyOptions = {}, log: (s: string) => void = console.log): Promise<number> {
  const flags = new Set(argv.filter((a) => a.startsWith('--')));
  const file = argv.find((a) => !a.startsWith('--')) ?? 'deploy/install/pins/code-server.json';
  let pins: PinsFile;
  try { pins = readPins(fs.readFileSync(file, 'utf8')); } catch (e) { log(`${file}: ${(e as Error).message}`); return 2; }
  const checks = await verifyPins(pins, { ...o, download: !flags.has('--no-download'), withDeb: flags.has('--with-deb') });
  log(flags.has('--json') ? JSON.stringify(checks, null, 2) : report(checks));
  return checks.every((c) => c.ok) ? 0 : 1;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  main(process.argv.slice(2)).then((code) => process.exit(code), (e: Error) => { console.error(e.message); process.exit(2); });
}
