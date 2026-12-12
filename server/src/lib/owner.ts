import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DATA_DIR } from '../config.js';
import { isHome, ownerFile, ownerName, profile } from '../profile/index.js';

/** The owner's name for wording (profile/index.ts ownerName): "the owner" at home, the name typed at setup on a clean server. */
export function owner(): string { return ownerName(DATA_DIR); }

/** The owner's name as a regular-expression piece (the name is typed at setup, so it is escaped). */
export function ownerPattern(): string { return owner().replace(/[.*+?^${}()|[\]\\]/g, '\\$&'); }

/** "Alex's" / "Chris'" / "the owner's". */
export function ownerPossessive(): string { const n = owner(); return n.endsWith('s') ? `${n}'` : `${n}'s`; }

/** The owner's full name where rules text wants one ("the owner"); the first name when none is set. */
export function ownerFull(): string { return profile().ownerFullName ?? owner(); }

/** This server's name in wording, from the profile (profile().boxName): the box's own name at home, "this server" on a clean one. */
export function boxName(): string { return profile().boxName; }

/**
 * At home, keep DATA_DIR/owner.json saying the profile's name, so the bridge mod (which runs inside Claude Code and reads
 * that file) words its messages the same way. On a clean server setup writes the file.
 */
export function syncOwnerFile(): void {
  if (!isHome()) return;
  const name = profile().ownerName;
  if (!name) return;
  const file = ownerFile(DATA_DIR);
  const want = JSON.stringify({ name, stopDirs: stopDirs() }) + '\n';
  try { if (fs.readFileSync(file, 'utf8') === want) return; } catch { /* missing or unreadable: write it */ }
  try { fs.writeFileSync(file, want, { mode: 0o600 }); } catch { /* the mod falls back to "the owner" */ }
}

/**
 * The folders above the projects outside the home folder (a project root and its parents, never "/"): the mod's search for a
 * project's style guide never goes up into them, since a guide there would apply to every project at once.
 */
function stopDirs(): string[] {
  const home = os.homedir();
  const out = new Set<string>();
  for (const root of profile().projectRoots) {
    if (!path.isAbsolute(root) || root === home || root.startsWith(home + path.sep)) continue;
    for (let d = path.resolve(root); d !== path.dirname(d); d = path.dirname(d)) out.add(d);
  }
  return [...out];
}
