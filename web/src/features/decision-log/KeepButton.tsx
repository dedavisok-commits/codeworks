import { useState } from 'react';
import { Button, Text, tokens } from '@fluentui/react-components';
import { BookmarkAddRegular, Checkmark16Regular } from '@fluentui/react-icons';
import { api } from '../../lib/api';
import type { SlotProps } from '../types';

/** What was kept in this browser tab, so the row says so again after the window redraws: session, question and answer. */
const kept = new Map<string, string>();
const keyOf = (s: string, q: string, a: string) => `${s}\u0000${q}\u0000${a}`;

interface Match { file: string; date: string; decision: string }

/**
 * Decision log, on a question's "You answered" row in the Conversation window (slot conversation.answer): one press writes
 * a short file in the project's docs/decisions. It sits beside the answer, after the answer was sent: it adds nothing to the
 * question card and never sends, changes or decides an answer. If an earlier decision answers the same question, it asks
 * "This replaces: ..." first. No text box, so no keyboard comes up on a tablet.
 */
export default function KeepButton({ session, ask }: SlotProps['conversation.answer']) {
  const key = keyOf(session.id, ask.question, ask.answer);
  const [done, setDone] = useState<string | null>(kept.get(key) ?? null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [matches, setMatches] = useState<Match[] | null>(null);
  const [total, setTotal] = useState(0);
  // A session on another box has its project there, not here.
  if (session.host) return null;

  const body = (replaces?: string[]) => ({ sessionId: session.id, question: ask.question, answer: ask.answer, ...(ask.header ? { header: ask.header } : {}), ...(ask.options ? { options: ask.options } : {}), ...(replaces?.length ? { replaces } : {}) });
  const keep = async (replaces?: string[]) => {
    setBusy(true); setError('');
    try {
      const r = await api<{ relPath: string }>('/api/decision-log/keep', { body: body(replaces) });
      kept.set(key, r.relPath); setDone(r.relPath); setMatches(null);
    } catch (e) { setError((e as Error).message); } finally { setBusy(false); }
  };
  const press = async () => {
    setBusy(true); setError('');
    try {
      const r = await api<{ matches: Match[]; total?: number }>('/api/decision-log/find', { body: { sessionId: session.id, question: ask.question } });
      if (r.matches.length) { setMatches(r.matches); setTotal(Math.max(r.total ?? 0, r.matches.length)); setBusy(false); return; }
    } catch { /* the check is a help: if it fails, the decision is still kept below */ }
    setBusy(false);
    await keep();
  };

  if (done) return <Text size={200} data-testid="decision-kept" role="status"><Checkmark16Regular /> Kept as decision: <code>{done}</code></Text>;
  return (
    <div style={{ display: 'grid', gap: 4 }} data-testid="decision-keep">
      {!matches && (
        <div>
          <Button size="small" appearance="subtle" icon={<BookmarkAddRegular />} disabled={busy} onClick={() => void press()}
            title="Write this question and your answer as one short file in docs/decisions, so a later session can see it is settled. Nothing is sent.">Keep as decision</Button>
        </div>
      )}
      {matches && (
        <div style={{ display: 'grid', gap: 4 }} role="group" aria-label="This replaces an earlier decision">
          <Text size={200}>This replaces: <code>{matches[0].file}</code> ({matches[0].date}){matches[0].decision ? `, “${matches[0].decision.slice(0, 80)}”` : ''}{total > 1 ? ` and ${total - 1} more. The old files are not changed.` : '. The old file is not changed.'}{total > matches.length ? ` Replace it replaces the newest ${matches.length}; the other ${total - matches.length} stay standing.` : ''}</Text>
          <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
            <Button size="small" appearance="primary" disabled={busy} onClick={() => void keep(matches.map((m) => m.file))}>Replace it</Button>
            <Button size="small" disabled={busy} onClick={() => void keep()}>Keep both</Button>
            <Button size="small" appearance="subtle" disabled={busy} onClick={() => setMatches(null)}>Cancel</Button>
          </div>
        </div>
      )}
      {error && <Text size={200} role="alert" style={{ color: tokens.colorPaletteRedForeground1 }}>{error}</Text>}
    </div>
  );
}
