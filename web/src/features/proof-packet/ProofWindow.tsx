import { useCallback, useEffect, useState } from 'react';
import { api } from '../../lib/api';
import { openHelp } from '../../help/open';
import { when } from '../../panels/Files/restoreWords';
import type { WindowProps } from '../types';

/**
 * The Proof window (server: server/src/features/proof-packet/). For this session: record its Browser windows (or
 * stop), take a picture of them now, and see what a packet would hold, what was NOT verified first; tick what goes in and
 * make the packet. Saved packets open as a page in a new tab (it runs nothing), and can be deleted. Nothing leaves the server
 * unless the owner moves a file himself.
 */

type Result = 'passed' | 'failed' | 'unknown';
interface Run { label: string; kind: 'test' | 'build'; at: number; result: Result; tail: string; times: number }
interface Include { tests: boolean; changes: boolean; pictures: boolean; recording: boolean }
export interface Preview {
  runs: { runs: Run[]; lastEditAt: number | null; read: boolean };
  changes: { files: Array<{ path: string; add: number | null; del: number | null; untracked?: boolean }>; uncommitted: number; commits: Array<{ hash: string; subject: string }>; none?: string };
  recording: { on: boolean; frames: number; full?: string; skipped?: string };
  pictures: number;
  frames: number;
  notVerified: string[];
  include: Include;
}
interface Packet { id: string; at: number; notVerified: string[]; files: string[]; video: boolean; bytes: number }

const enc = encodeURIComponent;
const RESULT: Record<Result, string> = { passed: 'passed', failed: 'failed', unknown: 'result not understood' };
const PART_WORDS: Record<keyof Include, string> = { tests: 'Tests and builds', changes: 'The changes', pictures: 'Pictures', recording: 'The recording' };
const mb = (n: number) => `${Math.max(0.1, Math.round(n / 104857.6) / 10)} MB`;

