import { useEffect, useState } from 'react';
import { api } from '../../lib/api';

interface Item { what: string; label: string; verdict: 'ok' | 'tight' | 'short' | 'unknown'; freeMb: number; needMb: number | null; sentence: string | null }
interface Reading { ok: boolean; totalMb: number; freeMb: number; swapPercent: number; items: Item[] }

const gb = (mb: number): string => `${Math.round((mb / 1024) * 10) / 10} GB`;
export function isReading(v: unknown): v is Reading {
  const r = v as Reading | null;
  return !!r && typeof r === 'object' && typeof r.ok === 'boolean' && typeof r.freeMb === 'number' && typeof r.totalMb === 'number' && Array.isArray(r.items);
}

/**
 * System pane card (slot system.card): the memory free right now and, for Chrome, whether there is room. It warns and never
 * blocks. Asked when the pane opens and every 30 seconds while it shows.
 */
export default function HeadroomCard() {
  const [r, setR] = useState<Reading | null>(null);
  useEffect(() => {
    let gone = false;
    const look = async () => { try { const v = await api<unknown>('/api/memory-headroom'); if (!gone) setR(isReading(v) ? v : null); } catch { if (!gone) setR(null); } };
    void look();
    const t = setInterval(() => { if (!document.hidden) void look(); }, 30_000);
    return () => { gone = true; clearInterval(t); };
  }, []);
  const chrome = r?.items.find((i) => i.what === 'browser');
  return (
    <div className="card sys-card" data-card="memory-headroom" role="region" aria-label="Memory headroom">
      <h4>Memory headroom</h4>
      {!r || !r.ok ? <span className="muted">Memory can't be read on this server.</span> : (
        <>
          <div>About <strong>{gb(r.freeMb)}</strong> of {gb(r.totalMb)} is free right now.</div>
          {chrome?.needMb != null && (
            <div className="muted" style={{ fontSize: 12, marginTop: 4 }} data-testid="headroom-chrome">
              {chrome.verdict === 'ok' ? `Enough room for the Browser window (Chrome needs about ${gb(chrome.needMb)}).` : chrome.sentence}
            </div>
          )}
          <div className="muted" style={{ fontSize: 12, marginTop: 4 }}>It only tells when something heavy is about to start; it never stops anything from starting.</div>
        </>
      )}
    </div>
  );
}
