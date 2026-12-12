import { describe, it, expect } from 'vitest';
import { parseCpuStat, cpuPercent, parseMeminfo, parseLoadavg, parseUptime, parsePs, parseDockerPs, parseActive, CpuSampler } from '../src/services/system.js';

const STAT_A = 'cpu  1000 0 500 8000 500 0 0 0 0 0\ncpu0 500 0 250 4000 250 0 0 0 0 0\nintr 1\n';
const STAT_B = 'cpu  1300 0 600 8500 600 0 0 0 0 0\ncpu0 1 0 1 1 1 0 0 0 0 0\n';
const MEM = 'MemTotal:       16000000 kB\nMemFree:         1000000 kB\nMemAvailable:    8000000 kB\nBuffers: 100 kB\nSwapTotal:       2000000 kB\nSwapFree:        1500000 kB\n';
const PS = `    PID USER     COMMAND          %CPU %MEM     ELAPSED
   1234 owner   node             45.2  1.5       01:02:03
   99 root      Web Content       3.0  0.2    2-01:00:00
  bad line
`;

describe('/proc parsing', () => {
  it('parses cpu times and computes a delta percentage', () => {
    const a = parseCpuStat(STAT_A)!; const b = parseCpuStat(STAT_B)!;
    expect(a).toEqual({ idle: 8500, total: 10000 });
    // total delta 1000, idle delta 600 -> 40% busy
    expect(cpuPercent(a, b)).toBe(40);
    expect(cpuPercent(null, b)).toBeNull();
    expect(cpuPercent(b, b)).toBeNull();
    expect(parseCpuStat('garbage')).toBeNull();
  });
  it('CpuSampler keeps the previous sample between calls', () => {
    const s = new CpuSampler();
    expect(s.sample(STAT_A, 0)).toBeNull();
    expect(s.sample(STAT_B, 5000)).toBe(40);
    expect(s.sample(STAT_A, 5100)).toBe(40); // <1s: reuse
  });
  it('parses meminfo with MemAvailable and swap', () => {
    const m = parseMeminfo(MEM);
    expect(m).toMatchObject({ totalKb: 16000000, availableKb: 8000000, usedKb: 8000000, percent: 50, swapUsedKb: 500000 });
  });
  it('parses loadavg and uptime', () => {
    expect(parseLoadavg('0.50 1.25 2.00 1/200 999\n')).toEqual([0.5, 1.25, 2]);
    expect(parseUptime('12345.67 99999.1\n')).toBe(12346);
  });
});

describe('command output parsing', () => {
  it('parses ps rows including multi-word commands, skipping junk', () => {
    const p = parsePs(PS);
    expect(p).toHaveLength(2);
    expect(p[0]).toEqual({ pid: 1234, user: 'owner', command: 'node', cpu: 45.2, mem: 1.5, elapsed: '01:02:03' });
    expect(p[1].command).toBe('Web Content');
    expect(parsePs(PS, 1)).toHaveLength(1);
  });
  it('parses docker json lines and systemctl is-active output', () => {
    const d = parseDockerPs('{"ID":"abcdef1234567890","Names":"web","Image":"nginx","Status":"Up 2h","Ports":"80/tcp"}\n\nnot json\n');
    expect(d).toEqual([{ id: 'abcdef123456', name: 'web', image: 'nginx', status: 'Up 2h', ports: '80/tcp' }]);
    expect(parseActive('active\ninactive\n', ['a', 'b', 'c'])).toEqual({ a: 'active', b: 'inactive', c: 'unknown' });
  });
});
