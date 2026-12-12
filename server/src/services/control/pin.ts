import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { DATA_DIR } from '../../config.js';
import { profile } from '../../profile/index.js';

/**
 * Does the OpenClaw gateway's TLS certificate match the one a phone pins? The profile records only its first
 * and last 3 bytes (profile().openclaw.phonePin; none: no pin is checked, and every answer says so with matches null).
 * The first time the gateway's certificate matches those, its full SHA-256 fingerprint is recorded
 * (~/.codeworks/openclaw-pin.json); from then on every byte has to match.
 */

/** The 3+3 bytes the phone's pin starts and ends with, or null when this server checks no pin. */
export const pinParts = (): { prefix: string; suffix: string } | null => profile().openclaw.phonePin;
const FP_RE = /^(?:[0-9A-F]{2}:){31}[0-9A-F]{2}$/;
export const defaultPinFile = () => path.join(DATA_DIR, 'openclaw-pin.json');

export interface PinRecord { fingerprint: string; recordedAt: number }
export interface PinCheck {
  /** null when there is no fingerprint to check (the gateway didn't answer over TLS). */
  matches: boolean | null;
  /** true: compared with the full recorded fingerprint; false: only the 3+3 bytes from the notes. */
  full: boolean;
  recordedAt: number | null;
  /** The full fingerprint the phone's pin is checked against, once recorded. */
  pinned: string | null;
}

const norm = (fp: string) => fp.trim().toUpperCase();

export function readPin(file = defaultPinFile()): PinRecord | null {
  try {
    const st = fs.lstatSync(file);
    if (!st.isFile() || st.size > 4096) return null;
    const r = JSON.parse(fs.readFileSync(file, 'utf8')) as Partial<PinRecord>;
    return typeof r.fingerprint === 'string' && FP_RE.test(norm(r.fingerprint)) && typeof r.recordedAt === 'number' ? { fingerprint: norm(r.fingerprint), recordedAt: r.recordedAt } : null;
  } catch { return null; }
}

/** Check a fingerprint against the pin, recording the full fingerprint the first time it matches the 3+3 bytes. */
export function checkPin(fp: string | null | undefined, o: { file?: string; now?: () => number } = {}): PinCheck {
  const parts = pinParts();
  if (!parts) return { matches: null, full: false, recordedAt: null, pinned: null };
  const file = o.file ?? defaultPinFile();
  const rec = readPin(file);
  if (!fp) return { matches: null, full: !!rec, recordedAt: rec?.recordedAt ?? null, pinned: rec?.fingerprint ?? null };
  if (!FP_RE.test(norm(fp))) return { matches: false, full: !!rec, recordedAt: rec?.recordedAt ?? null, pinned: rec?.fingerprint ?? null }; // not a SHA-256 fingerprint
  const f = norm(fp);
  if (rec) return { matches: f === rec.fingerprint, full: true, recordedAt: rec.recordedAt, pinned: rec.fingerprint };
  if (!(f.startsWith(parts.prefix) && f.endsWith(parts.suffix))) return { matches: false, full: false, recordedAt: null, pinned: null };
  const recordedAt = (o.now ?? Date.now)();
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
    const tmp = `${file}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify({ fingerprint: f, recordedAt }, null, 2) + '\n', { mode: 0o600 });
    fs.renameSync(tmp, file);
  } catch {
    return { matches: true, full: false, recordedAt: null, pinned: null }; // couldn't record: still the 3+3 check
  }
  return { matches: true, full: true, recordedAt, pinned: f };
}
