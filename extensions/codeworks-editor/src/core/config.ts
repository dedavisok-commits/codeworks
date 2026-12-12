// Where CodeWorks is and the key that lets this editor in. The key never leaves this server: only a plain http address
// on this server's own loopback address (127.0.0.1) is accepted, and the key is read from a file each time (never from
// the settings, never from an environment variable: every terminal, task and program the editor starts would inherit it).
import fs from 'node:fs';
import path from 'node:path';

export const DEFAULT_URL = 'http://127.0.0.1:7600';

export type UrlResult = { ok: true; url: string } | { ok: false; reason: string };

export const BAD_URL_REASON = 'codeworks.url must be http://127.0.0.1:<port>';

/**
 * The CodeWorks address to use: the setting, else $CODEWORKS_URL, else http://127.0.0.1:7600. Only
 * http://127.0.0.1:<port> (a trailing "/" allowed) is accepted; anything else is refused. Not "localhost": it can mean
 * [::1] too, where another user of the server could be listening on the same port.
 */
export function resolveUrl(setting: string | undefined, env: Record<string, string | undefined>): UrlResult {
  const raw = (setting ?? '').trim() || (env.CODEWORKS_URL ?? '').trim() || DEFAULT_URL;
  const m = /^http:\/\/(127\.0\.0\.1):([0-9]{1,5})\/?$/.exec(raw);
  if (!m) return { ok: false, reason: BAD_URL_REASON };
  const port = Number(m[2]);
  if (!Number.isInteger(port) || port < 1 || port > 65535 || String(port) !== m[2]) return { ok: false, reason: BAD_URL_REASON };
  return { ok: true, url: `http://${m[1]}:${port}` };
}

/** CodeWorks' data folder: $CODEWORKS_DATA_DIR, else ~/.codeworks. */
export function dataDirOf(env: Record<string, string | undefined>, home: string): string {
  const d = (env.CODEWORKS_DATA_DIR ?? '').trim();
  return d ? path.resolve(d) : path.join(home, '.codeworks');
}

/** A key goes in a request header: printable characters only, no spaces. */
const KEY_RE = /^[\x21-\x7e]{1,512}$/;
const BAD_KEY_REASON = 'the editor key file does not hold a usable key';

export type KeyResult = { ok: true; key: string } | { ok: false; reason: string };

/** The places the key is looked for, in order. */
export function keyFiles(env: Record<string, string | undefined>, home: string): string[] {
  const out: string[] = [];
  const d = (env.CODEWORKS_DATA_DIR ?? '').trim();
  if (d) out.push(path.join(path.resolve(d), 'editor-token'));
  out.push(path.join(home, '.codeworks', 'editor-token'));
  return out;
}

/**
 * The editor key: the file $CODEWORKS_DATA_DIR/editor-token, else ~/.codeworks/editor-token. Read each time it is needed
 * (CodeWorks may make it after the editor starts).
 */
export function readKey(
  env: Record<string, string | undefined>,
  home: string,
  readFile: (p: string) => string = (p) => fs.readFileSync(p, 'utf8'),
): KeyResult {
  for (const f of keyFiles(env, home)) {
    let text: string;
    try { text = readFile(f); } catch { continue; }
    const key = text.trim();
    if (key) return KEY_RE.test(key) ? { ok: true, key } : { ok: false, reason: BAD_KEY_REASON };
  }
  return { ok: false, reason: 'no editor key yet (CodeWorks makes it when it starts)' };
}
