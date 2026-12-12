import { useEffect, useState } from 'react';
import { Button, Card, Text, makeStyles, tokens, Spinner } from '@fluentui/react-components';
import { Warning24Filled } from '@fluentui/react-icons';
import { api } from '../../lib/api';
import type { SessionView } from '../../lib/types';
import { isTrustPrompt, parsePrompt, stripSidePanel, type ParsedPrompt, type PromptChoice } from './options';
import { logCard } from './QuestionCard';
import { announceShown, answerShown, shownPrompts } from '../../lib/answer';

const useStyles = makeStyles({
  card: { minWidth: 0, borderLeft: `4px solid ${tokens.colorPaletteMarigoldBorderActive}`, padding: '18px 20px', gap: '12px' },
  head: { display: 'flex', gap: '12px', alignItems: 'center' },
  detail: {
    fontFamily: tokens.fontFamilyMonospace, fontSize: tokens.fontSizeBase300, background: tokens.colorNeutralBackground3,
    borderRadius: tokens.borderRadiusMedium, padding: '10px 12px', whiteSpace: 'pre-wrap', wordBreak: 'break-word', maxHeight: '220px', overflow: 'auto',
  },
  actions: { display: 'flex', gap: '10px', flexWrap: 'wrap' },
  deadEnd: { display: 'grid', gap: '10px', width: '100%' },
});

/** The bottom of the screen, for a question nothing could turn into buttons. */
export function screenTail(text: string, lines = 14): string {
  return stripSidePanel(text).split('\n').map((l) => l.replace(/\s+$/, '')).filter((l) => l.trim()).slice(-lines).join('\n');
}

/**
 * Claude is asking: show the question and its real choices as buttons. One click answers it. Something that can't be
 * read as choices still gets what the terminal shows and a Cancel button: never a card with nothing to press.
 */
export default function Approval({ session, compact = false, onPrompt }: { session: SessionView; compact?: boolean; /** Told which prompt is shown ('' while none is read yet), each time it changes (Triage Run re-locks its buttons on a new one). */ onPrompt?: (signature: string) => void }) {
  const s = useStyles();
  const [p, setP] = useState<ParsedPrompt | null>(null);
  const [tail, setTail] = useState('');
  const [busy, setBusy] = useState(false);
  const tmux = session.tmux;

  useEffect(() => {
    if (!tmux) return;
    let live = true;
    const load = () => api<{ text: string }>(`/api/sessions/${encodeURIComponent(tmux)}/screen`).then((r) => { if (!live) return; const x = parsePrompt(r.text); setP((old) => (old?.signature === x.signature ? old : x)); setTail(x.choices.length ? '' : screenTail(r.text)); }).catch(() => undefined);
    void load();
    const h = setInterval(load, 1500);
    return () => { live = false; clearInterval(h); };
  }, [tmux, session.needs?.at]);

  const signature = p?.signature ?? '';
  useEffect(() => { onPrompt?.(signature); }, [signature]);

  const [stale, setStale] = useState('');
  const press = async (answer: PromptChoice | string[]) => {
    if (!tmux || !p) return;
    setBusy(true); setStale('');
    try {
      // Re-read the prompt right before answering; the server checks it again.
      const changed = await answerShown(tmux, p, answer);
      if (changed) { setP(changed); setStale('The question changed. Look again before answering.'); }
    } catch (e) { setStale((e as Error).message); } finally { setBusy(false); }
  };

  // What this card shows is what the ribbon's Allow button may answer, also from another screen.
  useEffect(() => {
    if (!tmux) return;
    const shown = p?.choices.length ? p : null;
    if (shown) shownPrompts.set(tmux, shown); else shownPrompts.delete(tmux);
    announceShown(tmux, shown);
    return () => { shownPrompts.delete(tmux); announceShown(tmux, null); };
  }, [tmux, p]);
  const choices = p?.choices ?? [];
  const reading = p ? (choices.length ? 'approval-choices' : 'approval-deadend') : '';
  useEffect(() => { if (reading) logCard(tmux, reading); }, [tmux, reading]);
  const isNo = (l: string) => /^no\b/i.test(l);
  // Claude Code's folder-trust question: Esc there does what its "No" does (No, exit closes Claude), so no Cancel.
  const trust = !!p && isTrustPrompt(p);
  return (
    <Card className={s.card} appearance="filled-alternative" data-testid="approval">
      <div className={s.head}>
        <Warning24Filled primaryFill={tokens.colorPaletteMarigoldForeground1} />
        <Text size={compact ? 400 : 500} weight="semibold">{p?.question || session.needs?.message || 'Claude needs your answer'}</Text>
      </div>
      {p && p.context.length > 0 ? <div className={s.detail}>{p.context.join('\n')}</div> : session.needs?.detail && <div className={s.detail}>{session.needs.detail}</div>}
      {stale && <Text style={{ color: tokens.colorPaletteRedForeground1 }}>{stale}</Text>}
      {!tmux && <Text>This session is running in another window, so answer it there. To answer from here next time, start it from CodeWorks.</Text>}
      {tmux && (
        <div className={s.actions}>
          {!p && <Spinner size="tiny" label="Reading the choices…" />}
          {p && choices.length === 0 && (
            <div className={s.deadEnd} data-testid="approval-deadend">
              <Text>Claude is asking something CodeWorks can't turn into buttons. This is what the terminal shows:</Text>
              {tail && <div className={s.detail} data-testid="approval-screen">{tail}</div>}
              <Text>Cancel it here, or type your answer in the message box and press Send.</Text>
              <div className={s.actions}><Button size="large" appearance="primary" disabled={busy} data-testid="cancel-question" title="Press Esc: Claude is told you declined" onClick={() => void press(['Escape'])}>Cancel the question</Button></div>
            </div>
          )}
          {choices.map((c) => (
            <Button key={c.key} size="large" disabled={busy} appearance={c.key === '1' || c.key === 'trust-yes' ? 'primary' : 'secondary'}
              data-testid="approval-choice" data-label={c.label}
              style={{ whiteSpace: 'normal', textAlign: 'left', maxWidth: 520, height: 'auto', minHeight: 40, ...(isNo(c.label) ? { color: tokens.colorPaletteRedForeground1 } : {}) }}
              onClick={() => void press(c)}>{c.label}</Button>
          ))}
          {p?.canCancel && choices.length > 0 && !trust && <Button size="large" appearance="subtle" disabled={busy} onClick={() => void press(['Escape'])}>Cancel</Button>}
        </div>
      )}
    </Card>
  );
}
