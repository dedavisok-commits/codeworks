import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { isClean } from '../../profile/index.js';

/**
 * The Claude Code compatibility gate's pin (the rented servers' Claude Code freeze was its first step): the one Claude Code version this
 * CodeWorks was tested with. The file shipped with CodeWorks is deploy/install/claude-code.json (home) records a newer one in the database, which wins. There is no file for a program to write: only the
 * person-checked press and CodeWorks' own automatic check, when every part passed, set it (homeFeatures/claude-bench). The same pin serves both editions:
 *  - a rented client server (home) is installed at exactly `version` with Claude Code's own updating switched off;
 *  - a clean install follows Anthropic's stable channel and only shows `version` ("tested with") and warns when its Claude
 *    Code is newer than it.
 * `expires` is a date after which the pin is stale (a pin nobody renewed must not hold servers on an old Claude Code by
 * accident): it raises an alert at home and a plain note in clean.
 */
export interface ClaudePin {
  /** Exact version, "2.1.316". */
  version: string;
  /** The day it passed (YYYY-MM-DD). */
  testedOn: string;
  /** The day the pin goes stale (YYYY-MM-DD). */
  expires: string;
  /** The Anthropic channel a clean install follows. */
  channel: 'stable' | 'latest';
  note: string;
}

export class PinError extends Error {}

const HERE = path.dirname(fileURLToPath(import.meta.url));
/** The pin that ships with CodeWorks. */
export const SHIPPED_PIN = path.resolve(HERE, '..', '..', '..', '..', 'deploy', 'install', 'claude-code.json');
/** An exact release version: three numbers. Used to build commands, so nothing else is ever accepted. */
export const VERSION_RE = /^\d{1,3}\.\d{1,3}\.\d{1,4}$/;
const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;

/** The numbers in "2.1.316 (Claude Code)" or "2.1.316", or null. */
export function versionIn(text: string | null | undefined): string | null {
  const m = /(\d{1,3})\.(\d{1,3})\.(\d{1,4})/.exec(text ?? '');
  return m ? `${m[1]}.${m[2]}.${m[3]}` : null;
}

/** -1, 0, 1 for a before, equal, after b (both exact versions). */
export function compareVersions(a: string, b: string): number {
  const x = a.split('.').map(Number), y = b.split('.').map(Number);
  for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] < y[i] ? -1 : 1;
  return 0;
}

const day = (s: string): number => Date.parse(`${s}T00:00:00Z`);

/** A pin from JSON text, every field checked. */
export function parsePin(raw: unknown, where = 'the pin'): ClaudePin {
  const bad = (m: string): never => { throw new PinError(`${where}: ${m}`); };
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return bad('it must be an object.');
  const o = raw as Record<string, unknown>;
  if (typeof o.version !== 'string' || !VERSION_RE.test(o.version)) bad('version must be an exact Claude Code version such as 2.1.316.');
  for (const k of ['testedOn', 'expires'] as const) if (typeof o[k] !== 'string' || !DAY_RE.test(o[k] as string) || Number.isNaN(day(o[k] as string))) bad(`${k} must be a day, YYYY-MM-DD.`);
  if (day(o.expires as string) <= day(o.testedOn as string)) bad('expires must be after testedOn.');
  if (o.channel !== 'stable' && o.channel !== 'latest') bad('channel must be "stable" or "latest".');
  return { version: o.version as string, testedOn: o.testedOn as string, expires: o.expires as string, channel: o.channel as 'stable' | 'latest', note: typeof o.note === 'string' ? o.note.slice(0, 600) : '' };
}

function readPin(file: string): ClaudePin {
  let raw: string;
  try { raw = fs.readFileSync(file, 'utf8'); } catch (e) { throw new PinError(`${file} can't be read: ${(e as Error).message}`); }
  let j: unknown;
  try { j = JSON.parse(raw); } catch { throw new PinError(`${file} isn't valid JSON.`); }
  return parsePin(j, file);
}

/**
 * The owner's own pin: what the person-checked route (home's "Pass this version") or the automatic check recorded in the database. That record IS the
 * pin (there is no pin file for a program running as this user to write or delete). Honest limit, the same as the switches' and
 * the Done gate's: code running as this user could also write the database.
 */
export interface PinRecord { version: string; testedOn: string; expires: string; channel: 'stable' | 'latest'; note?: string }
export const PIN_RECORD_KEY = 'compat:pin';
type RecordGetter = () => unknown;
let recordOf: RecordGetter | null = null;
/** Hands this CodeWorks' database to the pin: how the record is read. Null (a CodeWorks not yet started) means no record. */
export function bindPinRecord(get: RecordGetter | null): void { recordOf = get; }

/**
 * The pin in force: the owner's recorded one when there is one, else the shipped one. A record that is damaged is ignored and
 * reported through `problem`: whatever uses a pin (an install script, Push update, a Rent) refuses while there is a problem, so
 * nothing is installed from a pin that can't be trusted, and a damaged record can never leave a server without a version.
 * `record`: given by a test, else the bound database's.
 */
export function loadPin(shipped = SHIPPED_PIN, record?: unknown): { pin: ClaudePin; source: 'shipped' | 'owner'; problem?: string } {
  let problem: string | undefined;
  const rec = record !== undefined ? record : (() => { try { return recordOf?.() ?? null; } catch { return null; } })();
  if (rec !== null && rec !== undefined) {
    try { return { pin: parsePin(rec, 'The tested version you passed'), source: 'owner' }; } catch (e) { problem = `The tested version you passed was ignored, so nothing will be installed from it: ${(e as Error).message}`; }
  }
  return { pin: readPin(shipped), source: 'shipped', ...(problem ? { problem } : {}) };
}

/** What the press records: a good pin, whole. */
export function pinRecord(pin: ClaudePin): PinRecord {
  const p = parsePin(pin);
  return { version: p.version, testedOn: p.testedOn, expires: p.expires, channel: p.channel, note: p.note };
}

export type CompatState = 'tested' | 'newer' | 'older' | 'unknown';
export interface Compat {
  /** The Claude Code on this box, if known. */
  installed: string | null;
  tested: string;
  testedOn: string;
  expires: string;
  channel: 'stable' | 'latest';
  /** Installed against tested: 'tested' (the same), 'newer' (not tested yet), 'older', or 'unknown' (can't be asked). */
  state: CompatState;
  /** The pin's day has passed. */
  expired: boolean;
  /** Whose pin: the one CodeWorks shipped with, or the owner's own. */
  source: 'shipped' | 'owner';
  problem?: string;
}

/** The installed Claude Code against the pin. `installedText` is `claude --version`'s answer. */
export function compatOf(installedText: string | null | undefined, now = Date.now(), loaded = loadPin()): Compat {
  const installed = versionIn(installedText);
  const { pin } = loaded;
  const state: CompatState = !installed ? 'unknown' : ({ '-1': 'older', '0': 'tested', '1': 'newer' } as const)[String(compareVersions(installed, pin.version)) as '-1' | '0' | '1'];
  return {
    installed, tested: pin.version, testedOn: pin.testedOn, expires: pin.expires, channel: pin.channel, state,
    // The date's warning is the owner's (rented servers are held at the version); a clean install follows Anthropic's channel.
    expired: !isClean() && now > day(pin.expires) + 86_400_000, source: loaded.source, ...(loaded.problem ? { problem: loaded.problem } : {}),
  };
}
