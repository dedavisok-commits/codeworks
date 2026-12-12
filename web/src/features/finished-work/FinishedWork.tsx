import { useState } from 'react';
import { openHelp } from '../../help/open';
import { ResumeSplit } from '../../win/parts/ResumeSplit';
import { openSheet } from '../../win/parts/actions';
import { useApp } from '../../store/app';
import { age, ago, PARK_CHOICES, SPLIT_LINE, sessionNote, waited } from './text';
import { finishedPost, useFinished, type FinishedCard } from './useFinished';

/**
 * The Finished work window (server: server/src/features/finished-work/). One card per finished job across projects,
 * grouped by project, oldest first: what was asked, what changed, and what CodeWorks could not see verified (worded as what it
 * saw, never as a verdict). Land, Send back and Park act only on a press. A window shows every project's cards; it is not
 * tied to the session it sits in.
 */

interface Reply { landed?: boolean; merged?: boolean; changed?: boolean; note?: string; uncommitted?: number; copy?: boolean; conflict?: string[]; into?: string; queued?: boolean; sent?: boolean; live?: boolean }
type Msg = { text: string; kind: 'info' | 'error' };

function CardView({ c, now, reload }: { c: FinishedCard; now: number; reload: () => Promise<void> }) {
  const known = useApp((s) => s.sessions.some((x) => x.id === c.sessionId));
  const [mode, setMode] = useState<'' | 'send' | 'park' | 'commit'>('');
  const [note, setNote] = useState('');
  const [park, setPark] = useState(PARK_CHOICES[1].key);
  const [msg, setMsg] = useState<Msg | null>(null);
  const [busy, setBusy] = useState(false);
  const run = async <T,>(f: () => Promise<T>, done: (r: T) => Msg | null) => {
    setBusy(true); setMsg(null);
    try { const r = await f(); setMsg(done(r)); await reload(); } catch (e) { setMsg({ text: (e as Error).message, kind: 'error' }); }
    setBusy(false);
  };
  const land = (anyway = false) => run(() => finishedPost<Reply>('land', { id: c.id, lastEvent: c.lastEvent, anyway }), (r) => {
    if (r.landed) { setMode(''); return { text: r.note ?? 'Landed. This card is dealt with.', kind: 'info' }; }
    if (r.changed) return { text: r.note ?? 'The job changed meanwhile; look at it again.', kind: 'error' };
    if (r.conflict) return { text: `The merge clashed in ${r.conflict.join(', ')} and was undone, so the project is as it was. Send it back to fix the clash, or merge it by hand.`, kind: 'error' };
    if (r.uncommitted) { setMode('commit'); return { text: r.copy ? `The copy has ${r.uncommitted} changed ${r.uncommitted === 1 ? 'file' : 'files'} not committed yet. Only commits are merged.` : `${r.uncommitted} changed ${r.uncommitted === 1 ? 'file is' : 'files are'} not committed yet.`, kind: 'info' }; }
    return null;
  });
  const live = !!c.session?.live;
  const unseen = c.status === 'parked' ? `Parked until ${new Date(c.parkedUntil ?? 0).toLocaleDateString([], { weekday: 'short', month: 'short', day: 'numeric' })}` : c.status === 'sent_back' ? 'Sent back, waiting for Claude to finish again' : `Finished ${ago(c.lastAt, now)}, waiting ${waited(c.firstAt, now)}`;
  return (
    <section data-testid="finished-card" data-card={c.id} aria-label={`Finished job: ${c.label}`} style={{ display: 'grid', gap: 4, padding: 8, border: '1px solid var(--colorNeutralStroke2, #8884)', borderRadius: 6 }}>
      <div className="row" style={{ flexWrap: 'wrap', gap: 6 }}>
        <strong>{c.label}</strong>
        <span className="muted" style={{ fontSize: 12 }}>{unseen}</span>
        {c.copy && <span className="chip" title="This job ran in its own copy of the project">own copy</span>}
        {c.status === 'reviewed' && <span className="chip">dealt with{c.note ? `: ${c.note}` : ''}</span>}
      </div>
      {c.facts.asked && <div style={{ fontSize: 13 }}><b>Asked:</b> {c.facts.asked}</div>}
      <div style={{ fontSize: 13 }}><b>Changed:</b> {c.line}{c.facts.files.length > 0 && <>: <span>{c.facts.files.slice(0, 6).map((f) => f.path).join(', ')}{c.facts.fileCount > 6 ? `, and ${c.facts.fileCount - 6} more` : ''}</span></>}</div>
      {c.facts.commits.length > 0 && <div style={{ fontSize: 13 }}><b>Commits:</b> {c.facts.commits.slice(-3).map((m) => `${m.hash.slice(0, 7)} ${m.message}`).join('; ')}</div>}
      {c.facts.reply && <details><summary style={{ cursor: 'pointer', fontSize: 13 }}>What Claude said at the end</summary><div style={{ whiteSpace: 'pre-wrap', fontSize: 13 }}>{c.facts.reply}</div></details>}
      <div style={{ fontSize: 13 }}>
        <b>What CodeWorks could not see verified</b>{c.status === 'reviewed' ? ' (when it was last looked at)' : ''}:
        {c.notVerified.length === 0 ? <span> nothing on its list. That is what it saw, not a promise the work is right.</span> : <ul data-testid="finished-notverified" style={{ margin: '2px 0 0 18px', padding: 0 }}>{c.notVerified.map((m, i) => <li key={i}>{m}</li>)}</ul>}
      </div>
      {c.status !== 'reviewed' && (
        <div className="row" style={{ flexWrap: 'wrap', gap: 6 }}>
          <button className="btn sm" disabled={busy} data-testid="finished-land" onClick={() => void land()} title={c.copy ? 'Merge this job’s own copy into the project, then mark it dealt with' : 'Mark this job as looked at'}>{c.copy ? 'Land (merge)' : 'Land'}</button>
          <button className="btn sm" disabled={busy} data-testid="finished-send" onClick={() => setMode(mode === 'send' ? '' : 'send')} aria-expanded={mode === 'send'}>Send back…</button>
          <button className="btn sm" disabled={busy} data-testid="finished-park" onClick={() => setMode(mode === 'park' ? '' : 'park')} aria-expanded={mode === 'park'}>Park…</button>
          {c.status !== 'open' && <button className="btn sm ghost" disabled={busy} onClick={() => void run(() => finishedPost('unpark', { id: c.id }), () => null)} title="Put it back in the count now">Count it again</button>}
          {live && c.session && <button className="btn sm ghost" onClick={() => void openSheet({ sessionId: c.sessionId, tmux: c.session?.tmux ?? undefined, cwd: c.session!.cwd })}>Open session</button>}
          {!live && known && c.session && <ResumeSplit row={{ id: c.sessionId, cwd: c.session.cwd }} label="Resume session" appearance="subtle" onError={(m) => setMsg({ text: m, kind: 'error' })} />}
        </div>
      )}
      {c.status !== 'reviewed' && sessionNote(live, known) && <div className="muted" style={{ fontSize: 12 }}>{sessionNote(live, known)}</div>}
      {mode === 'commit' && (
        <div className="row" style={{ flexWrap: 'wrap', gap: 6 }}>
          <button className="btn sm" disabled={busy || !known} data-testid="finished-ask-commit" onClick={() => void run(() => finishedPost<Reply>('ask-commit', { id: c.id }), () => { setMode(''); return { text: 'Asked. The request is in the session’s Up next list and goes when it is free.', kind: 'info' }; })}>Ask Claude to commit</button>
          {!c.copy && <button className="btn sm ghost" disabled={busy} data-testid="finished-land-anyway" onClick={() => void land(true)}>Land anyway</button>}
        </div>
      )}
      {mode === 'send' && (
        <div style={{ display: 'grid', gap: 4 }}>
          <label style={{ fontSize: 13 }}>What should change?
            <textarea value={note} onChange={(e) => setNote(e.target.value)} rows={3} style={{ width: '100%' }} data-testid="finished-note" />
          </label>
          <div className="row" style={{ gap: 6 }}>
            <button className="btn sm" disabled={busy || !note.trim()} data-testid="finished-send-go" onClick={() => void run(() => finishedPost<Reply>('send-back', { id: c.id, lastEvent: c.lastEvent, note }), (r) => { setMode(''); setNote(''); return { text: r.live ? 'Sent. It is in the session’s Up next list and goes when Claude is free.' : 'Queued in Up next. The session has ended: resume it and the note goes.', kind: 'info' }; })}>Send</button>
            <button className="btn sm ghost" onClick={() => setMode('')}>Cancel</button>
          </div>
        </div>
      )}
      {mode === 'park' && (
        <div className="row" style={{ gap: 6, flexWrap: 'wrap' }}>
          <label style={{ fontSize: 13 }}>Hide it until{' '}
            <select value={park} onChange={(e) => setPark(e.target.value)} data-testid="finished-park-until">{PARK_CHOICES.map((p) => <option key={p.key} value={p.key}>{p.label}</option>)}</select>
          </label>
          <button className="btn sm" disabled={busy} data-testid="finished-park-go" onClick={() => void run(() => finishedPost('park', { id: c.id, lastEvent: c.lastEvent, until: Date.now() + (PARK_CHOICES.find((p) => p.key === park)?.ms ?? PARK_CHOICES[1].ms) }), () => { setMode(''); return { text: 'Parked. It leaves the count until then.', kind: 'info' }; })}>Park</button>
          <button className="btn sm ghost" onClick={() => setMode('')}>Cancel</button>
        </div>
      )}
      {msg && <div role={msg.kind === 'error' ? 'alert' : 'status'} style={{ fontSize: 13, color: msg.kind === 'error' ? 'var(--colorPaletteRedForeground1, #b91c1c)' : undefined }}>{msg.text}</div>}
    </section>
  );
}

