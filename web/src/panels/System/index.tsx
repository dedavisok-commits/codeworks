import { useCallback, useEffect, useRef, useState } from 'react';
import { api } from '../../lib/api';
import { ago } from '../../components/StatusPill';
import { Slot } from '../../features/Slot';
import './system.css';

interface Disk { path: string; label: string; totalBytes: number; usedBytes: number; percent: number }
interface Proc { pid: number; user: string; command: string; cpu: number; mem: number; elapsed: string }
interface Container { id: string; name: string; image: string; status: string; ports: string }
interface SystemInfo {
  at: number; host: string;
  cpu: { percent: number | null; cores: number };
  load: [number, number, number];
  uptimeSec: number;
  mem: { totalKb: number; usedKb: number; percent: number; swapTotalKb: number; swapUsedKb: number };
  disks: Disk[];
  processes: Proc[];
  docker: { installed: false } | { installed: true; containers: Container[] };
  services: Record<string, string>;
  codeworks: { uptimeSec: number; events: number; dbBytes: number; hookEvents: number; lastHookAt: number; wsClients: number; termClients: number; lastError: { message: string; at: number } | null };
}

function level(pct: number): 'ok' | 'warn' | 'crit' { return pct >= 90 ? 'crit' : pct >= 70 ? 'warn' : 'ok'; }
function bytes(n: number): string {
  const u = ['B', 'KB', 'MB', 'GB', 'TB']; let i = 0; let v = n;
  while (v >= 1024 && i < u.length - 1) { v /= 1024; i++; }
  return `${v >= 100 || i === 0 ? v.toFixed(0) : v.toFixed(1)} ${u[i]}`;
}
function dur(sec: number): string {
  const d = Math.floor(sec / 86400), h = Math.floor((sec % 86400) / 3600), m = Math.floor((sec % 3600) / 60);
  return d ? `${d}d ${h}h` : h ? `${h}h ${m}m` : `${m}m ${sec % 60}s`;
}

function Gauge({ label, pct, detail, id }: { label: string; pct: number | null; detail?: string; id?: string }) {
  const p = pct ?? 0;
  return (
    <div className={`gauge ${level(p)}`} data-gauge={id ?? label}>
      <div className="top"><span>{label}</span><span><span className="pct">{pct === null ? '…' : `${p.toFixed(p < 10 ? 1 : 0)}%`}</span>{detail ? <span className="muted"> · {detail}</span> : null}</span></div>
      <div className="track" role="progressbar" aria-label={label} aria-valuenow={Math.round(p)} aria-valuemin={0} aria-valuemax={100}><div className="fill" style={{ width: `${Math.min(100, p)}%` }} /></div>
    </div>
  );
}

function svcClass(s: string) { return s === 'active' ? 'working' : s === 'failed' ? 'failed' : s === 'activating' ? 'needs_input' : 'idle'; }

