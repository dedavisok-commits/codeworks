import fs from 'node:fs';
import path from 'node:path';
import { HOME_PROFILE } from './home.js';
import { CLEAN_PROFILE } from './clean.js';
import type { Edition, Profile } from './types.js';

export type { Edition, Profile } from './types.js';

/**
 * Which edition this CodeWorks is. The clean package's home.js is clean.js
 * (scripts/pack-clean.sh), so a packed copy is always clean. CODEWORKS_EDITION=clean runs the clean edition from the
 * repo (tests, a test copy); nothing turns a clean package back into the home edition.
 *
 * Fails closed: a clean server that somehow ran as the home edition would still sign nobody in, since the home edition's
 * sign-in needs Apache's device stamp, which a clean server's Apache never sets.
 */
let current: Edition = process.env.CODEWORKS_EDITION === 'clean' || HOME_PROFILE.edition === 'clean' ? 'clean' : 'home';

export function edition(): Edition { return current; }
export function isClean(): boolean { return current === 'clean'; }
export function isHome(): boolean { return current === 'home'; }
export function profile(): Profile { return current === 'clean' ? CLEAN_PROFILE : HOME_PROFILE; }

/** Tests only: run as the other edition. Returns the function that puts it back. */
export function setEditionForTests(e: Edition): () => void {
  if (!process.env.VITEST) throw new Error('setEditionForTests is for tests only');
  const before = current;
  current = e;
  return () => { current = before; };
}

/**
 * The owner's name in wording. Home: the profile's. Clean: the first name typed at setup (DATA_DIR/owner.json, written by
 * setup and read again when it changes), else "the owner". The bridge mod reads the same owner.json.
 */
let cache: { file: string; mtime: number; name: string | null } | null = null;
export function ownerFile(dataDir: string): string { return path.join(dataDir, 'owner.json'); }
export function ownerName(dataDir: string): string {
  return knownOwnerName(dataDir) ?? 'the owner';
}
/** The owner's name when there is one (the profile's, or the one typed at setup), else null. */
export function knownOwnerName(dataDir: string): string | null {
  const fixed = profile().ownerName;
  if (fixed) return fixed;
  const file = ownerFile(dataDir);
  try {
    const st = fs.statSync(file);
    if (!cache || cache.file !== file || cache.mtime !== st.mtimeMs) {
      const j = JSON.parse(fs.readFileSync(file, 'utf8')) as { name?: unknown };
      const n = typeof j.name === 'string' ? j.name.trim().slice(0, 60) : '';
      cache = { file, mtime: st.mtimeMs, name: n || null };
    }
    return cache.name;
  } catch { return null; }
}
