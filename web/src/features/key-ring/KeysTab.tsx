import { useCallback, useEffect, useRef, useState } from 'react';
import { api } from '../../lib/api';
import { openHelp } from '../../help/open';
import { useApp } from '../../store/app';
import { pageHidden } from '../../win/parts/statusLine';
import { when } from '../../panels/Files/restoreWords';
import type { SlotProps } from '../types';
import { KIND_LABELS, STATE_LABELS, cleanCards, rotation, rotateWords, today, type KeyCard, type KeyState } from './keyRing';

/**
 * The Dev Console's Keys tab (server: server/src/features/key-ring/). Every key a console job of this project
 * recorded, newest first: what it is, where it is kept, what it can do and its rotate-by day, with the ones past that day
 * marked. A key's value is never kept on a card or in the History. The owner can set or clear the rotate-by day and mark a key rotated,
 * deleted or in use again; nothing is rotated or deleted for him. Read and changed only through the person-only routes.
 */

/** How often an open tab asks again while the page shows (a new card also arrives with the job's console_job message). */
export const KEYS_POLL_MS = 30_000;

export default function KeysTab({ project }: SlotProps['devconsole.tab']) {
  const [cards, setCards] = useState<KeyCard[] | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState('');
  const [dates, setDates] = useState<Record<string, string>>({});
  const lastEvent = useApp((a) => a.consoleVersion);
  const seq = useRef(0);

  const load = useCallback(async () => {
    const n = ++seq.current;
    try {
      const r = await api<unknown>('/api/key-ring/list', { body: { project } });
      if (n === seq.current) { setCards(cleanCards(r)); setError(''); }
    } catch (e) { if (n === seq.current) setError((e as Error).message); }
  }, [project]);
  useEffect(() => { setCards(null); setError(''); }, [project]);
  useEffect(() => { void load(); }, [load, lastEvent]);
  useEffect(() => {
    const h = setInterval(() => { if (!pageHidden()) void load(); }, KEYS_POLL_MS);
    return () => clearInterval(h);
  }, [load]);

  const edit = async (c: KeyCard, change: { rotateBy?: string | null; state?: KeyState }) => {
    setBusy(c.id);
    try {
      await api('/api/key-ring/edit', { body: { project, card: c.id, ...change } });
      setDates((d) => { const n = { ...d }; delete n[c.id]; return n; });
      await load();
    } catch (e) { setError((e as Error).message); }
    setBusy('');
  };

  const day = today();
  const past = (cards ?? []).filter((c) => rotation(c, day) === 'past').length;
  return (
    <div data-testid="keyring" style={{ display: 'flex', flexDirection: 'column', height: '100%', minHeight: 0 }}>
      <div className="files-head">
        <b className="grow">Keys this project&apos;s console jobs made</b>
        <button className="btn sm" onClick={() => void load()}>⟳ Reload</button>
        <button className="btn sm ghost" onClick={() => openHelp('key-ring')}>How it works</button>
      </div>
      <div className="files-banner info" data-testid="keyring-what">
        Recorded by console jobs only: a key made by hand, or outside a console job, is not here. Each card says where a key is kept and
        what it can do, never the key itself. A card is what the helper recorded, not a check that the key is safe.
      </div>
      {error && <div className="files-banner warn" role="alert" data-testid="keyring-error">{error}<button className="btn sm ghost" aria-label="Close" onClick={() => setError('')}>×</button></div>}
      {cards && past > 0 && <div className="files-banner warn" role="status" data-testid="keyring-past">{past} key{past === 1 ? ' is' : 's are'} past {past === 1 ? 'its' : 'their'} rotate-by day.</div>}
      {!cards && !error && <div className="empty">Loading…</div>}
      {cards && cards.length === 0 && (
        <div className="empty" data-testid="keyring-empty">
          <h3>No keys recorded yet</h3>
          When a console job makes a key for this project (an API key, a service account file, a signing key), the helper records here
          where it put it and what it can do.
        </div>
      )}
      {cards && cards.length > 0 && (
        <div className="files-list" style={{ flex: 1, overflow: 'auto' }} role="list" aria-label="Keys, newest first">
          {cards.map((c) => {
            const r = rotation(c, day);
            const date = dates[c.id] ?? c.rotateBy ?? '';
            return (
              <div key={c.id} role="listitem" className="files-row" data-testid={`key-${c.id}`} data-rotation={r} data-state={c.state}
                style={{ display: 'flex', flexDirection: 'column', alignItems: 'stretch', gap: 2, padding: '6px 8px', opacity: c.state === 'active' ? 1 : 0.7 }}>
                <span>
                  <b>{c.name}</b> · {KIND_LABELS[c.kind]} · {STATE_LABELS[c.state]}
                  {r === 'past' && <span className="badge warn" style={{ marginLeft: 6 }}>Past its rotate-by day</span>}
                </span>
                <span className="sub">{[c.site, c.consoleProject].filter(Boolean).join(' · ') || 'Site not given'}</span>
                <span>Kept in: <span className="mono">{c.where}</span></span>
                <span>Can: {c.can}</span>
                <span className="sub" data-testid={`key-${c.id}-rotate`}>{rotateWords(c, day)}</span>
                <span className="sub">Recorded {when(c.createdAt)} by console job {c.jobId}</span>
                <span style={{ display: 'flex', flexWrap: 'wrap', gap: 6, alignItems: 'center', marginTop: 2 }}>
                  <input type="date" value={date} aria-label={`Rotate-by day for ${c.name}`} onChange={(e) => setDates((d) => ({ ...d, [c.id]: e.target.value }))} />
                  <button className="btn sm" disabled={!!busy || !date || date === c.rotateBy} onClick={() => void edit(c, { rotateBy: date })} data-testid={`key-${c.id}-save-date`}>Save day</button>
                  {c.rotateBy && <button className="btn sm ghost" disabled={!!busy} onClick={() => void edit(c, { rotateBy: null })}>Clear day</button>}
                  {c.state !== 'rotated' && <button className="btn sm" disabled={!!busy} onClick={() => void edit(c, { state: 'rotated' })} data-testid={`key-${c.id}-rotated`}>Mark rotated</button>}
                  {c.state !== 'deleted' && <button className="btn sm" disabled={!!busy} onClick={() => void edit(c, { state: 'deleted' })}>Mark deleted</button>}
                  {c.state !== 'active' && <button className="btn sm ghost" disabled={!!busy} onClick={() => void edit(c, { state: 'active' })}>Mark in use</button>}
                </span>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
