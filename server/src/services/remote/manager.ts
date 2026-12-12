import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { STATE_DIR } from '../../config.js';
import type { Health } from '../../ctx.js';
import { BOX_ID, BOXES_DIR } from './boxes.js';
import type { Connections } from './connections.js';
import { checkSshArgv, ctlBaseName, NO_FORWARDING, type SshTarget } from './ssh.js';

/**
 * Keeps CodeWorks' connections to the other boxes in step with Settings' box list (build
 * contracts and the one-way revision). On start and after every save of the list (PUT /api/boxes) it:
 *  - matches the Connections registry to the list (a box taken off or changed has its held connection ended);
 *  - ends and removes control sockets left in STATE_DIR/ssh by connections that are no longer any listed box's current
 *    one (an earlier run's, a box taken off, a box whose address, user or port changed while CodeWorks was down, and
 *    every master left by the build that still had a report forward);
 *  - starts the copying of the box sessions' logs (remote/logs.ts) the first time the list has a box;
 *  - connects, in the background, every box that has been prepared (DATA_DIR/boxes/<id>/prepared.json, written by the
 *    Prepare box step), and tries again every 30 s while one is down, so Settings can show each box's state.
 * Nothing listens for a box: CodeWorks only reaches in. With no boxes nothing is started or connected.
 */

/** Written by Prepare box when it has set the box up; until then CodeWorks doesn't connect to it by itself. */
export function preparedFile(id: string, boxesDir = BOXES_DIR): string {
  if (!BOX_ID.test(id) || id === 'local') throw new Error(`Bad box id: ${id}`);
  return path.join(boxesDir, id, 'prepared.json');
}

/** Where a box is reached, as Prepare box records it: user@address:sshPort. */
export function targetOf(box: SshTarget): string {
  return `${box.user}@${box.address}:${box.sshPort}`;
}

/** What prepared.json holds (remote/prepare.ts writes it). */
export interface PreparedRecord {
  /** The box's target when it was prepared (targetOf). */
  target: string;
  /** When Prepare box finished (ms). */
  at: number;
  /** Each step's result, as Prepare box showed it. */
  steps: unknown[];
}

/** The box's prepared.json as written, or null when there is none or it can't be read. */
export function readPrepared(id: string, boxesDir = BOXES_DIR): PreparedRecord | null {
  try {
    const r = JSON.parse(fs.readFileSync(preparedFile(id, boxesDir), 'utf8')) as Partial<PreparedRecord> | null;
    if (!r || typeof r !== 'object' || typeof r.target !== 'string') return null;
    return { target: r.target, at: typeof r.at === 'number' ? r.at : 0, steps: Array.isArray(r.steps) ? r.steps : [] };
  } catch { return null; }
}

/**
 * Prepare box has set this box up, at the address, user and SSH port it has now. A box whose address, user or port was
 * edited after it was prepared is a different machine (or account) as far as anyone knows, so it isn't prepared until
 * Prepare box runs against it again; a prepared.json from before targets were recorded counts as not prepared too.
 */
export function isPrepared(box: SshTarget, boxesDir = BOXES_DIR): boolean {
  return readPrepared(box.id, boxesDir)?.target === targetOf(box);
}

/** Prepare box's words for the Claude Code it found; preparedClaudeVersion reads the version back out of them. */
export const claudeFoundDetail = (at: string, version: string | undefined): string =>
  `Found at ${at}${version ? `, version ${version}` : ''}. Sign it in on the box yourself (run claude there once) if you haven't yet.`;

/**
 * The `claude --version` answer the last Prepare box found on this box ("2.1.310 (Claude Code)"), or undefined when it
 * isn't prepared as it is now (the same test as isPrepared) or the Claude Code step found none.
 */
export function preparedClaudeVersion(box: SshTarget, boxesDir = BOXES_DIR): string | undefined {
  const r = readPrepared(box.id, boxesDir);
  if (!r || r.target !== targetOf(box)) return undefined;
  const step = r.steps.find((x): x is { id: string; state: unknown; detail: string } =>
    !!x && typeof x === 'object' && (x as { id?: unknown }).id === 'claude' && typeof (x as { detail?: unknown }).detail === 'string');
  if (!step || step.state !== 'passed') return undefined;
  return /, version (.+?)\. Sign it in on the box/.exec(step.detail)?.[1];
}

