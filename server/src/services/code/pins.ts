import fs from 'node:fs';
import path from 'node:path';
import { pinsPath } from './settings.js';

/**
 * The pins file: code-server's pinned version and CodeWorks' checked, version-pinned list of
 * add-ons. One file for everything that reads it (this server, the install tool, the client-server install script).
 * loadPins checks every field and says in plain words what is wrong, because a bad list must never be half-used.
 *
 * The file is deploy/install/pins/code-server.json: the install steps' pinned downloads each have a file in that folder
 * and code-server's, which also holds the add-on list, is one of them.
 * pinnedDownloads() reads them all in the one flat shape (name, version, url, sha256, licence, copyright, home).
 */

export interface PinnedExtension {
  /** "publisher.name", lower-case as Open VSX lists it. */
  id: string;
  name: string;
  /** One plain sentence: what it gives a coder. */
  what: string;
  version: string;
  /** Open VSX target platform ("linux-x64"), or null for a universal package. */
  platform: string | null;
  /** Exact Open VSX download URL of that package. */
  url: string;
  /** Of that package; the download is checked against it. */
  sha256: string;
  licence: string;
  publisher: string;
  publisherVerified: boolean;
  /** Installed by the install tool; false = listed, the user presses Install. */
  preinstall: boolean;
  /** Ids from this same list, installed first. */
  dependsOn: string[];
  checked: { on: string; notes: string };
  /** A CodeWorks-built add-on: its url and sha256 stay empty, the Code window's list never shows it, and the installer takes it from the CodeWorks package. */
  slot?: 'repo';
}

export interface Pins {
  codeServer: {
    version: string;
    deb: { url: string; sha256: string };
    licence: string;
    copyright: string;
    home: string;
  };
  extensions: PinnedExtension[];
}

export class PinsError extends Error {}

const HEX64 = /^[0-9a-f]{64}$/;
/** "publisher.name": the publisher has no dot, the name may. */
export const EXT_ID_RE = /^[a-z0-9][a-z0-9_-]*\.[a-z0-9][a-z0-9._-]*$/;
const OPEN_VSX = 'https://open-vsx.org/';
/**
 * The one add-on taken from its author's own release page instead of Open VSX (decision of 2026-10-30):
 * Open VSX has only CodeLLDB's 94 KB stub, which downloads the real linux-x64 package from this same page at its first
 * start with no checksum. Pinning that package here, with its sha256, is the same author's same version, checked, and
 * nothing is downloaded at run time. Only this id, only this address.
 */