export default function FinishedWork() {
  const { data, error, reload } = useFinished();
  const now = data?.now ?? Date.now();
  const byProject = new Map<string, FinishedCard[]>();
  for (const c of data?.cards ?? []) byProject.set(c.project, [...(byProject.get(c.project) ?? []), c]);
  const groups = [...byProject.entries()].sort((a, b) => Math.min(...a[1].map((c) => c.firstAt)) - Math.min(...b[1].map((c) => c.firstAt)));
  return (
    <div data-testid="finished-work" style={{ display: 'flex', flexDirection: 'column', gap: 8, padding: 8, height: '100%', minHeight: 0, overflow: 'auto' }}>
      <div className="files-head">
        <b className="grow">Finished work</b>
        {data && <span data-testid="finished-debt" className="muted" style={{ fontSize: 12 }}>{data.debt === 0 ? 'Nothing waiting for a look' : `${data.debt} waiting for a look${data.oldest ? `, oldest ${age(data.oldest, now)}` : ''}`}</span>}
        <button className="btn sm" onClick={() => void reload()}>⟳ Reload</button>
        <button className="btn sm ghost" onClick={() => openHelp('finished')}>How it works</button>
      </div>
      <div className="muted" style={{ fontSize: 12 }}>{SPLIT_LINE}</div>
      {error && <div role="alert">{error}</div>}
      {data && data.cards.length === 0 && <div className="empty"><h3>No finished work waiting</h3>When a session finishes a turn that changed files or made a commit, a card appears here, oldest first.</div>}
      {groups.map(([project, cards]) => (
        <div key={project} role="group" aria-label={`Project ${project}`} style={{ display: 'grid', gap: 6 }}>
          <b>{project}</b>
          {cards.map((c) => <CardView key={c.id} c={c} now={now} reload={reload} />)}
        </div>
      ))}
      {data && data.reviewed.length > 0 && (
        <details>
          <summary style={{ cursor: 'pointer' }}>Dealt with in the last 3 days ({data.reviewed.length})</summary>
          <div style={{ display: 'grid', gap: 6, marginTop: 6 }}>{data.reviewed.map((c) => <CardView key={c.id} c={c} now={now} reload={reload} />)}</div>
        </details>
      )}
    </div>
  );
}
