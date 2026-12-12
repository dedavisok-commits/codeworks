import { useState } from 'react';
import { api } from '../../lib/api';

export interface Row { id: string; title: string; state: 'ok' | 'look' | 'broken' | 'unknown' | 'na'; what: string; fix: string }
interface Report { at: number; rows: Row[]; notChecked: string[] }

export const STATE_WORDS: Record<Row['state'], string> = { ok: 'Fine', look: 'Worth a look', broken: 'Broken', unknown: "Can't tell", na: 'Not used here' };
const COLOR: Record<Row['state'], string | undefined> = { ok: 'var(--working)', look: 'var(--needs)', broken: 'var(--error)', unknown: undefined, na: undefined };

/** The server's answer, checked so a partial one never throws in the card. */
export function isReport(v: unknown): v is Report {
  const r = v as Report | null;
  return !!r && typeof r === 'object' && typeof r.at === 'number' && Array.isArray(r.notChecked) && Array.isArray(r.rows)
    && r.rows.every((x) => !!x && typeof x.id === 'string' && typeof x.title === 'string' && typeof x.what === 'string' && x.state in STATE_WORDS);
}

/**
 * System pane card (slot system.card): Box Doctor. It checks only when asked (the button), shows each check as a row with a plain
 * word and what to do, and offers the masked report as a download. A fine row means that one check passed, not that the server is
 * fine, and the card says what is not checked.
 */
export default function BoxDoctorCard() {
  const [rep, setRep] = useState<Report | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const run = async () => {
    setBusy(true);
    try {
      const v = await api<unknown>('/api/box-doctor');
      if (isReport(v)) { setRep(v); setErr(''); } else setErr('The check came back in a shape this page does not know.');
    } catch (e) { setErr((e as Error).message); } finally { setBusy(false); }
  };
  const download = async () => {
    setBusy(true);
    try {
      const res = await fetch('/api/box-doctor/bundle', { credentials: 'same-origin' });
      if (!res.ok) {
        const body = await res.json().catch(() => ({})) as { error?: string };
        throw new Error(body.error ?? `The report could not be made (${res.status}).`);
      }
      const url = URL.createObjectURL(await res.blob());
      const a = document.createElement('a');
      a.href = url; a.download = `box-doctor-${new Date().toISOString().slice(0, 10).replace(/-/g, '')}.txt`;
      document.body.appendChild(a); a.click(); a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 10_000);
      setErr('');
    } catch (e) { setErr((e as Error).message); } finally { setBusy(false); }
  };
  const bad = rep ? rep.rows.filter((r) => r.state === 'broken').length : 0;
  const look = rep ? rep.rows.filter((r) => r.state === 'look').length : 0;
  return (
    <div className="card sys-card" style={{ gridColumn: '1 / -1' }} data-card="box-doctor" role="region" aria-label="Box Doctor">
      <h4>
        <span>Box Doctor</span>
        <span style={{ display: 'flex', gap: 4 }}>
          <button className="btn sm" disabled={busy} onClick={() => void run()}>{rep ? 'Check again' : 'Check this server'}</button>
          {rep && <button className="btn sm" disabled={busy} onClick={() => void download()} data-testid="doctor-download">Download the report</button>}
        </span>
      </h4>
      {err && <div role="alert" style={{ color: 'var(--error)', fontSize: 12 }}>{err}</div>}
      {!rep ? <span className="muted">Checks this server's hooks, disk, tmux, Claude Code, Chrome, services, tunnel and security updates when you press the button, and says what to do about each. It changes nothing.</span> : (
        <>
          <div data-testid="doctor-summary" style={{ marginBottom: 6 }}>{bad ? `${bad} broken` : 'Nothing broken'}{look ? `, ${look} worth a look` : ''}.</div>
          <ul style={{ listStyle: 'none', padding: 0, margin: 0 }} data-testid="doctor-rows">
            {rep.rows.map((r) => (
              <li key={r.id} style={{ padding: '3px 0' }} data-row={r.id}>
                <strong>{r.title}</strong>{': '}
                <span style={{ color: COLOR[r.state], fontWeight: 600 }}>{STATE_WORDS[r.state]}</span>
                <div style={{ fontSize: 12 }}>{r.what}</div>
                {r.fix && <div className="muted" style={{ fontSize: 12 }}>What to do: {r.fix}</div>}
              </li>
            ))}
          </ul>
          <div className="muted" style={{ fontSize: 12, marginTop: 6 }}>A fine row means that one check passed, not that everything is fine. Not checked: {rep.notChecked.join('; ')}.</div>
          <div className="muted" style={{ fontSize: 12 }}>The report holds these rows and nothing else (no project, session or file names, and no paths other than the disks' mount points), with secrets masked. CodeWorks sends it nowhere: you choose whether to share it.</div>
        </>
      )}
    </div>
  );
}
