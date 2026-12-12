import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { chromium } from 'playwright-core';
import type { Ctx } from '../../ctx.js';
import { profile } from '../../profile/index.js';
import { hearing } from '../../services/hearing.js';
import { claudeVersionCached } from '../../services/claudeVersion.js';
import { compatOf } from '../../services/compat/pin.js';
import type { Reading } from './checks.js';

/** The services the System pane lists, and their unit files' usual places. */
export const SERVICES = ['apache2', 'mariadb', 'codeworks', 'tailscaled'] as const;
const UNIT_DIRS = ['/etc/systemd/system', '/lib/systemd/system', '/usr/lib/systemd/system'];
const CGROUP = '/sys/fs/cgroup';

/** What the machine can be asked: files and statfs only. A test hands in its own. */
export interface Machine {
  exists(p: string): boolean;
  read(p: string): string | null;
  disks(): Array<{ path: string; percent: number }>;
  chromePath(): string | null;
  /** Folders programs are looked for in (the PATH, and the places Claude Code installs itself). */
  pathDirs(): string[];
  /** The names of the folders in a folder ([] when it can't be read). Without it, services are looked for in system.slice only. */
  dirs?(p: string): string[];
}

export const realMachine: Machine = {
  exists: (p) => { try { fs.accessSync(p); return true; } catch { return false; } },
  read: (p) => { try { return fs.readFileSync(p, 'utf8').slice(0, 64 * 1024); } catch { return null; } },
  disks: () => profile().diskList.flatMap((d) => {
    try {
      // A backup folder whose disk isn't mounted sits on its parent's disk: skip it rather than report the parent twice.
      if (d.path !== '/' && fs.statSync(d.path).dev === fs.statSync(path.dirname(d.path)).dev) return [];
      const s = fs.statfsSync(d.path);
      const total = s.blocks * s.bsize;
      return total ? [{ path: d.path, percent: Math.round(((total - s.bavail * s.bsize) / total) * 1000) / 10 }] : [];
    } catch { return []; }
  }),
  chromePath: () => { try { return chromium.executablePath(); } catch { return null; } },
  dirs: (p) => { try { return fs.readdirSync(p, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name); } catch { return []; } },
  pathDirs: () => [...(process.env.PATH ?? '').split(':').filter(Boolean), `${os.homedir()}/.local/bin`, `${os.homedir()}/.claude/local`, '/usr/local/bin', '/usr/bin'],
};

const unitInstalled = (m: Machine, name: string): boolean => UNIT_DIRS.some((d) => m.exists(`${d}/${name}.service`));

/** Enabled: a link to the unit sits in one of the usual "wants" folders. */
const unitEnabled = (m: Machine, name: string): boolean => ['multi-user', 'graphical', 'default', 'network-online'].some((t) => m.exists(`/etc/systemd/system/${t}.target.wants/${name}.service`));

/**
 * A system service's control group: in system.slice, or (a unit with Slice= set) in another slice, looked for through the
 * slices only (never into a service, so a user's own services under user@<id>.service aren't reached), a bounded walk.
 */
function serviceEvents(m: Machine, name: string): string | null {
  const own = m.read(`${CGROUP}/system.slice/${name}.service/cgroup.events`);
  if (own !== null || !m.dirs) return own;
  const queue: Array<{ dir: string; depth: number }> = [{ dir: CGROUP, depth: 0 }];
  for (let looked = 0; queue.length && looked < 256; looked++) {
    const { dir, depth } = queue.shift()!;
    const names = m.dirs(dir);
    if (names.includes(`${name}.service`)) { const e = m.read(`${dir}/${name}.service/cgroup.events`); if (e !== null) return e; }
    if (depth < 4) for (const n of names) if (n.endsWith('.slice')) queue.push({ dir: `${dir}/${n}`, depth: depth + 1 });
  }
  return null;
}

function serviceState(m: Machine, name: string): 'running' | 'stopped' | null {
  if (m.read(`${CGROUP}/cgroup.controllers`) === null || !m.exists(`${CGROUP}/system.slice`)) return null;
  const events = serviceEvents(m, name);
  return events !== null && /^populated[ \t]+1[ \t]*$/m.test(events) ? 'running' : 'stopped';
}

/** Everything the checks need, read now. Never throws: what can't be read is left as unknown. */
export async function gather(ctx: Ctx, m: Machine = realMachine): Promise<Reading> {
  let heard: Reading['hearing'] = null;
  try {
    const h = hearing(ctx).current();
    heard = { ok: h.ok, problems: h.problems.map((p) => HEARING_WORDS[p.code] ?? 'a hooks problem'), found: h.hooks.found };
  } catch { /* unknown */ }
  // The version CodeWorks already read; no command is run here, so a slow `claude --version` under load can't show as broken.
  const version = claudeVersionCached();
  const found = m.pathDirs().some((d) => m.exists(`${d}/claude`));
  let state = 'unknown';
  let tested: string | null = null;
  try { const c = compatOf(version); state = c.state; tested = c.tested; } catch { /* unknown */ }
  const services: Reading['services'] = {};
  for (const n of SERVICES) services[n] = { state: serviceState(m, n), installed: unitInstalled(m, n), enabled: unitEnabled(m, n) };
  const chrome = m.chromePath();
  return {
    hearing: heard,
    disks: m.disks(),
    tmux: { installed: ['/usr/bin/tmux', '/usr/local/bin/tmux', '/bin/tmux'].some((p) => m.exists(p)), sessions: ctx.sessions.list().filter((v) => !v.test).length },
    claude: { version, found, state, tested },
    chrome: { chrome: !!chrome && m.exists(chrome), screen: m.exists('/usr/bin/Xvfb') },
    services,
    tunnel: { state: serviceState(m, 'codeworks-cloudflared'), installed: unitInstalled(m, 'codeworks-cloudflared') },
    updatesText: m.read('/var/lib/update-notifier/updates-available'),
    rebootRequired: m.exists('/var/run/reboot-required'),
    tools: { apt: ['/usr/bin/apt', '/usr/bin/apt-get'].some((p) => m.exists(p)), systemctl: ['/usr/bin/systemctl', '/bin/systemctl'].some((p) => m.exists(p)) },
  };
}

/** Fixed sentences for the hearing problems: the report never carries the free text of a problem. */
const HEARING_WORDS: Record<string, string> = {
  'no-hooks': 'no hooks are installed',
  'hooks-missing': 'some hooks are missing',
  'hooks-old': 'some hooks are out of date',
  'settings-unreadable': "Claude Code's settings could not be read",
  'settings-key': "the key in Claude Code's settings is not CodeWorks' key",
  'file-key': "the key file the hooks send does not hold CodeWorks' key",
  port: 'the hooks send to the wrong port',
  refused: 'calls were refused for a wrong key',
};
