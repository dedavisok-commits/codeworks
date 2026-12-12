import type { FastifyInstance } from 'fastify';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { DATA_DIR } from '../config.js';
import type { Ctx } from '../ctx.js';
import { CpuSampler, parseActive, parseDockerPs, parseLoadavg, parseMeminfo, parsePs, parseUptime } from '../services/system.js';
import { profile } from '../profile/index.js';

const run = promisify(execFile);
const DISKS = profile().diskList;
const SERVICES = ['apache2', 'mariadb', 'codeworks', 'tailscaled'];

const readProc = (f: string) => { try { return fs.readFileSync(f, 'utf8'); } catch { return ''; } };
async function out(cmd: string, args: string[], okOnFail = false): Promise<string | null> {
  try { return (await run(cmd, args, { timeout: 4000, maxBuffer: 1 << 20 })).stdout; } catch (e) {
    const stdout = (e as { stdout?: string }).stdout;
    return okOnFail && typeof stdout === 'string' ? stdout : null; // systemctl exits non-zero for inactive units
  }
}

export default async function systemRoutes(app: FastifyInstance, ctx: Ctx) {
  const cpu = new CpuSampler();
  cpu.sample(readProc('/proc/stat')); // prime so the first request already has a delta (after 1s)

  app.get('/api/system', async () => {
    const cpuPct = cpu.sample(readProc('/proc/stat'));
    const mem = parseMeminfo(readProc('/proc/meminfo'));

    const disks = DISKS.flatMap((d) => {
      try {
        const s = fs.statfsSync(d.path);
        const total = s.blocks * s.bsize;
        const free = s.bavail * s.bsize;
        if (!total) return [];
        return [{ path: d.path, label: d.label, totalBytes: total, usedBytes: total - free, percent: Math.round(((total - free) / total) * 1000) / 10 }];
      } catch { return []; }
    });

    const [ps, dockerOut, svcOut] = await Promise.all([
      out('ps', ['-eo', 'pid,user,comm,%cpu,%mem,etime', '--sort=-%cpu']),
      out('docker', ['ps', '--format', 'json']),
      out('systemctl', ['is-active', ...SERVICES], true),
    ]);

    let dbBytes = 0;
    for (const suffix of ['', '-wal']) { try { dbBytes += fs.statSync(path.join(DATA_DIR, 'codeworks.db' + suffix)).size; } catch { /* absent */ } }
    const h = ctx.health;

    return {
      at: Date.now(),
      host: os.hostname(),
      cpu: { percent: cpuPct, cores: os.cpus().length },
      load: parseLoadavg(readProc('/proc/loadavg')),
      uptimeSec: parseUptime(readProc('/proc/uptime')),
      mem,
      disks,
      processes: ps ? parsePs(ps, 10) : [],
      docker: dockerOut === null ? { installed: false } : { installed: true, containers: parseDockerPs(dockerOut) },
      services: parseActive(svcOut ?? '', SERVICES),
      codeworks: {
        uptimeSec: Math.round((Date.now() - h.startedAt) / 1000),
        events: ctx.events.count(),
        dbBytes,
        hookEvents: h.hookEvents, lastHookAt: h.lastHookAt,
        wsClients: h.wsClients, termClients: h.termClients,
        lastError: h.lastError,
      },
    };
  });
}
