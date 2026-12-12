import { useCallback, useEffect, useRef, useState } from 'react';
import { api } from '../../lib/api';
import { RANGE_WORDS, isHistory, linePath, type History, type RangeName } from './chart';

const W = 300;
const H = 60;
const COLORS = ['var(--working)', 'var(--needs)', 'var(--error)', '#7aa2f7'];
const RANGES: RangeName[] = ['day', 'week', 'month'];
const LABEL: Record<RangeName, string> = { day: 'Day', week: 'Week', month: 'Month' };

function Chart({ title, series }: { title: string; series: Array<{ name: string; values: Array<number | null> }> }) {
  const any = series.some((s) => s.values.some((v) => v !== null));
  const last = series.map((s) => [...s.values].reverse().find((v) => v !== null)).map((v, i) => (v === undefined ? null : `${series[i].name} ${v}%`)).filter(Boolean).join(' · ');
  return (
    <figure style={{ margin: '6px 0 10px' }} data-chart={title}>
      <figcaption style={{ fontSize: 12, display: 'flex', justifyContent: 'space-between', gap: 8 }}><span>{title}</span><span className="muted">{last || 'no readings'}</span></figcaption>
      <svg viewBox={`0 0 ${W} ${H}`} width="100%" height={H} preserveAspectRatio="none" role="img" aria-label={`${title}, percent over time${any ? '' : ', no readings in this range'}`} style={{ background: 'var(--bg)', border: '1px solid var(--border)', borderRadius: 4 }}>
        <line x1="0" x2={W} y1={H / 2} y2={H / 2} stroke="var(--border)" strokeDasharray="3 4" strokeWidth="1" vectorEffect="non-scaling-stroke" />
        {series.map((s, i) => <path key={s.name} d={linePath(s.values, W, H)} fill="none" stroke={COLORS[i % COLORS.length]} strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" vectorEffect="non-scaling-stroke" />)}
      </svg>
    </figure>
  );
}

/**
 * System pane card (slot system.card): small line charts of CPU, memory and swap, and each disk, for the last day, week or month.
 * A stretch with no readings is a gap in the line (CodeWorks or the server was off), never a flat line. The charts are plain SVG.
 */
export default function HistoryCard() {
  const [range, setRange] = useState<RangeName>('day');
  const [h, setH] = useState<History | null>(null);
  const [err, setErr] = useState('');
  const root = useRef<HTMLDivElement>(null);
  const load = useCallback(async () => {
    try {
      const v = await api<unknown>(`/api/server-health/history?range=${range}`);
      if (!isHistory(v)) throw new Error('The history came back in a shape this page does not know.');
      setH(v); setErr('');
    } catch (e) { setErr((e as Error).message); }
  }, [range]);
  useEffect(() => {
    void load();
    const t = setInterval(() => { if (!document.hidden) void load(); }, 60_000);
    return () => clearInterval(t);
  }, [load]);

  const disks = h ? [...new Set(h.points.flatMap((p) => (p ? Object.keys(p.disks) : [])))] : [];
  return (
    <div className="card sys-card" style={{ gridColumn: '1 / -1' }} data-card="health-history" ref={root} aria-label="Health history">
      <h4>
        <span>History</span>
        <span role="group" aria-label="History range" style={{ display: 'flex', gap: 4 }}>
          {RANGES.map((r) => <button key={r} className="btn sm" aria-pressed={r === range} disabled={r === range} onClick={() => setRange(r)}>{LABEL[r]}</button>)}
        </span>
      </h4>
      {err && <div style={{ color: 'var(--error)', fontSize: 12 }}>{err}</div>}
      {!h ? <span className="muted">Loading the history…</span> : h.readings === 0 ? (
        <span className="muted">No readings yet. CodeWorks takes one a minute; the first charts appear after a few.</span>
      ) : (
        <>
          <Chart title="CPU" series={[{ name: 'CPU', values: h.points.map((p) => p?.cpu ?? null) }]} />
          <Chart title="Memory and swap" series={[{ name: 'Memory', values: h.points.map((p) => p?.mem ?? null) }, { name: 'Swap', values: h.points.map((p) => p?.swap ?? null) }]} />
          {disks.length > 0 && <Chart title="Disks" series={disks.map((d) => ({ name: d, values: h.points.map((p) => p?.disks[d] ?? null) }))} />}
          <div className="muted" style={{ fontSize: 12 }} data-testid="health-kills">
            {h.kernelKills === null ? "The kernel's out-of-memory count can't be read on this server, so nothing is said about programs stopped for using too much memory."
              : h.kernelKills === 0 ? `The kernel stopped no program for using too much memory in ${RANGE_WORDS[h.range]}.`
              : `The kernel stopped ${h.kernelKills} program${h.kernelKills === 1 ? '' : 's'} for using too much memory in ${RANGE_WORDS[h.range]}; its log names them.`}
          </div>
          <div className="muted" style={{ fontSize: 12 }}>
            {RANGE_WORDS[h.range][0].toUpperCase() + RANGE_WORDS[h.range].slice(1)}, {h.readings} readings, one point per {Math.round(h.step / 60_000)} minutes; a break in a line means nothing was read then. CodeWorks reads this server from inside it, so if the server or CodeWorks is down nothing is read and nothing is told: this is not an outside check.
          </div>
        </>
      )}
    </div>
  );
}
