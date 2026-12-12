import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DATA_DIR } from '../../config.js';
import { accessFile, parseAccessConfig } from '../../lib/cfAccess.js';
import { doorTestEnv, parseDoor } from '../../lib/door.js';
import { HOME_PROFILE } from '../../profile/home.js';

/**
 * Is this CodeWorks run from a source checkout (the repo, or the clean source made from it), not an installed package? A
 * checkout holds server/src beside whatever runs (src itself, or a dist built in place); the package holds only server/dist.
 * The clean source's home profile is the clean one, so the profile alone can't tell it from the package.
 */
export function isSourceCheckout(self: string = fileURLToPath(import.meta.url)): boolean {
  const server = path.resolve(path.dirname(self), '..', '..', '..');
  return fs.existsSync(path.join(server, 'src', 'features', 'share', 'here.ts'));
}

export interface HereOpts {
  /** A made-up root folder for the tests ('' on a real run). */
  root?: string;
  env?: NodeJS.ProcessEnv;
  /** Is this the packed clean package (its home profile is clean, and it is no source checkout)? */
  packed?: boolean;
  /** Is a door test copy's environment active (lib/door.ts doorTestEnv)? */
  doorTest?: (env: NodeJS.ProcessEnv) => boolean;
  /** CodeWorks' data folder, where a rented server's access.json is (default DATA_DIR). */
  dataDir?: string;
}

const READ_MAX = 1024 * 1024;
const NO_DOOR = "CodeWorks can't find this server's door settings (door.json or access.json), so it can't tell it is a clean server; Share doesn't work here.";

/** Why this server shows no good clean door, or null. */
function doorSign(root: string, dataDir: string): string | null {
  const read = (f: string): string | null => {
    try { const st = fs.lstatSync(f); if (!st.isFile() || st.size > 64 * 1024) return null; return fs.readFileSync(f, 'utf8'); } catch { return null; }
  };
  const access = () => { const t = read(accessFile(dataDir)); return t !== null && 'config' in parseAccessConfig(t); };
  const doorFile = path.join(root || '/', 'etc/codeworks/door.json');
  let st: fs.Stats | null = null;
  try { st = fs.lstatSync(doorFile); } catch (e) { if ((e as NodeJS.ErrnoException).code !== 'ENOENT') return NO_DOOR; }
  if (!st) return access() ? null : NO_DOOR;
  // Root's file on a real server; a test's made-up root is its own user's.
  if (!st.isFile() || (!root && st.uid !== 0)) return NO_DOOR;
  const text = read(doorFile);
  const d = text === null ? null : parseDoor(text);
  if (!d || !('door' in d)) return NO_DOOR;
  if (d.door.mode === 'cloudflare' && !access()) return NO_DOOR;
  return null;
}

/**
 * Is this a server where Share may make a link? Not resting on the edition setting alone: only a packed clean CodeWorks (its
 * home profile is the clean one, scripts/pack-clean.sh; never a source checkout, isSourceCheckout) running as a production service, with none of the home edition's signs
 * that deploy/install/standalone/home-check.sh looks for, and with a positive sign of a clean server's door: a good
 * /etc/codeworks/door.json owned by root (written by the standalone installer, 155-codeworks), or, with none, a good access.json in
 * CodeWorks' data folder (a rented server's Cloudflare Access settings). A cloudflare door.json needs a good access.json too (its
 * settings are there). Fails closed: a sign that can't be read counts as home.
 * Answers why not, in one line, or null.
 */
export function notHereWhy(o: HereOpts = {}): string | null {
  const root = o.root ?? '';
  const env = o.env ?? process.env;
  const packed = o.packed ?? (HOME_PROFILE.edition === 'clean' && !isSourceCheckout());
  const doorTest = o.doorTest ?? ((e) => e.CODEWORKS_DOOR_TEST === '1' || Object.keys(doorTestEnv(e)).length > 0);
  if (!packed) return 'Share works only in an installed clean CodeWorks package, never from the source folder or the home edition.';
  if (env.NODE_ENV !== 'production') return "Share works only in CodeWorks' installed service (NODE_ENV production), not in a test copy.";
  if (doorTest(env)) return 'Share never works in a door test copy.';
  const door = doorSign(root, o.dataDir ?? DATA_DIR);
  if (door) return door;
  const pem = path.join(root || '/', 'etc/codeworks/tls/codeworks.pem');
  try { fs.lstatSync(pem); return "This server has the home edition of CodeWorks' certificate, so Share never works here."; } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== 'ENOENT') return "CodeWorks can't tell whether this server runs the home edition, so Share doesn't work here.";
  }
  const sites = path.join(root || '/', 'etc/apache2/sites-enabled');
  let names: string[] = [];
  try { names = fs.readdirSync(sites); } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== 'ENOENT') return "CodeWorks can't read Apache's sites, so it can't tell whether this server runs the home edition; Share doesn't work here.";
  }
  for (const n of names) {
    const f = path.join(sites, n);
    let text: string;
    try {
      const st = fs.statSync(f);
      if (!st.isFile()) continue;
      const fd = fs.openSync(f, 'r');
      try { const b = Buffer.alloc(Math.min(st.size, READ_MAX)); fs.readSync(fd, b, 0, b.length, 0); text = b.toString('utf8'); } finally { fs.closeSync(fd); }
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === 'ENOENT') continue; // a dangling link: an Apache site that isn't there
      return `CodeWorks can't read ${f}, so it can't tell whether this server runs the home edition; Share doesn't work here.`;
    }
    if (/x-cw-device/i.test(text)) return "This server's Apache serves the home edition of CodeWorks, so Share never works here.";
  }
  return null;
}
