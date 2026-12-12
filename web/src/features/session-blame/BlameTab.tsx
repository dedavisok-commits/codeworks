import { useCallback, useEffect, useRef, useState } from 'react';
import { api } from '../../lib/api';
import { openHelp } from '../../help/open';
import { when } from '../../panels/Files/restoreWords';
import type { SlotProps } from '../types';
import { ordinal } from '../rewind/RewindTab';

/**
 * The Changes window's "Which session?" tab (server: server/src/features/session-blame/). Pick one of the project's
 * recent commits, or name a file and a line, and it says which session made that commit, how sure that is, what the session
 * was asked and the steps it took just before. It answers from short copies CodeWorks saved when each commit was made, kept
 * 180 days. "Forget this project's saved moments" deletes them.
 */

type Match = 'exact' | 'rewritten' | 'probably' | 'none';
export interface Answer {
  match: Match;
  commit: { hash: string; subject: string };
  moment?: { session: string; name: string; at: number; savedHash: string; branch: string; prompt: string; steps: string[]; mode?: string };
  transcript?: { exists: false } | { exists: true; fromNewest?: number; message?: number; of?: number };
  note: string;
  line?: number;
  path?: string;
}
interface Commit { hash: string; short: string; subject: string; ts: number }

const enc = encodeURIComponent;
export const MATCH_WORD: Record<Match, string> = {
  exact: 'Made by this session',
  rewritten: 'Rewritten from a commit this session made',
  probably: 'Probably this session',
  none: 'No session known',
};

export function AnswerCard({ a }: { a: Answer }) {
  return (
    <div className="files-banner info" style={{ display: 'block' }} data-testid="blame-answer" role="status">
      <div><b>{MATCH_WORD[a.match]}</b>{a.commit.hash ? <> · commit <span className="mono">{a.commit.hash.slice(0, 10)}</span> {a.commit.subject}</> : null}{a.path ? <> · {a.path}, line {a.line}</> : null}</div>
      <div className="sub">{a.note}</div>
      {a.moment && (
        <div style={{ marginTop: 6 }}>
          <div>Session <b>{a.moment.name}</b> · {when(a.moment.at)}{a.moment.branch ? ` · on ${a.moment.branch}` : ''}{a.moment.mode && a.moment.mode !== 'default' ? ` · mode ${a.moment.mode}` : ''}</div>
          <div className="sub" style={{ marginTop: 4 }}>What it was asked (the prompt that opened that turn):</div>
          <pre style={{ whiteSpace: 'pre-wrap', margin: 0, fontSize: 12, overflowWrap: 'anywhere' }} data-testid="blame-prompt">{a.moment.prompt || '(not known)'}</pre>
          {a.moment.steps.length > 0 && (
            <>
              <div className="sub" style={{ marginTop: 4 }}>Its last steps before the commit:</div>
              <ul style={{ margin: 0, paddingLeft: 18 }}>{a.moment.steps.map((s, i) => <li key={i} className="mono">{s}</li>)}</ul>
            </>
          )}
          <div className="sub" style={{ marginTop: 4 }} data-testid="blame-where">
            {a.transcript?.exists && !a.transcript.fromNewest
              ? "Claude Code still has that session's log, but this moment couldn't be placed in it: open a Replay window on that session to look for it."
              : a.transcript?.exists
              ? `In Claude Code's log of that session it is ${a.transcript.message && a.transcript.of ? `your message ${a.transcript.message} of ${a.transcript.of}` : `the ${ordinal(a.transcript.fromNewest ?? 0)} of your messages counted from the newest`}: open a Replay window on that session to see it.`
              : "Claude Code's log of that session is gone: this is CodeWorks' saved copy."}
          </div>
        </div>
      )}
    </div>
  );
}

