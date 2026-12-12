import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Badge, Button, Text } from '@fluentui/react-components';
import { api } from '../../lib/api';
import { useApp } from '../../store/app';
import { sessionLabel } from '../../lib/sessionLabel';
import type { SessionView } from '../../lib/types';
import Approval from '../../win/parts/Approval';
import { openSheet } from '../../win/parts/actions';
import { consoleItem, useConsoleStore } from '../../win/parts/consoleJobs';
import { fmtSpan, stateText, waitingSince } from '../../win/parts/statusLine';
import { KIND_LABEL, NO_WAITING, cleanState, clearEntries, clearWaiting, sinceHow, targetOf, whereText, type WaitingItem, type WaitingState } from '../../win/parts/waiting';
import { arrivals, buildStops, nextOpen, resolved, type Stop } from './order';

/** How long a permission card's buttons stay locked after it appears (or its prompt changes), so what is being allowed is read first. */
export const UNLOCK_MS = 3000;
/** Every card, question or not, is locked this long after it appears: a click that was aimed at the card before it (a third quick click on Skip) must not land on an answer. */
export const SETTLE_MS = 600;
/** How long "Answered" shows before the walk moves on by itself. */
export const ADVANCE_MS = 800;
/** The most of an item's own words shown on its card (the Open button shows the rest). */
const SHOW_MAX = 4000;

const cut = (t: string) => (t.length > SHOW_MAX ? `${t.slice(0, SHOW_MAX)}\n… (cut; Open shows all of it)` : t);

const FRAME_PERMISSION = { border: '3px solid #b91c1c', background: 'color-mix(in srgb, #b91c1c 8%, var(--bg-2))' } as const;
const FRAME_QUESTION = { border: '2px solid #2563eb', background: 'var(--bg-2)' } as const;

/** The walk's data: the server's other waiting items, read once when it starts. */
function useStart(round: number): { ready: boolean; state: WaitingState; problem: string } {
  const [got, setGot] = useState<{ ready: boolean; state: WaitingState; problem: string }>({ ready: false, state: NO_WAITING, problem: '' });
  useEffect(() => {
    let live = true;
    setGot((g) => (g.ready ? { ...g, ready: false } : g));
    api<unknown>('/api/waiting').then((r) => { if (live) setGot({ ready: true, state: cleanState(r), problem: '' }); })
      .catch(() => { if (live) setGot({ ready: true, state: NO_WAITING, problem: "The other waiting items could not be read, so only sessions stopped on you are in this walk." }); });
    return () => { live = false; };
  }, [round]);
  return got;
}

/**
 * Triage Run: a walk through everything waiting on the person, longest wait first, one card at a time. The list is
 * frozen when the walk starts. A question card is the Needs you card's own answer buttons (Approval); a permission card has
 * its own heavy frame, shows what will run in full, and its buttons unlock after a pause. Answering is a click on a named
 * button, never a key; Skip, Back and Esc are the only keys. Nothing is auto-approved, and nothing here sends a key to a
 * session except through Approval's own buttons.
 */
export default function TriageRun({ onClose }: { onClose: (restoreFocus: boolean) => void }) {
  const [round, setRound] = useState(0);
  // What was cleared in this walk stays cleared through "Go through them again" (the list is also read again each round).
  const [cleared, setCleared] = useState<ReadonlySet<string>>(new Set());
  const start = useStart(round);
  if (!start.ready) {
    return (
      <Shell onClose={onClose} label="Triage Run">
        <Text role="status">Reading what is waiting on you…</Text>
      </Shell>
    );
  }
  return <Walk key={round} start={start.state} problem={start.problem} onClose={onClose} again={() => setRound((n) => n + 1)} cleared={cleared} onCleared={(k) => setCleared((c) => new Set([...c, k]))} />;
}

