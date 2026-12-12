import { useCallback, useLayoutEffect, useRef, useState } from 'react';
import { Button, Input, MessageBar, MessageBarBody, MessageBarTitle, Text } from '@fluentui/react-components';
import type { SlotProps } from '../types';
import { HONEST, leftText } from './text';
import type { HoldView } from './types';
import { useRisk } from './useRisk';

/**
 * The card at the top of the Conversation window while Risk-tiered approvals holds one of this session's commands: which
 * classes fired, the whole raw command (nothing masked or cut: this is the person's own browser, behind the person-only route;
 * long runs of blank lines, spaces and tabs are folded into a visible marker), the restore point taken, and a typed box for
 * the words of every class. Approve stays off until the command box has been scrolled to its end (or it fits whole). The box starts empty and is never filled in; Approve
 * sends what was typed, and the server checks it again (only the person's own browser can answer: a Claude session can't).
 */
export function HeldCommand({ h, answer }: { h: HoldView; answer: (id: string, hash: string, a: 'approve' | 'refuse', typed?: string) => Promise<void> }) {
  const [typed, setTyped] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const matches = typed.trim().toLowerCase().split(/\s+/).join(' ') === h.word;
  // Approve needs the whole command seen: the box fits it, or it was scrolled to its end.
  const box = useRef<HTMLPreElement>(null);
  const [seenEnd, setSeenEnd] = useState(false);
  const check = useCallback(() => {
    const el = box.current;
    if (el && el.scrollTop + el.clientHeight >= el.scrollHeight - 2) setSeenEnd(true);
  }, []);
  useLayoutEffect(() => { setSeenEnd(false); check(); }, [h.shown, check]);
  const act = async (a: 'approve' | 'refuse') => {
    setBusy(true); setErr('');
    try { await answer(h.id, h.hash, a, a === 'approve' ? typed : ''); } catch (e) { setErr((e as Error).message); } finally { setBusy(false); }
  };
  return (
    <MessageBar intent="warning" layout="multiline" role="group" aria-label="Risky command waiting for your approval" data-testid="risk-card">
      <MessageBarBody>
        <MessageBarTitle>Held for your approval: {h.classes.map((c) => c.label).join('; ')}</MessageBarTitle>
        <div style={{ display: 'grid', gap: 6, marginTop: 4 }}>
          <Text size={200}>The whole command ({lineCount(h.lines ?? h.shown.split('\n').length)}), exactly as it will run, nothing left out (long runs of blank lines, spaces or tabs are shown as ⟨…⟩):</Text>
          <pre ref={box} onScroll={check} data-testid="risk-command" tabIndex={0} aria-label="The whole command" style={{ margin: 0, whiteSpace: 'pre-wrap', wordBreak: 'break-word', maxHeight: '16em', overflow: 'auto', fontFamily: 'monospace' }}>{h.shown}</pre>
          {!seenEnd && <Text size={200} data-testid="risk-scroll">Scroll the command to its end to approve it.</Text>}
          {(h.reasons ?? []).length > 0 && <ul data-testid="risk-reasons" style={{ margin: 0, paddingLeft: '1.2em' }}>{(h.reasons ?? []).map((r, i) => <li key={i}><Text size={200}>{r}</Text></li>)}</ul>}
          <Text size={200} data-testid="risk-point">{h.point.note}</Text>
          <Text size={200}>Type <b>{h.word}</b> to let it run{h.classes.length > 1 ? ' (one word for each kind of risk, in this order)' : ''}, or refuse it. It is refused by itself in {leftText(h)} if nobody answers.</Text>
          <div style={{ display: 'flex', gap: 6, alignItems: 'center', flexWrap: 'wrap' }}>
            <Input value={typed} onChange={(_, d) => setTyped(d.value)} aria-label={`Type ${h.word} to approve`} autoComplete="off" spellCheck={false} data-testid="risk-typed"
              onKeyDown={(e) => { if (e.key === 'Enter' && matches && seenEnd && !busy) void act('approve'); }} />
            <Button appearance="primary" disabled={busy || !matches || !seenEnd} data-testid="risk-approve" onClick={() => void act('approve')}>Approve</Button>
            <Button disabled={busy} data-testid="risk-refuse" onClick={() => void act('refuse')}>Refuse</Button>
          </div>
          {err && <Text size={200} role="alert" style={{ color: 'var(--colorPaletteRedForeground1)' }}>{err}</Text>}
          <Text size={100} style={{ opacity: 0.8 }}>{HONEST}</Text>
        </div>
      </MessageBarBody>
    </MessageBar>
  );
}

/** "3 lines" or "1 line": the command's own count (a folded run of blank lines shows as one line but counts as all of them). */
const lineCount = (n: number): string => `${n} ${n === 1 ? 'line' : 'lines'}`;

export function ApprovalCard({ session }: SlotProps['conversation.topCard']) {
  const { list, answer } = useRisk(session.id);
  const waiting = (list?.holds ?? []).filter((h) => h.state === 'waiting' && h.sessionId === session.id);
  if (!waiting.length) return null;
  return <div style={{ display: 'grid', gap: 6 }}>{waiting.map((h) => <HeldCommand key={h.id} h={h} answer={answer} />)}</div>;
}