export default function SystemPanel() {
  const [info, setInfo] = useState<SystemInfo | null>(null);
  const [error, setError] = useState('');
  const rootRef = useRef<HTMLDivElement>(null);
  const visible = useRef(true);

  const load = useCallback(async () => {
    try { setInfo(await api<SystemInfo>('/api/system')); setError(''); } catch (e) { setError((e as Error).message); }
  }, []);

  useEffect(() => {
    void load();
    const t = setInterval(() => { if (visible.current && !document.hidden) void load(); }, 5000);
    const io = new IntersectionObserver(([e]) => {
      const was = visible.current; visible.current = !!e?.isIntersecting;
      if (!was && visible.current) void load();
    });
    if (rootRef.current) io.observe(rootRef.current);
    return () => { clearInterval(t); io.disconnect(); };
  }, [load]);

  return (
    <div className="panel" ref={rootRef} aria-label="System">
      <div className="panel-toolbar">
        <strong>{info?.host ?? 'System'}</strong>
        <span className="muted" style={{ fontSize: 12 }}>{info ? `up ${dur(info.uptimeSec)} · ${info.cpu.cores} cores · refreshes every 5s` : 'Loading…'}</span>
        <span className="grow" />
        {error && <span style={{ color: 'var(--error)', fontSize: 12 }}>{error}</span>}
        <button className="btn sm" onClick={() => void load()} title="Refresh now">Refresh</button>
      </div>
      <div className="panel-body">
        {!info ? <div className="empty"><h3>System health</h3><p>CPU, memory, disks, processes, services and CodeWorks health for this server will appear here.</p></div> : (
          <div className="sys-grid">
            <div className="card sys-card">
              <h4>Resources</h4>
              <Gauge id="cpu" label="CPU" pct={info.cpu.percent} detail={`load ${info.load.map((x) => x.toFixed(2)).join(' ')}`} />
              <Gauge id="ram" label="RAM" pct={info.mem.percent} detail={`${bytes(info.mem.usedKb * 1024)} of ${bytes(info.mem.totalKb * 1024)}`} />
              {info.mem.swapTotalKb > 0 && <Gauge id="swap" label="Swap" pct={(info.mem.swapUsedKb / info.mem.swapTotalKb) * 100} detail={`${bytes(info.mem.swapUsedKb * 1024)} of ${bytes(info.mem.swapTotalKb * 1024)}`} />}
            </div>
            <div className="card sys-card" data-card="disks">
              <h4>Disks</h4>
              {info.disks.map((d) => <Gauge key={d.path} id={`disk:${d.path}`} label={`${d.label} (${d.path})`} pct={d.percent} detail={`${bytes(d.usedBytes)} of ${bytes(d.totalBytes)}`} />)}
              {!info.disks.length && <span className="muted">No disks reported.</span>}
            </div>
            <div className="card sys-card">
              <h4>Services</h4>
              <div className="pills">
                {Object.entries(info.services).map(([n, s]) => <span key={n} className={`status ${svcClass(s)}`} title={`systemctl is-active ${n}: ${s}`}>{n} · {s}</span>)}
              </div>
              <h4 style={{ marginTop: 14 }}>Docker</h4>
              {!info.docker.installed ? <span className="muted">Docker is not installed on this machine.</span>
                : !info.docker.containers.length ? <span className="muted">Docker is installed; no containers running.</span>
                : (
                  <table className="sys-table"><thead><tr><th>Name</th><th>Image</th><th>Status</th></tr></thead>
                    <tbody>{info.docker.containers.map((c) => <tr key={c.id}><td>{c.name}</td><td>{c.image}</td><td title={c.ports}>{c.status}</td></tr>)}</tbody></table>
                )}
            </div>
            <div className="card sys-card" data-card="codeworks">
              <h4>CodeWorks health</h4>
              <dl className="kv">
                <dt>Hook events received</dt><dd>{info.codeworks.hookEvents}</dd>
                <dt>Last hook</dt><dd>{info.codeworks.lastHookAt ? `${ago(info.codeworks.lastHookAt)} ago` : 'none yet'}</dd>
                <dt>WebSocket clients</dt><dd>{info.codeworks.wsClients}</dd>
                <dt>Terminal clients</dt><dd>{info.codeworks.termClients}</dd>
                <dt>Events stored</dt><dd>{info.codeworks.events.toLocaleString()}</dd>
                <dt>Database size</dt><dd>{bytes(info.codeworks.dbBytes)}</dd>
                <dt>Server uptime</dt><dd>{dur(info.codeworks.uptimeSec)}</dd>
                <dt>Last error</dt>
                <dd style={info.codeworks.lastError ? { color: 'var(--error)' } : undefined}>{info.codeworks.lastError ? `${info.codeworks.lastError.message} (${ago(info.codeworks.lastError.at)} ago)` : 'none'}</dd>
              </dl>
            </div>
            <div className="card sys-card" style={{ gridColumn: '1 / -1' }}>
              <h4>Top processes by CPU</h4>
              <table className="sys-table" data-table="procs">
                <thead><tr><th className="num">PID</th><th>User</th><th>Command</th><th className="num">CPU%</th><th className="num">MEM%</th><th className="num">Elapsed</th></tr></thead>
                <tbody>{info.processes.map((p) => <tr key={p.pid}><td className="num">{p.pid}</td><td>{p.user}</td><td>{p.command}</td><td className="num">{p.cpu.toFixed(1)}</td><td className="num">{p.mem.toFixed(1)}</td><td className="num">{p.elapsed}</td></tr>)}</tbody>
              </table>
            </div>
            <Slot name="system.card" props={{}} />
          </div>
        )}
      </div>
    </div>
  );
}