function Walk({ start, problem, onClose, again, cleared, onCleared }: { start: WaitingState; problem: string; onClose: (restoreFocus: boolean) => void; again: () => void; cleared: ReadonlySet<string>; onCleared: (key: string) => void }) {
  const sessions = useApp((a) => a.sessions);
  // Frozen now: the order never moves under the person's cursor.
  const stops = useMemo<Stop[]>(
    () => buildStops(useApp.getState().sessions, [...start.items, ...useConsoleStore.getState().waiting.map(consoleItem)].filter((i) => !cleared.has(`item:${i.key}`)), start.sessionsCleared),
    [start],
  );
  const [at, setAt] = useState(0);
  const [error, setError] = useState('');
  // Stops whose answer buttons were pressed here: they say "Answered"; one that moved on by itself says "Moved on".
  const [pressed, setPressed] = useState<ReadonlySet<string>>(new Set());
  const isDone = useCallback((s: Stop) => resolved(s, sessions, cleared), [sessions, cleared]);
  // The timer below reads the newest isDone through this, so a push of the sessions list does not restart it.
  const doneRef = useRef(isDone);
  doneRef.current = isDone;
  const total = stops.length;
  const stop = stops[at] as Stop | undefined;
  const finished = at >= total;
  const doneNow = !!stop && isDone(stop);

  // A stop that was answered (or overtaken) shows "Answered" for a moment, then the walk moves to the next one that waits.
  useEffect(() => {
    if (!stop || !doneNow) return;
    const t = setTimeout(() => { const n = nextOpen(stops, at, (x) => doneRef.current(x)); setAt(n < 0 ? total : n); }, ADVANCE_MS);
    return () => clearTimeout(t);
  }, [stop?.key, doneNow, at, stops, total]);
  const skip = () => { const n = nextOpen(stops, at, isDone); setAt(n < 0 ? total : Math.max(n, at + 1)); setError(''); };
  const skipTo = (i: number) => { setAt(i); setError(''); };
  const back = () => { for (let i = at - 1; i >= 0; i--) if (!isDone(stops[i])) { skipTo(i); return; } };
  const canBack = at > 0 && stops.slice(0, at).some((s) => !isDone(s));

  const skippedLeft = stops.filter((s) => !isDone(s)).length;
  const fresh = arrivals(stops, sessions, start.sessionsCleared);

  const clearItem = async (s: Stop) => {
    if (s.kind !== 'item') return;
    setError('');
    try { await clearWaiting(clearEntries([s.item])); onCleared(s.key); } catch (e) { setError((e as Error).message || "That couldn't be cleared."); }
  };
  const openStop = (s: Stop) => {
    onClose(false);
    if (s.kind === 'session') { const v = s.session; void openSheet({ sessionId: v.id, tmux: v.tmux, cwd: v.cwd }); return; }
    void openItem(s.item);
  };

  const keys = (e: React.KeyboardEvent) => {
    if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); onClose(true); }
    else if (e.key === 'ArrowRight' && !finished) { e.preventDefault(); skip(); }
    else if (e.key === 'ArrowLeft' && !finished) { e.preventDefault(); back(); }
  };

  return (
    <Shell onClose={onClose} label="Triage Run" onKeyDown={keys} focusKey={stop?.key ?? 'end'}>
      <div role="status" aria-live="polite" style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
        <Text weight="semibold" data-testid="triage-counter">{finished ? 'Finished' : `${at + 1} of ${total}`}</Text>
        {!finished && doneNow && stop && <Badge appearance="filled" color={stop.kind === 'item' || pressed.has(stop.key) ? 'success' : 'informative'} data-testid="triage-answered">{stop.kind === 'item' ? 'Cleared' : pressed.has(stop.key) ? 'Answered' : 'Moved on'}</Badge>}
      </div>
      {problem && <Text size={200} role="alert" style={{ color: 'var(--fg-2)' }}>{problem}</Text>}
      {finished && (
        <div data-testid="triage-end" style={{ display: 'grid', gap: 8 }}>
          <Text size={500} weight="semibold">{skippedLeft > 0 ? `${skippedLeft} still ${skippedLeft === 1 ? 'waits' : 'wait'} on you.` : fresh === 0 ? 'Nothing is waiting on you.' : total > 0 ? 'Everything in this walk was answered or cleared.' : 'Nothing was waiting when the walk began.'}</Text>
          {total > 0 && skippedLeft === 0 && fresh === 0 && <Text className="muted">Every stop was answered or cleared.</Text>}
          {fresh > 0 && <Text data-testid="triage-new">{fresh} new {fresh === 1 ? 'one has' : 'ones have'} come in since the walk began.</Text>}
          <div style={{ display: 'flex', gap: 8 }}>
            {(skippedLeft > 0 || fresh > 0) && <Button appearance="primary" onClick={again} data-testid="triage-again">{skippedLeft > 0 ? 'Go through them again' : 'Start again'}</Button>}
            <Button onClick={() => onClose(true)}>Close</Button>
          </div>
        </div>
      )}
      {stop && !finished && (
        <Card key={stop.key} stop={stop} sessions={sessions} done={doneNow} onClear={() => void clearItem(stop)} onOpen={() => openStop(stop)} onPressed={() => setPressed((p) => new Set([...p, stop.key]))} />
      )}
      {error && <Text role="alert" style={{ color: 'var(--error, #dc2626)' }}>{error}</Text>}
      {!finished && (
        <div style={{ display: 'flex', gap: 8, justifyContent: 'space-between' }}>
          <Button appearance="subtle" onClick={back} disabled={!canBack} data-testid="triage-back">Back</Button>
          <div style={{ display: 'flex', gap: 8 }}>
            <Button onClick={skip} data-testid="triage-skip" title="Move on without answering. It keeps waiting.">Skip</Button>
            <Button appearance="subtle" onClick={() => onClose(true)}>Close</Button>
          </div>
        </div>
      )}
    </Shell>
  );
}

