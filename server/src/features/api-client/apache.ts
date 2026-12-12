import fs from 'node:fs';
import path from 'node:path';
import { parseApache } from '../../services/localSites.js';

/**
 * The ports Apache listens on here: its Listen lines in ports.conf, conf-enabled/*.conf and sites-enabled/*.conf, plus the
 * ports of the virtual hosts, and 80 and 443. The client refuses all of them on this machine's own addresses (Apache sites are for the
 * Browser window). It fails shut: when Apache's folder exists but a file in it can't be read, or no Listen port is found at all,
 * `ok` is false and the caller then refuses every own-address port that is not a dev server a project runs.
 */

export interface ApacheInfo { ports: number[]; ok: boolean }

const LISTEN = /^\s*Listen\s+(?:\[[0-9a-f:.]+\]:|[\w.*-]+:)?(\d{1,5})(?:\s|$)/i;

function conf(dir: string): string[] | null {
  try { return fs.readdirSync(dir).filter((f) => f.endsWith('.conf')).sort(); } catch { return null; }
}

/** What Apache's folder says (default /etc/apache2). No Apache folder at all: just 80 and 443, and ok. */
export function readApachePorts(root = '/etc/apache2'): ApacheInfo {
  const base = [80, 443];
  if (!fs.existsSync(root)) return { ports: base, ok: true };
  const ports = new Set<number>(base);
  let ok = true;
  let listens = 0;
  const readText = (file: string): string | null => { try { return fs.readFileSync(file, 'utf8'); } catch { ok = false; return null; } };
  const listenIn = (text: string) => {
    for (const raw of text.split('\n').slice(0, 5000)) {
      const m = LISTEN.exec(raw.replace(/#.*$/, ''));
      if (!m) continue;
      const n = Number(m[1]);
      if (n >= 1 && n <= 65535) { ports.add(n); listens++; }
    }
  };
  const main = readText(path.join(root, 'ports.conf'));
  if (main !== null) listenIn(main);
  const files: Array<{ file: string; text: string }> = [];
  for (const sub of ['conf-enabled', 'sites-enabled']) {
    const names = conf(path.join(root, sub));
    if (names === null) { ok = false; continue; }
    for (const f of names) {
      const t = readText(path.join(root, sub, f));
      if (t === null) continue;
      listenIn(t);
      if (sub === 'sites-enabled') files.push({ file: f, text: t });
    }
  }
  for (const v of parseApache(files)) ports.add(v.port);
  if (listens === 0) ok = false; // an Apache folder with no Listen line at all can't be trusted
  return { ports: [...ports], ok };
}
