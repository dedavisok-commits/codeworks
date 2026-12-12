import net from 'node:net';
import path from 'node:path';
import { DATA_DIR } from '../../config.js';
import { isOffLimitsAddress, namesOffLimits, offLimitsMessage } from './offLimits.js';
import { boxName } from '../../lib/owner.js';

/** A box id: a small letter, then small letters, digits and dashes, at most 16 in all ("local" is this server itself). */
export const BOX_ID = /^[a-z][a-z0-9-]{0,15}$/;
/** Each box's own folder, DATA_DIR/boxes/<id> (0700): Prepare box's prepared.json lives there (remote/manager.ts). */
export const BOXES_DIR = path.join(DATA_DIR, 'boxes');

/**
 * Another box on the LAN that CodeWorks can run sessions on (build contracts). Kept in
 * Settings as `boxes`, changed only through PUT /api/boxes (routes/boxes.ts), which runs every list through
 * validateBoxes() first. Nothing here connects anywhere: connecting is a later step (remote/ssh.ts).
 */
export interface Box {
  /** Short name used in session names (cw-<id>-<project>-<n>) and project names (<id>:<name>). */
  id: string;
  /** The name the owner sees in CodeWorks. */
  label: string;
  /** IP address or host name. */
  address: string;
  /** The account CodeWorks signs in as on the box: a normal user, never root. */
  user: string;
  sshPort: number;
  /** Absolute folders on the box that hold its projects. */
  projectRoots: string[];
  /** The box has the `snap` rollback command (shown as an option before risky work there). */
  hasSnap: boolean;
}

export const BOX_DEFAULTS = { sshPort: 22, hasSnap: false } as const;

/**
 * Settings' saved box list as it is used. A list saved before the one-way revision (2026-10-14) still has each box's
 * reportPort; it loads as it was, without that one dead field, and nothing reads it again. Every other field is kept as
 * saved, so a field added to Box later is never silently dropped on load.
 */
export function savedBoxes(list: unknown): Box[] {
  if (!Array.isArray(list)) return [];
  return list.filter((b): b is Box => !!b && typeof b === 'object' && !Array.isArray(b)).map((b) => {
    const copy: Partial<Box> & { reportPort?: unknown } = { ...b };
    delete copy.reportPort;
    return copy as Box;
  });
}

/** More than anyone would set up by hand; keeps a bad request from building a huge list. */
export const MAX_BOXES = 32;

/** A normal Linux account name (what adduser takes by default). */
const USER_NAME = /^[a-z_][a-z0-9_-]{0,31}$/;
/** One part of a host name: letters, digits and dashes, never starting or ending with a dash. */
const HOST_LABEL = /^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$/i;
/** Tabs, new lines and other control characters: never part of anything shown or sent to ssh. */
const CONTROL = /[\u0000-\u001f\u007f]/;

export type BoxCheck = { ok: true; boxes: Box[] } | { ok: false; error: string };

/**
 * Check a box list as sent by Settings and return it cleaned (trimmed, defaults filled in, folders normalised), or the
 * first problem in plain words. Every address is checked against the list of boxes CodeWorks never connects to (remote/
 * offLimits.ts), by name and by what it resolves to; `lookup` lets the tests answer that without DNS.
 */
export async function validateBoxes(list: unknown, o: { lookup?: (host: string) => Promise<string[]> } = {}): Promise<BoxCheck> {
  if (!Array.isArray(list)) return { ok: false, error: 'The box list must be a list' };
  if (list.length > MAX_BOXES) return { ok: false, error: `At most ${MAX_BOXES} boxes` };
  const out: Box[] = [];
  const ids = new Set<string>();
  for (const [i, raw] of list.entries()) {
    const r = checkOne(raw, i + 1);
    if (typeof r === 'string') return { ok: false, error: r };
    if (ids.has(r.id)) return { ok: false, error: `Two boxes have the box id "${r.id}": each box needs its own` };
    ids.add(r.id);
    out.push(r);
  }
  // After the shape checks, so a bad entry is reported without a lookup; each address once, one after another.
  for (const b of out) {
    if (await isOffLimitsAddress(b.address, o.lookup)) return { ok: false, error: offLimitsMessage() };
  }
  return { ok: true, boxes: out };
}