export default function ProofWindow({ session }: WindowProps) {
  const [p, setP] = useState<Preview | null>(null);
  const [packets, setPackets] = useState<Packet[]>([]);
  const [inc, setInc] = useState<Include | null>(null);
  const [msg, setMsg] = useState<{ text: string; kind: 'info' | 'error' } | null>(null);
  const [busy, setBusy] = useState('');
  const fail = (e: unknown) => setMsg({ text: (e as Error).message, kind: 'error' });
  const load = useCallback(async () => {
    try {
      const r = await api<{ preview?: Preview; packets?: Packet[] }>(`/api/proof-packet?session=${enc(session.id)}`);
      if (r?.preview) { setP(r.preview); setInc((cur) => cur ?? r.preview!.include); }
      setPackets(Array.isArray(r?.packets) ? r.packets : []);
    } catch (e) { fail(e); }
  }, [session.id]);
  useEffect(() => { void load(); }, [load]);
  // While recording, read again every few seconds: the count moves, and the recorder can stop itself at its limit.
  const recOn = !!p?.recording.on;
  useEffect(() => {
    if (!recOn) return;
    const h = setInterval(() => void load(), 3000);
    return () => clearInterval(h);
  }, [recOn, load]);
  const act = async (what: string, fn: () => Promise<unknown>, done?: string | ((r: unknown) => string)) => {
    setBusy(what); setMsg(null);
    try { const r = await fn(); if (done) setMsg({ text: typeof done === 'function' ? done(r) : done, kind: 'info' }); await load(); } catch (e) { fail(e); }
    setBusy('');
  };
  if (session.host) return <div className="empty">The Proof window isn&apos;t available for sessions on other boxes yet.</div>;
  const rec = p?.recording;
  return (
    <div data-testid="proof" style={{ display: 'flex', flexDirection: 'column', gap: 6, padding: 8, height: '100%', minHeight: 0, overflow: 'auto' }}>
      <div className="files-head">
        <b className="grow">Proof packet</b>
        <button className="btn sm" onClick={() => void load()} disabled={!!busy}>⟳ Reload</button>
        <button className="btn sm ghost" onClick={() => openHelp('proof')}>How it works</button>
      </div>
      {msg && <div className={`files-banner ${msg.kind === 'error' ? 'warn' : 'info'}`} role="status">{msg.text}<button className="btn sm ghost" aria-label="Close" onClick={() => setMsg(null)}>×</button></div>}
      {!p && !msg && <div className="empty">Reading the session…</div>}
      {p && (
        <>
          <div className="files-banner info" style={{ display: 'flex', gap: 6, alignItems: 'center', flexWrap: 'wrap' }} data-testid="proof-recording">
            <span className="grow">
              {rec?.on ? `Recording this session's Browser windows: ${rec.frames} frame${rec.frames === 1 ? '' : 's'} so far.` : rec?.full ?? 'Not recording. Recording keeps what this session\'s Browser windows show while they are open, two pictures a second.'}
              {rec?.on && rec.skipped ? ` Not kept just now: ${rec.skipped}.` : ''}
            </span>
            <button className="btn sm" disabled={!!busy} data-testid="proof-record" onClick={() => void act('record', () => api('/api/proof-packet/record', { body: { session: session.id, on: !rec?.on } }))}>{rec?.on ? 'Stop recording' : 'Record the Browser window'}</button>
            <button className="btn sm" disabled={!!busy} data-testid="proof-picture" onClick={() => void act('picture', () => api<{ taken: number; refused?: string[] }>('/api/proof-packet/picture', { body: { session: session.id } }),
              (r) => { const x = r as { taken: number; refused?: string[] }; return `${x.taken === 1 ? 'Picture taken' : `${x.taken} pictures taken`}.${x.refused?.length ? ` Not taken: ${[...new Set(x.refused)].join('; ')}.` : ''}`; })}>Take a picture now</button>
          </div>
          <h3 style={{ margin: '4px 0' }}>What was not verified</h3>
          {p.notVerified.length
            ? <ul data-testid="proof-not-verified" style={{ margin: 0 }}>{p.notVerified.map((x) => <li key={x}>{x}</li>)}</ul>
            : <p style={{ margin: 0 }} data-testid="proof-not-verified">CodeWorks&apos;s rules found nothing missing. That is not proof the work is right.</p>}
          <h3 style={{ margin: '4px 0' }}>Tests and builds</h3>
          {!p.runs.runs.length ? <p style={{ margin: 0 }}>None were run in this session.</p> : (
            <ul style={{ margin: 0 }} data-testid="proof-runs">
              {p.runs.runs.map((r) => (
                <li key={r.label}>
                  <span className="mono">{r.label}</span>: {RESULT[r.result]}, {when(r.at)}{p.runs.lastEditAt !== null && r.at < p.runs.lastEditAt ? ' (before the last edit)' : ''}{r.times > 1 ? ` · ran ${r.times} times` : ''}
                </li>
              ))}
            </ul>
          )}
          <h3 style={{ margin: '4px 0' }}>What changed since the session began</h3>
          <p style={{ margin: 0 }} data-testid="proof-changes">{p.changes.none ?? `${p.changes.files.length} file${p.changes.files.length === 1 ? '' : 's'} changed, ${p.changes.uncommitted} not committed yet, ${p.changes.commits.length} commit${p.changes.commits.length === 1 ? '' : 's'}.`}</p>
          <p style={{ margin: 0 }}>Pictures: {p.pictures} · Recording: {p.frames} frame{p.frames === 1 ? '' : 's'}</p>
          {inc && (
            <fieldset style={{ padding: '4px 10px' }}>
              <legend>What goes in the packet</legend>
              {(Object.keys(PART_WORDS) as Array<keyof Include>).map((k) => (
                <label key={k} style={{ marginRight: 12 }}>
                  <input type="checkbox" checked={inc[k]} data-testid={`proof-inc-${k}`} onChange={(e) => setInc({ ...inc, [k]: e.target.checked })} /> {PART_WORDS[k]}
                </label>
              ))}
            </fieldset>
          )}
          <div>
            <button className="btn" disabled={!!busy || !inc} data-testid="proof-make" onClick={() => void act('make', () => api<{ recordingStopped?: boolean }>('/api/proof-packet', { body: { session: session.id, include: inc } }),
              (r) => ((r as { recordingStopped?: boolean }).recordingStopped ? 'Packet made. The recording was still running: it was stopped, and what it kept is in the packet.' : 'Packet made.'))}>
              {busy === 'make' ? 'Making the packet…' : 'Make the packet'}
            </button>
            <span className="sub"> Pictures and videos can show names and data on a page and can&apos;t be masked: look before you share a packet.</span>
          </div>
        </>
      )}
      <h3 style={{ margin: '8px 0 4px' }}>Saved packets</h3>
      {!packets.length ? <p style={{ margin: 0 }}>None yet.</p> : (
        <ul style={{ margin: 0, paddingLeft: 18 }} data-testid="proof-packets">
          {packets.map((k) => (
            <li key={k.id}>
              {when(k.at)} · {k.notVerified.length} not verified · {mb(k.bytes)}{' '}
              <a href={`/api/proof-packet/files/${enc(k.id)}/index.html`} target="_blank" rel="noreferrer noopener">Open</a>
              {k.video && <> · <a href={`/api/proof-packet/files/${enc(k.id)}/video.mp4`} target="_blank" rel="noreferrer noopener">Video</a></>}
              {' '}<button className="btn sm ghost" disabled={!!busy} data-testid={`proof-delete-${k.id}`} onClick={() => void act('delete', () => api(`/api/proof-packet/${enc(k.id)}`, { method: 'DELETE' }), 'Packet deleted.')}>Delete</button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
