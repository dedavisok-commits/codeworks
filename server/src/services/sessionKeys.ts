import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { KV } from '../lib/db.js';
import { safeEqual } from '../lib/auth.js';
import { PORT } from '../config.js';
import { DEFAULT_PORT, KEY_FILE_ENV } from './hookInstaller.js';

/**
 * Each CodeWorks session's own key. Before this, every session on
 * this box shared one hook key, so a process holding it could name another running session and file data into another
 * project. Now every pane CodeWorks starts on this box gets a random key of its own, tied to the pane's tmux name:
 *
 * - The key lives in one file only, `<dir>/<random>.key` (0600, "Authorization: Bearer <key>", the same shape as the shared
 *   hook-auth-header), whose path reaches the pane as CODEWORKS_KEY_FILE. The hooks' curl sends it with `-H @file` and the
 *   bridge mod reads it, so the key itself is never in an argv (ps), an environment, a log or a reply.
 * - CodeWorks keeps only its SHA-256 (kv 'sessionKeys'), and the file's name, so a CodeWorks restart keeps live panes'
 *   keys good. The key is 32 random bytes: a plain hash is enough (nothing to guess).
 * - A key dies with its pane: `sweep` (each reconcile) drops the key of every pane that is gone or whose program ended, and
 *   a new start under the same name replaces the old key at once.
 *
 * The compatibility period (`legacy`): panes that already ran when this version first started hold only the shared key.
 * They keep being let in with it until their pane ends or COMPAT_MS after that first start, whichever comes first.
 *
 * What a key can't do: every session runs as the same Linux user, so a process that sets out to read another pane's key
 * file (or another process's memory) still can. A key stops a session from merely naming another one.
 */

/**
 * The environment variable a pane gets its key file's path in. Claude Code's hooks (installed for port DEFAULT_PORT) and
 * the bridge mod (its BASE) reach only the CodeWorks on that port, and they send the file named by CODEWORKS_KEY_FILE.
 * A copy on another port (a test copy) names it CODEWORKS_COPY_KEY_FILE instead: its panes' hooks and bridge then go on
 * reporting to the CodeWorks on that port as before (the shared key, a session no pane there runs), and never send it a
 * key it has never seen. The copy's own routes still take that key (the e2e kits read it from the pane's environment).
 */
export const PANE_KEY_ENV = PORT === DEFAULT_PORT ? KEY_FILE_ENV : 'CODEWORKS_COPY_KEY_FILE';
/**
 * The environment a pane gets for its key: its own file under PANE_KEY_ENV, and, in a copy, CODEWORKS_KEY_FILE blanked. A
 * copy started from inside a CodeWorks session inherits that session's CODEWORKS_KEY_FILE, and its tmux server passes it
 * on to every pane it makes; blank, the hooks (`${CODEWORKS_KEY_FILE:-...}`), the bridge mod and the session guard all
 * take it as unset, so the copy's panes never speak with the key of the session that started the copy.
 */
export function paneKeyEnv(file: string): Record<string, string> {
  return PANE_KEY_ENV === KEY_FILE_ENV ? { [KEY_FILE_ENV]: file } : { [PANE_KEY_ENV]: file, [KEY_FILE_ENV]: '' };
}
/**
 * Whether this CodeWorks owns its key folder: the one on port DEFAULT_PORT, or one with a data folder of its own. Only
 * then does a sweep delete key files no record names; a copy run by hand on another port without its own data folder
 * would otherwise delete the live CodeWorks' files from out-of-date records.
 */
const OWNS_KEY_DIR = PORT === DEFAULT_PORT || !!process.env.CODEWORKS_DATA_DIR;

/** How long panes that were running before this version keep using the shared key (7 days). */
export const COMPAT_MS = 7 * 24 * 3600_000;
/**
 * How long a key that just died is still recognised, so the last hook of a Claude that was closed or restarted (sent as
 * it exits, with the key it read a moment before) is turned away quietly instead of counting as a refused call.
 */
export const ENDED_GRACE_MS = 60_000;

interface KeyRecord { hash: string; file: string; at: number }
interface CompatState { since: number; panes: string[] }

const sha = (s: string) => crypto.createHash('sha256').update(s).digest('hex');
const FILE_RE = /^[0-9a-f]{32}\.key$/;

export class SessionKeys {
  private records: Record<string, KeyRecord>;
  private compat: CompatState;
  /** Hashes of keys that died in the last ENDED_GRACE_MS, with when they did (memory only). */
  private ended = new Map<string, number>();

  constructor(
    private kv: KV,
    /** Where the key files go (DATA_DIR/session-keys; tests use their own data folder). */
    public readonly dir: string,
    private now: () => number = Date.now,
  ) {
    const r = kv.get<unknown>('sessionKeys', {});
    this.records = {};
    if (r && typeof r === 'object' && !Array.isArray(r)) {
      for (const [name, rec] of Object.entries(r as Record<string, Partial<KeyRecord>>)) {
        if (rec && typeof rec.hash === 'string' && /^[0-9a-f]{64}$/.test(rec.hash) && typeof rec.file === 'string' && FILE_RE.test(rec.file) && typeof rec.at === 'number') this.records[name] = { hash: rec.hash, file: rec.file, at: rec.at };
      }
    }
    const c = kv.get<unknown>('sessionKeysCompat', null) as Partial<CompatState> | null;
    this.compat = c && typeof c.since === 'number' && Array.isArray(c.panes) ? { since: c.since, panes: c.panes.filter((p): p is string => typeof p === 'string') } : { since: 0, panes: [] };
  }

