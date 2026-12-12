import fs from 'node:fs';
import { memoryReading, type ProcReader } from '../../lib/memoryReading.js';
import { profile } from '../../profile/index.js';
import { CpuSampler } from '../../services/system.js';

/**
 * One reading of the server for the health history: CPU, memory and swap, how full each disk is, whether each watched
 * service is running, and the kernel's count of programs stopped for lack of memory. Everything is a file read (/proc, the
 * control-group files systemd keeps, statfs): no command is run, so a reading costs a few small reads and never waits on one.
 */

/** The services the System pane lists (the same four); a service that was never installed is never reported as stopped
 *  by the alert rules (rules.ts looks at whether it was ever seen running). */
export const WATCHED_SERVICES = ['apache2', 'mariadb', 'codeworks', 'tailscaled'] as const;

/** running: its control group has processes. stopped: no such group (stopped or never installed). null: can't tell here. */
export type ServiceState = 'running' | 'stopped' | null;

export interface Sample {
  at: number;
  /** Percent busy since the last reading; null for the first reading after a start. */
  cpu: number | null;
  mem: number;
  swap: number;
  /** Percent full by disk path. */
  disks: Record<string, number>;
  services: Record<string, ServiceState>;
  /** The kernel's count of programs it stopped for lack of memory since boot; null where /proc/vmstat has no such line. */
  oom: number | null;
  /** This boot's id (/proc/sys/kernel/random/boot_id): the kill count starts again at a boot, so counts of two boots can't be compared. */
  boot: string | null;
}

/** `oom_kill N` from /proc/vmstat text, or null when the line is missing or not a number (then nothing can be said). */
export function parseOomKill(text: string): number | null {
  const m = /^oom_kill[ \t]+(\d{1,15})[ \t]*$/m.exec(text.length > 1_000_000 ? text.slice(0, 1_000_000) : text);
  return m ? Number(m[1]) : null;
}

/** The boot id: a UUID line, or null. */
export function parseBoot(text: string): string | null {
  const t = text.trim();
  return /^[0-9a-fA-F-]{8,64}$/.test(t) ? t : null;
}

/** A service from its control group's `cgroup.events` text ("populated 1"); null text = the file isn't there. */
export function serviceState(eventsText: string | null, groupsExist: boolean): ServiceState {
  if (!groupsExist) return null;
  if (eventsText === null) return 'stopped';
  return /^populated[ \t]+1[ \t]*$/m.test(eventsText.slice(0, 4096)) ? 'running' : 'stopped';
}

/** What a reading needs from the machine; a test hands in its own. */
export interface Machine {
  read: ProcReader;
  /** The text of a file, or null when it can't be read. */
  readOrNull(file: string): string | null;
  disks(): Array<{ path: string; percent: number }>;
  now(): number;
}

const SYSTEMD_GROUPS = '/sys/fs/cgroup';

export const realMachine: Machine = {
  read: (f) => { try { return fs.readFileSync(f, 'utf8'); } catch { return ''; } },
  readOrNull: (f) => { try { return fs.readFileSync(f, 'utf8'); } catch { return null; } },
  disks: () => profile().diskList.flatMap((d) => {
    try {
      const s = fs.statfsSync(d.path);
      const total = s.blocks * s.bsize;
      if (!total) return [];
      return [{ path: d.path, percent: Math.round(((total - s.bavail * s.bsize) / total) * 1000) / 10 }];
    } catch { return []; }
  }),
  now: Date.now,
};

export class Sampler {
  private cpu = new CpuSampler();
  constructor(private readonly m: Machine = realMachine) {
    this.cpu.sample(m.read('/proc/stat'), m.now()); // prime, so the first stored reading has a CPU figure
  }

  /** One reading, or null when /proc/meminfo cannot be read (then there is nothing true to store). */
  take(): Sample | null {
    const m = this.m;
    const at = m.now();
    const mem = memoryReading(m.read, at);
    if (!mem.ok) return null;
    const groupsExist = m.readOrNull(`${SYSTEMD_GROUPS}/cgroup.controllers`) !== null && m.readOrNull(`${SYSTEMD_GROUPS}/system.slice/cgroup.type`) !== null;
    const services: Record<string, ServiceState> = {};
    for (const s of WATCHED_SERVICES) services[s] = serviceState(groupsExist ? m.readOrNull(`${SYSTEMD_GROUPS}/system.slice/${s}.service/cgroup.events`) : null, groupsExist);
    const disks: Record<string, number> = {};
    for (const d of m.disks()) disks[d.path] = d.percent;
    return {
      at,
      cpu: this.cpu.sample(m.read('/proc/stat'), at),
      mem: mem.percent,
      swap: mem.swapPercent,
      disks,
      services,
      oom: parseOomKill(m.read('/proc/vmstat')),
      boot: parseBoot(m.read('/proc/sys/kernel/random/boot_id')),
    };
  }
}
