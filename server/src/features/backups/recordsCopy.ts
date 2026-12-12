import type Database from 'better-sqlite3';
import { looksSecret } from '../../lib/secretish.js';
import { DONE_KEY as FLEET_CURSOR, ROWS as FLEET_ROWS, TEXT as FLEET_TEXT } from '../fleet-search/store.js';

/**
 * What the backup's copy of CodeWorks' records keeps (security follow-up, 2026-11-09). The copy is made with SQLite's online
 * backup and then cleaned, in the copy only, before restic sees it:
 *  - the login sessions and the clipboard history are emptied (as before);
 *  - kv rows that hold keys or sign-in material go: a key whose name says so (key, token, secret, password, credential, auth,
 *    login, cookie), a value that reads like a secret (lib/secretish.ts looksSecret, given the whole value; over-hiding is
 *    fine), or a value over LOOK_MAX (too big to check: dropped);
 *  - every virtual table (full-text search indexes) is dropped with its shadow tables: an index keeps the words of rows deleted
 *    from it. One that can't be dropped fails the copy. Fleet search's index goes with its rows and its place in the event
 *    record (kv), so after a restore it indexes the copy's events again from the start (INDEX_OWNERS).
 * Fail closed: a table or column that can't be read or cleaned makes the whole copy fail (the backup then fails, saying why),
 * never a copy that skipped it.
 */

export const SECRET_KV_NAME = /key|token|secret|pass(?:word|wd)?|cred|auth|login|cookie|session[_-]?id/i;
/** A kv value longer than this is dropped from the copy, not checked. */
export const LOOK_MAX = 256 * 1024;

const quoteId = (n: string) => `"${n.replace(/"/g, '""')}"`;

/** A value as text: a string as it is, a BLOB read as UTF-8, a number as written; null and nothing else as none. */
const asText = (v: unknown): string => (typeof v === 'string' ? v : Buffer.isBuffer(v) ? v.toString('utf8') : typeof v === 'number' || typeof v === 'bigint' ? String(v) : '');

const secretValue = (raw: unknown): boolean => {
  const v = asText(raw);
  if (!v) return false;
  return v.length > LOOK_MAX || looksSecret(v);
};

/** A full-text table whose feature rebuilds it from the event record: its rows table and its kv cursor go with it. */
export const INDEX_OWNERS: Record<string, { rows: string; cursor: string }> = { [FLEET_TEXT]: { rows: FLEET_ROWS, cursor: FLEET_CURSOR } };

export interface CleanReport { kvDropped: number; virtualDropped: number }

/** Cleans the records copy in place (see the header). Throws when any part can't be cleaned. */
export function cleanRecordsCopy(copy: Database.Database): CleanReport {
  copy.function('cw_secret', { deterministic: true }, (v: unknown) => (secretValue(v) ? 1 : 0));
  copy.exec('DELETE FROM auth_sessions; DELETE FROM clipboard;');
  const kvNames = copy.prepare('SELECT k FROM kv').pluck().all() as string[];
  const dropKv = copy.prepare('DELETE FROM kv WHERE k = ?');
  let kvDropped = 0;
  for (const k of kvNames) if (SECRET_KV_NAME.test(k)) kvDropped += dropKv.run(k).changes;
  kvDropped += copy.prepare('DELETE FROM kv WHERE cw_secret(v) = 1').run().changes;
  const listTables = () => copy.prepare("SELECT name, sql FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'").all() as Array<{ name: string; sql: string | null }>;
  const isVirtual = (x: { sql: string | null }) => /^\s*CREATE\s+VIRTUAL\s+TABLE/i.test(x.sql ?? '');
  // Every virtual table goes, with its shadow tables (DROP takes them). One that can't be dropped (its module isn't loaded) throws.
  let virtualDropped = 0;
  for (const v of listTables().filter(isVirtual)) {
    copy.exec(`DROP TABLE ${quoteId(v.name)}`); virtualDropped++;
    const owner = INDEX_OWNERS[v.name];
    if (owner) {
      if (listTables().some((x) => x.name === owner.rows)) copy.exec(`DELETE FROM ${quoteId(owner.rows)}`);
      copy.prepare('DELETE FROM kv WHERE k = ?').run(owner.cursor);
    }
  }
  if (listTables().some(isVirtual)) throw new Error('a full-text table could not be removed from the copy');
  copy.exec('VACUUM;');
  return { kvDropped, virtualDropped };
}