export default function BlameTab({ cwd }: SlotProps['changes.tab']) {
  const [commits, setCommits] = useState<Commit[] | null>(null);
  const [answer, setAnswer] = useState<Answer | null>(null);
  const [file, setFile] = useState('');
  const [line, setLine] = useState('');
  const [msg, setMsg] = useState('');
  const [asking, setAsking] = useState(false);
  const [busy, setBusy] = useState(false);
  const fail = (e: unknown) => setMsg((e as Error).message);
  // Bumped when the project changes (the Changes window's project picker keeps this tab open): an answer, list or message for
  // an older project that comes back late is dropped instead of shown under the new one.
  const gen = useRef(0);

  const load = useCallback(async () => {
    const g = gen.current;
    try {
      const r = await api<{ commits?: Commit[] }>(`/api/git/log?project=${enc(cwd)}&limit=30`);
      if (g === gen.current) setCommits(Array.isArray(r?.commits) ? r.commits : []);
    } catch (e) { if (g === gen.current) { fail(e); setCommits([]); } }
  }, [cwd]);
  useEffect(() => { gen.current++; setAnswer(null); setMsg(''); setBusy(false); void load(); }, [load]);

  const ask = async (url: string) => {
    const g = gen.current;
    setBusy(true); setMsg(''); setAnswer(null);
    try { const a = await api<Answer>(url); if (g === gen.current) setAnswer(a); } catch (e) { if (g === gen.current) fail(e); }
    if (g === gen.current) setBusy(false);
  };
  const forget = async () => {
    const g = gen.current;
    setAsking(false); setBusy(true);
    try { const r = await api<{ forgotten: number }>(`/api/session-blame?project=${enc(cwd)}`, { method: 'DELETE' }); if (g === gen.current) { setAnswer(null); setMsg(`Forgot ${r.forgotten} saved moment${r.forgotten === 1 ? '' : 's'} of this project.`); } } catch (e) { if (g === gen.current) fail(e); }
    if (g === gen.current) setBusy(false);
  };

  return (
    <div data-testid="blame" style={{ display: 'flex', flexDirection: 'column', gap: 6, height: '100%', minHeight: 0, padding: 6 }}>
      <div className="files-head">
        <b className="grow">Which session made this?</b>
        <button className="btn sm ghost" onClick={() => openHelp('session-blame')}>How it works</button>
      </div>
      <div className="files-banner info">
        CodeWorks saves a short, masked copy of the moment each commit a session makes, and keeps it 180 days. It says which session made a
        commit and what it was asked, not that the change is right. The masking is a net against accidents, not a guarantee.
      </div>
      {msg && <div className="files-banner warn" role="status">{msg}<button className="btn sm ghost" aria-label="Close" onClick={() => setMsg('')}>×</button></div>}
      <form style={{ display: 'flex', gap: 6, alignItems: 'center', flexWrap: 'wrap' }} onSubmit={(e) => { e.preventDefault(); void ask(`/api/session-blame/line?project=${enc(cwd)}&path=${enc(file)}&line=${enc(line)}`); }}>
        <label>File <input value={file} onChange={(e) => setFile(e.target.value)} placeholder="src/billing.js" data-testid="blame-file" /></label>
        <label>Line <input value={line} onChange={(e) => setLine(e.target.value)} inputMode="numeric" style={{ width: 70 }} data-testid="blame-line" /></label>
        <button className="btn sm" type="submit" disabled={busy || !file.trim() || !line.trim()} data-testid="blame-line-go">Which session wrote this line?</button>
      </form>
      {answer && <AnswerCard a={answer} />}
      <div className="files-list" style={{ flex: 1, overflow: 'auto' }}>
        {!commits && <div className="empty">Loading…</div>}
        {commits && !commits.length && <div className="empty">This project has no commits yet.</div>}
        {commits && commits.length > 0 && (
          <ul style={{ listStyle: 'none', margin: 0, padding: 0 }} aria-label="Recent commits">
            {commits.map((c) => (
              <li key={c.hash} className="files-row" style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
                <span className="mono">{c.short}</span>
                <span className="ellipsis grow">{c.subject}</span>
                <button className="btn sm" disabled={busy} onClick={() => void ask(`/api/session-blame/commit?project=${enc(cwd)}&hash=${enc(c.hash)}`)} data-testid={`blame-commit-${c.short}`} aria-label={`Which session made commit ${c.short}?`}>Which session?</button>
              </li>
            ))}
          </ul>
        )}
      </div>
      <div>
        {asking ? (
          <span className="files-banner warn" data-testid="blame-forget-ask">
            Forget every saved moment of this project? It can&apos;t be brought back.
            <button className="btn sm danger" onClick={() => void forget()} data-testid="blame-forget-yes">Forget them</button>
            <button className="btn sm" onClick={() => setAsking(false)}>Keep them</button>
          </span>
        ) : <button className="btn sm ghost" disabled={busy} onClick={() => setAsking(true)} data-testid="blame-forget">Forget this project&apos;s saved moments…</button>}
      </div>
    </div>
  );
}