  /**
   * The first start of a CodeWorks with session keys: the panes running now (on this box) without a key of their own are
   * the ones the compatibility period covers. Later starts add none: every pane started since has its own key.
   */
  beginCompat(runningPanes: string[]): void {
    if (this.compat.since) return;
    this.compat = { since: this.now(), panes: runningPanes.filter((n) => !this.records[n]) };
    this.kv.set('sessionKeysCompat', this.compat);
  }

  /** True while this pane may still use the shared key: it ran before session keys came, and the period isn't over. */
  isLegacy(pane: string): boolean {
    return !!this.compat.since && this.now() - this.compat.since < COMPAT_MS && this.compat.panes.includes(pane) && !this.records[pane];
  }

  /** When the compatibility period ends (ms), or null when it never began. */
  compatEnds(): number | null { return this.compat.since ? this.compat.since + COMPAT_MS : null; }

  /**
   * A new key for this pane. Returns the key file's path, for the pane's environment (the key itself is never returned),
   * and `settle`, which the start calls once tmux has answered: started, the new key stays and any key the name had before
   * dies; not started (tmux refused, the name was taken after all), the new key goes and the name's earlier key, if any,
   * is put back, so a start that lost a race never takes the key of the pane that won it.
   */
  issue(pane: string): { file: string; settle(started: boolean): void } {
    fs.mkdirSync(this.dir, { recursive: true, mode: 0o700 });
    try { fs.chmodSync(this.dir, 0o700); } catch { /* not ours to change: the files are 0600 anyway */ }
    const key = crypto.randomBytes(32).toString('base64url');
    const file = `${crypto.randomBytes(16).toString('hex')}.key`;
    const full = path.join(this.dir, file);
    // 'wx': a new file, never through a link someone left at that name.
    fs.writeFileSync(full, `Authorization: Bearer ${key}\n`, { mode: 0o600, flag: 'wx' });
    const old = this.records[pane];
    const mine: KeyRecord = { hash: sha(key), file, at: this.now() };
    this.records[pane] = mine;
    this.save();
    let settled = false;
    return {
      file: full,
      settle: (started: boolean) => {
        if (settled) return;
        settled = true;
        if (started) {
          if (old) { this.ended.set(old.hash, this.now()); this.unlink(old.file); }
          this.dropLegacy(pane);
          return;
        }
        if (this.records[pane] === mine) {
          if (old) this.records[pane] = old; else delete this.records[pane];
          this.save();
        }
        this.unlink(file);
      },
    };
  }

  /** The pane this key was issued to, or null. */
  paneOf(key: string): string | null {
    if (!key) return null;
    const h = sha(key);
    let found: string | null = null;
    // Every record is compared, timing-safe, so how long this takes says nothing about which one matched.
    for (const [name, rec] of Object.entries(this.records)) if (safeEqual(rec.hash, h)) found = name;
    return found;
  }

  /** True when this key died in the last ENDED_GRACE_MS (its pane was closed, restarted or ended). */
  justEnded(key: string): boolean {
    if (!key) return false;
    const h = sha(key);
    const now = this.now();
    let hit = false;
    for (const [k, at] of this.ended) {
      if (now - at >= ENDED_GRACE_MS) { this.ended.delete(k); continue; }
      if (safeEqual(k, h)) hit = true;
    }
    return hit;
  }

  /** True when this pane has a key of its own. */
  has(pane: string): boolean { return !!this.records[pane]; }

  /** The pane's key file path, or null (for tests and the launch only; never shown). */
  fileOf(pane: string): string | null { const r = this.records[pane]; return r ? path.join(this.dir, r.file) : null; }

  /** Drop this pane's key now (its session ended or was closed). */
  revoke(pane: string): void {
    const rec = this.records[pane];
    if (rec) { delete this.records[pane]; this.save(); this.ended.set(rec.hash, this.now()); this.unlink(rec.file); }
    this.dropLegacy(pane);
  }

  /**
   * Keys of panes that are gone: `live` holds the names whose pane may still run, as reconcile decided at the list it took
   * at `listedAt` (a pane listed and running, one still mapped after a single miss, one that may yet be linked back, one
   * starting now): a pane that tmux merely left out of one list keeps its key. A key issued after that list was taken is
   * left alone too. Key files no record names (left by a crash between writing one and saving) go.
   */
  sweep(live: Set<string>, listedAt: number): void {
    let changed = false;
    for (const [name, rec] of Object.entries(this.records)) {
      if (live.has(name) || rec.at >= listedAt) continue;
      delete this.records[name];
      this.ended.set(rec.hash, this.now());
      this.unlink(rec.file);
      changed = true;
    }
    if (changed) this.save();
    const before = this.compat.panes.length;
    if (this.compat.since) this.compat.panes = this.compat.panes.filter((n) => live.has(n));
    if (this.compat.panes.length !== before) this.kv.set('sessionKeysCompat', this.compat);
    if (!OWNS_KEY_DIR) return;
    let files: string[];
    try { files = fs.readdirSync(this.dir); } catch { return; }
    const named = new Set(Object.values(this.records).map((r) => r.file));
    for (const f of files) {
      if (!FILE_RE.test(f) || named.has(f)) continue;
      try { if (fs.statSync(path.join(this.dir, f)).mtimeMs < listedAt) this.unlink(f); } catch { /* gone already */ }
    }
  }

  private dropLegacy(pane: string) {
    if (!this.compat.panes.includes(pane)) return;
    this.compat.panes = this.compat.panes.filter((n) => n !== pane);
    this.kv.set('sessionKeysCompat', this.compat);
  }

  private unlink(file: string) {
    if (!FILE_RE.test(file)) return;
    try { fs.unlinkSync(path.join(this.dir, file)); } catch { /* gone already */ }
  }

  private save() { this.kv.set('sessionKeys', this.records); }
}
