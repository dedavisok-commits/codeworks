// Pure /proc parsers (unit-tested against fixtures) plus the sampler used by GET /api/system.
export interface CpuTimes { idle: number; total: number }

/** First "cpu " line of /proc/stat. idle includes iowait. */
export function parseCpuStat(text: string): CpuTimes | null {
  const line = text.split('\n').find((l) => /^cpu\s/.test(l));
  if (!line) return null;
  const f = line.trim().split(/\s+/).slice(1).map(Number);
  if (f.length < 4 || f.some((n) => !Number.isFinite(n))) return null;
  // user nice system idle iowait irq softirq steal (guest times are already inside user/nice)
  const total = f.slice(0, 8).reduce((a, b) => a + b, 0);
  return { idle: f[3] + (f[4] ?? 0), total };
}

/** CPU busy % between two samples; null when there is no elapsed time. */
export function cpuPercent(prev: CpuTimes | null, cur: CpuTimes): number | null {
  if (!prev) return null;
  const dt = cur.total - prev.total;
  if (dt <= 0) return null;
  const busy = 1 - (cur.idle - prev.idle) / dt;
  return Math.round(Math.min(1, Math.max(0, busy)) * 1000) / 10;
}

export interface MemInfo { totalKb: number; availableKb: number; usedKb: number; swapTotalKb: number; swapUsedKb: number; percent: number }
export function parseMeminfo(text: string): MemInfo {
  const m: Record<string, number> = {};
  for (const l of text.split('\n')) {
    const r = /^(\w+):\s+(\d+)/.exec(l);
    if (r) m[r[1]] = Number(r[2]);
  }
  const total = m.MemTotal ?? 0;
  const avail = m.MemAvailable ?? ((m.MemFree ?? 0) + (m.Buffers ?? 0) + (m.Cached ?? 0));
  const used = Math.max(0, total - avail);
  const swapTotal = m.SwapTotal ?? 0;
  return {
    totalKb: total, availableKb: avail, usedKb: used,
    swapTotalKb: swapTotal, swapUsedKb: Math.max(0, swapTotal - (m.SwapFree ?? 0)),
    percent: total ? Math.round((used / total) * 1000) / 10 : 0,
  };
}

/**
 * /proc/pressure/memory: how long programs have been stalled waiting for memory, as a share of the last 10 seconds
 * ("some" = at least one stalled, "full" = all of them). Null when the file isn't there (an older kernel) or can't be read.
 */
export interface MemPressure { some10: number; full10: number }
export function parsePressure(text: string): MemPressure | null {
  const read = (kind: string) => {
    const m = new RegExp(`^${kind}\\s.*\\bavg10=([\\d.]+)`, 'm').exec(text);
    return m ? Number(m[1]) : null;
  };
  const some = read('some');
  if (some === null || !Number.isFinite(some)) return null;
  const full = read('full');
  return { some10: some, full10: full !== null && Number.isFinite(full) ? full : 0 };
}

export function parseLoadavg(text: string): [number, number, number] {
  const p = text.trim().split(/\s+/).slice(0, 3).map(Number);
  return [p[0] || 0, p[1] || 0, p[2] || 0];
}

export function parseUptime(text: string): number {
  return Math.round(Number(text.trim().split(/\s+/)[0]) || 0);
}

export interface ProcInfo { pid: number; user: string; command: string; cpu: number; mem: number; elapsed: string }
/** Output of `ps -eo pid,user,comm,%cpu,%mem,etime --sort=-%cpu`. comm may contain spaces, so parse from both ends. */
export function parsePs(text: string, limit = 10): ProcInfo[] {
  const out: ProcInfo[] = [];
  for (const line of text.split('\n').slice(1)) {
    const m = /^\s*(\d+)\s+(\S+)\s+(.+?)\s+([\d.]+)\s+([\d.]+)\s+(\S+)\s*$/.exec(line);
    if (!m) continue;
    out.push({ pid: Number(m[1]), user: m[2], command: m[3], cpu: Number(m[4]), mem: Number(m[5]), elapsed: m[6] });
    if (out.length >= limit) break;
  }
  return out;
}

export interface DockerContainer { id: string; name: string; image: string; status: string; ports: string }
/** `docker ps --format json` prints one JSON object per line. */
export function parseDockerPs(text: string): DockerContainer[] {
  const out: DockerContainer[] = [];
  for (const line of text.split('\n')) {
    if (!line.trim()) continue;
    try {
      const j = JSON.parse(line) as Record<string, string>;
      out.push({ id: (j.ID ?? '').slice(0, 12), name: j.Names ?? '', image: j.Image ?? '', status: j.Status ?? '', ports: j.Ports ?? '' });
    } catch { /* skip */ }
  }
  return out;
}

export function parseActive(text: string, names: string[]): Record<string, string> {
  const lines = text.split('\n').map((l) => l.trim()).filter(Boolean);
  return Object.fromEntries(names.map((n, i) => [n, lines[i] ?? 'unknown']));
}

/** Keeps the previous /proc/stat sample so each call reports CPU use since the last call. */
export class CpuSampler {
  private prev: CpuTimes | null = null;
  private last: number | null = null;
  private lastAt = 0;
  sample(text: string, now = Date.now()): number | null {
    const cur = parseCpuStat(text);
    if (!cur) return this.last;
    // Calls closer than 1s apart reuse the previous reading (a tiny window gives noisy numbers).
    if (this.prev && now - this.lastAt < 1000) return this.last;
    const pct = cpuPercent(this.prev, cur);
    this.prev = cur; this.lastAt = now;
    if (pct !== null) this.last = pct;
    return this.last;
  }
}
