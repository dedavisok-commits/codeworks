import fs from 'node:fs';
import { DATA_DIR } from '../config.js';
import { isClean } from '../profile/index.js';
import { readAccessConfig } from '../lib/cfAccess.js';
import { doorSites, doorWideListeners, readDoor, type Door } from '../lib/door.js';
import { readSetup } from '../lib/setup.js';
import { isMainModule } from './setup.js';

/**
 * The door's own rules from the server's command line (clean edition; lib/door.ts), run as the working user by
 * `sudo codeworks-door ...` (deploy/install/standalone/codeworks-door), which adds what only root can see:
 *
 *   node server/dist/cli/door.js check     exit 1, with each reason, when door.json, a Cloudflare door's access.json or what
 *                                          listens on a private door's ports breaks the rules the running server checks
 *   node server/dist/cli/door.js status    the kind of door, its addresses, what listens, how far setup is (JSON)
 *   node server/dist/cli/door.js address   CodeWorks' own address
 */

/** What listens on these ports at all (any address), from /proc/net. */
function listening(ports: number[], proc = '/proc'): number[] {
  const tables: string[] = [];
  for (const t of ['tcp', 'tcp6']) { try { tables.push(fs.readFileSync(`${proc}/net/${t}`, 'utf8')); } catch { /* none */ } }
  const seen = new Set<number>();
  for (const t of tables) {
    for (const line of t.split('\n').slice(1)) {
      const f = line.trim().split(/\s+/);
      if (f.length < 4 || f[3] !== '0A') continue;
      const port = parseInt(f[1].split(':')[1] ?? '', 16);
      if (ports.includes(port)) seen.add(port);
    }
  }
  return [...seen].sort();
}

/** The reasons the door breaks its rules (empty: none). */
export function doorProblems(read: () => { door: Door } | { error: string } = readDoor, proc = '/proc'): string[] {
  const d = read();
  if ('error' in d) return [`door.json: ${d.error} (every visit gets 503 until it is fixed).`];
  const door = d.door;
  if (door.mode === 'cloudflare') {
    const c = readAccessConfig(DATA_DIR);
    return 'error' in c ? [`${c.error} (every visit gets 503 until it is fixed).`] : [];
  }
  const out: string[] = [];
  const ports = [door.app.port, door.preview.port];
  for (const w of doorWideListeners(door)) out.push(`Something listens on ${w}, which a ${door.mode} door doesn't allow (every visit gets 503 until it is fixed).`);
  const up = listening(ports, proc);
  for (const p of ports) if (!up.includes(p)) out.push(`Nothing listens on the door's port ${p} (is Apache running with the door's site?).`);
  return out;
}

export async function runDoorCli(args: string[], out: (s: string) => void): Promise<number> {
  if (!isClean()) { out('door: this is the home edition; the door is only for a clean CodeWorks.'); return 2; }
  const [cmd] = args;
  if (cmd === 'address') {
    const s = doorSites();
    if (!s) { out('door: the door settings are missing or wrong.'); return 1; }
    out(s.app.origin);
    return 0;
  }
  if (cmd === 'status') {
    const d = readDoor();
    const s = readSetup();
    const ports = 'door' in d && d.door.mode !== 'cloudflare' ? [d.door.app.port, d.door.preview.port] : [];
    out(JSON.stringify({
      door: 'door' in d ? d.door.mode : null,
      ...('error' in d ? { error: d.error } : {}),
      sites: doorSites(),
      listening: listening(ports),
      problems: doorProblems(),
      setup: s === null ? 'done or not started' : s === 'broken' ? 'broken' : s.stage,
    }, null, 2));
    return 0;
  }
  if (cmd === 'check') {
    const p = doorProblems();
    for (const x of p) out(`door: ${x}`);
    return p.length ? 1 : 0;
  }
  out('usage: door.js check | status | address');
  return 2;
}

if (isMainModule(process.argv[1], import.meta.url)) {
  void runDoorCli(process.argv.slice(2), (s) => console.log(s)).then((code) => { process.exitCode = code; });
}