export const AUTHOR_RELEASES: Readonly<Record<string, string>> = { 'vadimcn.vscode-lldb': 'https://github.com/vadimcn/codelldb/releases/download/' };
/** Plainly under that page: no way back up (`..`, an encoded dot or slash) and nothing after the file's name. */
const underPage = (url: string, page: string): boolean => url.startsWith(page) && !/%|\.\.|\\|[?#]/.test(url.slice(page.length));
const VERSION_RE = /^[0-9A-Za-z][0-9A-Za-z._+-]*$/;

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const text = (v: unknown): v is string => typeof v === 'string' && v.trim().length > 0;

/** Whether a listed entry has something to download (a slot entry has nothing until step 2 fills it). */
export const hasPackage = (e: PinnedExtension): boolean => e.url !== '';

export function loadPins(file: string = pinsPath()): Pins {
  let raw: string;
  try { raw = fs.readFileSync(file, 'utf8'); } catch (e) {
    throw new PinsError(`The add-on list (${file}) can't be read: ${(e as Error).message}`);
  }
  let j: unknown;
  try { j = JSON.parse(raw); } catch {
    throw new PinsError(`The add-on list (${file}) is not valid JSON.`);
  }
  const bad = (what: string): never => { throw new PinsError(`The add-on list (${file}) has a problem: ${what}`); };
  if (!isObj(j)) return bad('it must be an object with "codeServer" and "extensions".');

  const cs = j.codeServer;
  if (!isObj(cs)) return bad('"codeServer" is missing.');
  for (const k of ['version', 'licence', 'copyright', 'home']) if (!text(cs[k])) bad(`codeServer.${k} must be some text.`);
  const deb = cs.deb;
  if (!isObj(deb)) return bad('codeServer.deb is missing.');
  if (!text(deb.url) || !deb.url.startsWith('https://')) bad('codeServer.deb.url must start with https://.');
  if (typeof deb.sha256 !== 'string' || !HEX64.test(deb.sha256)) bad('codeServer.deb.sha256 must be 64 hex characters (lower-case).');

  if (!Array.isArray(j.extensions)) return bad('"extensions" must be a list.');
  const seen = new Set<string>();
  const out: PinnedExtension[] = [];
  j.extensions.forEach((e: unknown, i: number) => {
    if (!isObj(e)) return bad(`entry ${i + 1} is not an object.`);
    const at = (what: string): never => bad(`entry ${i + 1} (${typeof e.id === 'string' ? e.id : 'no id'}): ${what}`);
    if (typeof e.id !== 'string' || !EXT_ID_RE.test(e.id)) at('id must be "publisher.name" in lower-case letters, digits, dashes and underscores.');
    const id = e.id as string;
    if (seen.has(id)) at('this id is listed twice.');
    for (const k of ['name', 'what', 'version', 'licence', 'publisher']) if (!text(e[k])) at(`${k} must be some text.`);
    if (!VERSION_RE.test(String(e.version))) at('version may hold only letters, digits, and . _ + - (it becomes part of a file name).');
    if (e.platform !== null && !text(e.platform)) at('platform must be a name like "linux-x64", or null for a universal package.');
    for (const k of ['publisherVerified', 'preinstall']) if (typeof e[k] !== 'boolean') at(`${k} must be true or false.`);
    if (e.slot !== undefined && e.slot !== 'repo') at('slot, when given, must be "repo".');
    const slot = e.slot === 'repo';
    if (typeof e.url !== 'string' || typeof e.sha256 !== 'string') at('url and sha256 must be text (empty only for a slot entry).');
    const url = e.url as string;
    const sha = e.sha256 as string;
    if (slot && url === '' && sha === '') {
      // Waiting for step 2 to fill them in.
    } else {
      const own = AUTHOR_RELEASES[String(e.id)];
      const okUrl = slot ? url.startsWith('https://') : url.startsWith(OPEN_VSX) || (!!own && underPage(url, own));
      if (!okUrl) at(slot ? 'url must start with https://.' : `url must start with ${OPEN_VSX}${own ? ` (or ${own})` : ''}.`);
      if (!HEX64.test(sha)) at('sha256 must be 64 hex characters (lower-case).');
    }
    if (!Array.isArray(e.dependsOn) || e.dependsOn.some((d: unknown) => typeof d !== 'string')) at('dependsOn must be a list of ids.');
    for (const d of e.dependsOn as string[]) if (!seen.has(d)) at(`it depends on "${d}", which must be listed earlier in the list.`);
    const c = e.checked;
    if (!isObj(c) || !text(c.on) || !text(c.notes)) at('checked must hold the date ("on") and the review result ("notes").');
    seen.add(id);
    const checked = e.checked as { on: string; notes: string };
    out.push({
      id, name: e.name as string, what: e.what as string, version: e.version as string, platform: e.platform as string | null,
      url, sha256: sha, licence: e.licence as string, publisher: e.publisher as string, publisherVerified: e.publisherVerified as boolean,
      preinstall: e.preinstall as boolean, dependsOn: [...(e.dependsOn as string[])], checked: { on: checked.on, notes: checked.notes },
      ...(slot ? { slot: 'repo' as const } : {}),
    });
  });
  return {
    codeServer: { version: cs.version as string, deb: { url: deb.url as string, sha256: deb.sha256 as string }, licence: cs.licence as string, copyright: cs.copyright as string, home: cs.home as string },
    extensions: out,
  };
}

/** One pinned download, as every pin file in deploy/install/pins/ can be read. */
export interface PinnedDownload {
  /** The file's name without .json. */
  name: string;
  version: string;
  url: string;
  sha256: string;
  licence: string;
  copyright: string;
  home: string;
}

/** Where the pin files are: the folder holding the pins file loadPins reads by default. */
export const pinsFolder = (file: string = pinsPath()): string => path.dirname(file);

/**
 * Every pinned download in a folder of pin files, A to Z by file name. A file is either flat (version, url, sha256, licence,
 * copyright, home) or code-server's own shape (loadPins reads and checks that one in full). Anything else is a PinsError.
 */
export function pinnedDownloads(dir: string = pinsFolder()): PinnedDownload[] {
  let names: string[];
  try { names = fs.readdirSync(dir).filter((n) => n.endsWith('.json')).sort(); } catch (e) {
    throw new PinsError(`The pinned downloads folder (${dir}) can't be read: ${(e as Error).message}`);
  }
  return names.map((file) => {
    const name = file.slice(0, -'.json'.length);
    const full = path.join(dir, file);
    let j: unknown;
    try { j = JSON.parse(fs.readFileSync(full, 'utf8')); } catch { throw new PinsError(`The pinned download ${full} can't be read as JSON.`); }
    const bad = (what: string): never => { throw new PinsError(`The pinned download ${full} has a problem: ${what}`); };
    if (!isObj(j)) return bad('it must be an object.');
    if (isObj(j.codeServer)) {
      const cs = loadPins(full).codeServer;
      return { name, version: cs.version, url: cs.deb.url, sha256: cs.deb.sha256, licence: cs.licence, copyright: cs.copyright, home: cs.home };
    }
    for (const k of ['version', 'licence', 'copyright', 'home']) if (!text(j[k])) bad(`${k} must be some text.`);
    if (!text(j.url) || !j.url.startsWith('https://')) bad('url must start with https://.');
    if (typeof j.sha256 !== 'string' || !HEX64.test(j.sha256)) bad('sha256 must be 64 hex characters (lower-case).');
    return { name, version: j.version as string, url: j.url as string, sha256: j.sha256 as string, licence: j.licence as string, copyright: j.copyright as string, home: j.home as string };
  });
}