/** Open the window an item belongs to, as Home's rows do (its session's worksheet, then the window in front). */
async function openItem(i: WaitingItem) {
  const st = useApp.getState();
  const t = targetOf(i, st.sessions, true, st.projects);
  const session = 'session' in t ? t.session : undefined;
  if (!t.open) return;
  if (session) await openSheet({ sessionId: session.id, tmux: session.tmux, cwd: session.cwd });
  else { const { go } = await import('../../win/nav'); go({ page: 'sessions' }); }
  const m = await import('../../win/pages/Workbook');
  m.ensureWindow(t.open);
}

/* ---- one card ---- */

function Card({ stop, sessions, done, onClear, onOpen, onPressed }: { stop: Stop; sessions: readonly SessionView[]; done: boolean; onClear: () => void; onOpen: () => void; onPressed: () => void }) {
  const now = useNow();
  // The buttons are locked from the moment a card appears, and again whenever the prompt on it changes (Approval tells us),
  // for a short settle time on any card and for UNLOCK_MS on a permission. `token` names what is unlocked right now.
  const [signature, setSignature] = useState('');
  const [unlocked, setUnlocked] = useState('');
  const token = `${stop.key}|${signature}`;
  // A prompt that CHANGES after the first one (a question's session puts up a permission before its hook arrives) is a
  // permission-grade moment: the long lock, whatever the card was drawn as.
  const first = useRef('');
  const changed = useRef(false);
  const onPrompt = (sig: string) => {
    if (sig && first.current && sig !== first.current) changed.current = true;
    if (sig && !first.current) first.current = sig;
    setSignature(sig);
  };
  useEffect(() => {
    if (done) return;
    const t = setTimeout(() => setUnlocked(token), stop.permission || changed.current ? UNLOCK_MS : SETTLE_MS);
    return () => clearTimeout(t);
  }, [token, stop.permission, done]);
  const locked = unlocked !== token;
  const frame = stop.permission ? FRAME_PERMISSION : FRAME_QUESTION;
  const kindWord = stop.permission ? 'Permission' : 'Question';

  if (stop.kind === 'item') {
    const i = stop.item;
    const t = targetOf(i, sessions as SessionView[], true, useApp.getState().projects);
    const own = sessions.find((s) => s.id === i.sessionId);
    return (
      <section aria-label={`${kindWord}: ${i.text}`} data-testid="triage-card" data-kind={stop.permission ? 'permission' : 'other'} style={{ ...frame, borderRadius: 10, padding: 14, display: 'grid', gap: 8, opacity: done ? 0.6 : 1 }}>
        <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
          <Badge appearance="filled" color={stop.permission ? 'danger' : 'informative'}>{stop.permission ? 'Permission' : KIND_LABEL[i.kind]}</Badge>
          <Text size={200} className="muted">{whereText(i, own ? sessionLabel(own) : null)}</Text>
          <Text size={200} className="muted" style={{ marginLeft: 'auto' }} title={sinceHow(i, now)}>waiting {fmtSpan(now - i.since)}</Text>
        </div>
        <Text weight="semibold" style={{ whiteSpace: 'pre-wrap', wordBreak: 'break-word' }}>{cut(i.text)}</Text>
        {stop.permission && <Text size={200}>This asks you to approve a job that works in a browser for Claude. Approve or Decline it in its own card in the session's Conversation window: Open takes you there.</Text>}
        {!t.open && <Text size={200} className="muted">{t.why}</Text>}
        <div style={{ display: 'flex', gap: 8 }}>
          <Button appearance="primary" disabled={!t.open || done} onClick={onOpen} data-testid="triage-open">Open</Button>
          {i.kind !== 'console' && <Button disabled={done} onClick={onClear} data-testid="triage-clear" title="Take this off the list. It comes back only if it happens again.">Clear</Button>}
        </div>
      </section>
    );
  }

  const v = stop.session;
  const live = sessions.find((s) => s.id === v.id) ?? v;
  const what = stateText(live, now);
  return (
    <section aria-label={`${kindWord}: ${sessionLabel(live)}`} data-testid="triage-card" data-kind={stop.permission ? 'permission' : 'question'} style={{ ...frame, borderRadius: 10, padding: 14, display: 'grid', gap: 8, opacity: done ? 0.6 : 1 }}>
      <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
        <Badge appearance="filled" color={stop.permission ? 'danger' : 'brand'} size="large" data-testid="triage-kind">{kindWord}</Badge>
        <Text weight="semibold">{sessionLabel(live)}</Text>
        <Text size={200} className="muted" style={{ marginLeft: 'auto' }}>waiting {fmtSpan(now - waitingSince(v))}</Text>
      </div>
      <Text size={200} data-testid="triage-what">{what}</Text>
      {live.host ? (
        <Text size={200} data-testid="triage-box">This session runs on another box. Open it to answer there.</Text>
      ) : (
        // Locked (a permission's first seconds): every button in the card is off, whatever it says.
        <fieldset disabled={locked || done} data-testid="triage-answers" onClickCapture={(e) => { const b = (e.target as HTMLElement).closest('button'); if (b && !b.matches(':disabled')) onPressed(); }} style={{ border: 0, padding: 0, margin: 0, minWidth: 0, opacity: locked ? 0.5 : 1 }}>
          <Approval session={live} compact onPrompt={onPrompt} />
        </fieldset>
      )}
      {locked && !done && <Text size={200} role="status" data-testid="triage-locked">{stop.permission ? 'The answer buttons unlock in a few seconds, so what is being allowed gets read first.' : 'The answer buttons unlock in a moment.'}</Text>}
      <div><Button appearance="subtle" onClick={onOpen} data-testid="triage-open">Open this session</Button></div>
    </section>
  );
}

function useNow(ms = 15_000): number {
  const [n, setN] = useState(() => Date.now());
  useEffect(() => { const h = setInterval(() => setN(Date.now()), ms); return () => clearInterval(h); }, [ms]);
  return n;
}

/* ---- the frame: a modal box ---- */

function Shell({ onClose, label, onKeyDown, focusKey, children }: { onClose: (restoreFocus: boolean) => void; label: string; onKeyDown?: (e: React.KeyboardEvent) => void; /** The focus goes back to the box when this changes (a new card: the focus was on a button that has gone). */ focusKey?: string; children: React.ReactNode }) {
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => { box.current?.focus(); }, [focusKey]);
  const trap = (e: React.KeyboardEvent) => {
    onKeyDown?.(e);
    if (e.key === 'Escape' && !onKeyDown) { e.preventDefault(); onClose(true); }
    if (e.key !== 'Tab' || !box.current) return;
    const items = [...box.current.querySelectorAll<HTMLElement>('button, [href], input, select, textarea, [tabindex]:not([tabindex="-1"])')].filter((x) => !(x as HTMLButtonElement).disabled && x.closest('fieldset:disabled') === null);
    if (!items.length) { e.preventDefault(); return; }
    const first = items[0], last = items[items.length - 1];
    if (e.shiftKey && (document.activeElement === first || document.activeElement === box.current)) { e.preventDefault(); last.focus(); }
    else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
  };
  return (
    <div className="modal-backdrop" onMouseDown={(e) => e.target === e.currentTarget && onClose(true)}>
      <div ref={box} tabIndex={-1} className="modal" role="dialog" aria-modal="true" aria-label={label} data-testid="triage-run" style={{ width: 'min(720px, 100%)', padding: 16, display: 'grid', gap: 12, outline: 'none' }} onKeyDown={trap}>
        <header style={{ padding: 0, border: 0 }}>Triage Run<Button appearance="subtle" onClick={() => onClose(true)} aria-label="Close Triage Run">✕</Button></header>
        {children}
      </div>
    </div>
  );
}