/** One entry: the cleaned box, or what is wrong with it. `n` is its place in the list, for the message. */
function checkOne(raw: unknown, n: number): Box | string {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return `Box ${n} is not a box`;
  const b = raw as Record<string, unknown>;
  const str = (v: unknown) => (typeof v === 'string' ? v.trim() : '');

  const label = str(b.label);
  const name = label ? `"${label}"` : `Box ${n}`;
  if (!label) return `Box ${n} needs a name`;
  if (label.length > 60 || CONTROL.test(label)) return `The name of ${name} must be one line of at most 60 characters`;

  const id = str(b.id);
  if (!BOX_ID.test(id)) return `The box id of ${name} must start with a small letter and have only small letters, digits and dashes (at most 16), like "lamp2"`;
  if (id === 'local') return `The box id "local" is kept for ${boxName()} itself: pick another for ${name}`;

  const address = str(b.address);
  if (!address) return `${name} needs an address (an IP address or a host name)`;
  if (!isAddress(address)) return `The address of ${name} must be an IP address or a host name, with no spaces or other characters`;

  const user = str(b.user);
  if (!USER_NAME.test(user)) return `The user of ${name} must be a normal account name: small letters, digits, _ and -, starting with a letter`;
  if (user === 'root') return `${name} can't use root: pick a normal account on that box`;

  // The off-limits server must not be named anywhere in the entry, not only in its address.
  if ([label, id, user].some(namesOffLimits)) return offLimitsMessage();

  const sshPort = port(b.sshPort, BOX_DEFAULTS.sshPort, 1);
  if (sshPort === null) return `The SSH port of ${name} must be a whole number from 1 to 65535`;
  // A reportPort sent by an older page is ignored: boxes no longer report to CodeWorks (one-way revision).

  if (!Array.isArray(b.projectRoots)) return `${name} needs at least one project folder`;
  const roots: string[] = [];
  for (const v of b.projectRoots) {
    const r = root(v);
    if (typeof r !== 'string') return `${name}: ${r.error}`;
    if (!roots.includes(r)) roots.push(r);
  }
  if (!roots.length) return `${name} needs at least one project folder`;

  if (b.hasSnap !== undefined && typeof b.hasSnap !== 'boolean') return `"Has snap" of ${name} must be yes or no`;
  const hasSnap = b.hasSnap ?? BOX_DEFAULTS.hasSnap;

  return { id, label, address, user, sshPort, projectRoots: roots, hasSnap };
}

/**
 * An IP address, or a host name made of letters, digits, dots and dashes. Nothing ssh could read as an option (a leading
 * dash) or a shell could act on (spaces, quotes, $, ;, @ and the rest).
 */
function isAddress(a: string): boolean {
  if (net.isIP(a)) return true;
  const host = a.replace(/\.$/, '');
  return host.length > 0 && host.length <= 253 && host.split('.').every((l) => HOST_LABEL.test(l));
}

/** A port: missing means the default; otherwise a whole number from `min` to 65535, or null when it isn't one. */
function port(v: unknown, def: number, min: number): number | null {
  if (v === undefined || v === null || v === '') return def;
  return typeof v === 'number' && Number.isInteger(v) && v >= min && v <= 65535 ? v : null;
}

/** A project folder on the box: absolute, no "..", written the plain way (no doubled or trailing slashes), not / itself. */
function root(v: unknown): string | { error: string } {
  const r = typeof v === 'string' ? v.trim() : '';
  if (!r) return { error: 'a project folder is empty' };
  if (!r.startsWith('/')) return { error: `the project folder "${r}" must be a full path starting with /, like /home/user/projects` };
  if (CONTROL.test(r)) return { error: 'a project folder has a tab, new line or other control character in it' };
  if (/(^|\/)\.\.(\/|$)/.test(r)) return { error: `the project folder "${r}" can't contain ".."` };
  const norm = path.posix.normalize(r).replace(/\/+$/, '');
  if (!norm) return { error: 'a project folder can\'t be / itself: pick the folder that holds the projects' };
  return norm;
}