/** A control socket SshBox names: <box id>-<6 hex>.ctl (ssh.ts ctlBaseName). Nothing else in the folder is touched. */
const CTL_NAME = /^[a-z][a-z0-9-]{0,15}-[0-9a-f]{6}\.ctl$/;

/**
 * End and remove every control socket in <stateDir>/ssh that isn't the current one of a listed box: `ssh -S <it> -O exit`
 * asks whatever master holds it to end (so it stops holding a connection to that box), then the file goes. Only sockets
 * with SshBox's own naming are touched. Returns the names removed.
 */
export async function clearStaleSockets(listed: SshTarget[], o: { stateDir?: string; sshBin?: string } = {}): Promise<string[]> {
  const dir = path.join(o.stateDir ?? STATE_DIR, 'ssh');
  let names: string[];
  try { names = fs.readdirSync(dir); } catch { return []; }
  const keep = new Set(listed.map((b) => `${ctlBaseName(b)}.ctl`));
  const removed: string[] = [];
  for (const name of names.sort()) {
    if (!CTL_NAME.test(name) || keep.has(name)) continue;
    const file = path.join(dir, name);
    try { if (!fs.lstatSync(file).isSocket()) continue; } catch { continue; }
    // -O only talks to the master behind the socket; the destination is a placeholder ssh's syntax needs, and
    // ProxyCommand=false makes sure nothing could ever log in anywhere in its place.
    const argv = [...NO_FORWARDING, '-S', file, '-o', 'ProxyCommand=false', '-O', 'exit', '--', 'stale-control-socket'];
    checkSshArgv(argv);
    await new Promise<void>((resolve) => {
      execFile(o.sshBin ?? 'ssh', argv, { timeout: 10_000 }, () => resolve());
    });
    try { fs.rmSync(file, { force: true }); removed.push(name); } catch { /* left for the next sync */ }
  }
  return removed;
}

export interface BoxManagerOptions {
  connections: Connections;
  /** Settings' box list, read on every sync. */
  boxes: () => SshTarget[];
  health?: Health;
  /** Starts copying the box sessions' logs (remote/logs.ts startLogCopy), the first time the list has a box; returns its stop. */
  startLogCopy?: () => () => void;
  /** Where the control sockets are (STATE_DIR; tests pass a temp folder). */
  stateDir?: string;
  /** Where prepared.json files are (DATA_DIR/boxes). */
  boxesDir?: string;
  sshBin?: string;
  /** How often a prepared box that is down is tried again. */
  retryMs?: number;
}

export interface BoxManager {
  /** Match everything to the box list now (queued behind a sync already running). */
  sync(): Promise<void>;
  /** Stop the retry timer and the log copy. The held connections stay up for the next CodeWorks. */
  close(): Promise<void>;
}

export function startBoxes(o: BoxManagerOptions): BoxManager {
  let stopLogCopy: (() => void) | null = null;
  let closed = false;
  const note = (message: string) => { if (o.health) o.health.lastError = { message: message.slice(0, 300), at: Date.now() }; };

  /** Connect every prepared box on the list in the background; a failure is kept in that box's status for Settings. */
  const connectPrepared = () => {
    if (closed) return;
    for (const b of o.boxes()) {
      if (!isPrepared(b, o.boxesDir)) continue;
      // ensureConnected checks a running connection first (ssh -O check), so a box that is up costs one quick check.
      void o.connections.get(b.id)?.ensureConnected().catch(() => undefined);
    }
  };

  const doSync = async () => {
    if (closed) return;
    const list = o.boxes();
    await o.connections.sync(list);
    await clearStaleSockets(list, { stateDir: o.stateDir, sshBin: o.sshBin }).catch((e) => note(`Other boxes: couldn't clear old SSH connections: ${(e as Error).message}`));
    if (list.length && !stopLogCopy && o.startLogCopy && !closed) {
      try { stopLogCopy = o.startLogCopy(); } catch (e) { note(`Other boxes: the log copy couldn't start: ${(e as Error).message}`); }
    }
    connectPrepared();
  };

  let chain: Promise<void> = Promise.resolve();
  const timer = setInterval(connectPrepared, o.retryMs ?? 30_000);
  timer.unref?.();

  return {
    sync: () => (chain = chain.then(doSync, doSync)),
    close: async () => {
      closed = true;
      clearInterval(timer);
      await chain.catch(() => undefined);
      stopLogCopy?.();
      stopLogCopy = null;
    },
  };
}
