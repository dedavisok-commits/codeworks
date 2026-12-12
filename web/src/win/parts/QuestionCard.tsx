import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Button, Card, Input, Text, Spinner, Badge, makeStyles, tokens } from '@fluentui/react-components';
import { QuestionCircle24Filled, CheckboxChecked20Filled, CheckboxUnchecked20Regular, RadioButton20Filled, RadioButton20Regular, Send20Filled } from '@fluentui/react-icons';
import { api } from '../../lib/api';
import { useApp } from '../../store/app';
import type { CwEvent, SessionView } from '../../lib/types';
import { parseAsk, askMatches, askFromScreen, askNorm, pickerHintShown, type AskQuestion, type AskScreen } from './options';
import { putInMessageBox } from './messageBox';

/**
 * The newest AskUserQuestion call from Claude's main thread in this session that is still open, from the hook events
 * (pre_tool_use carries tool_input.questions). Anything after it on the main thread (the tool's result, another tool,
 * a new prompt, the end of the turn) means it was answered or abandoned. Pressing Esc in the picker sends no event at
 * all, so the card also checks the screen before showing anything.
 */
export function pendingAskEvent(events: CwEvent[], sessionId: string): CwEvent | null {
  for (let i = events.length - 1; i >= 0; i--) {
    const e = events[i];
    if (e.session_id !== sessionId || e.agent !== 'main') continue;
    const p = (e.payload ?? {}) as { tool_name?: string; tool_input?: { questions?: unknown } };
    if (e.kind === 'pre_tool_use') return p.tool_name === 'AskUserQuestion' && Array.isArray(p.tool_input?.questions) ? e : null;
    if (['post_tool_use', 'tool_failure', 'prompt', 'stop', 'stop_failure', 'session_start', 'session_end'].includes(e.kind)) return null;
  }
  return null;
}

/** The questions in a pending AskUserQuestion event, keeping only well-formed ones (they label buttons that press keys). */
export function askQuestionsOf(e: CwEvent | null): AskQuestion[] {
  const qs = ((e?.payload ?? {}) as { tool_input?: { questions?: unknown } }).tool_input?.questions;
  if (!Array.isArray(qs)) return [];
  const ok = qs.filter((q): q is AskQuestion => !!q && typeof q.question === 'string' && Array.isArray(q.options) && q.options.length > 0
    && q.options.every((o: unknown) => !!o && typeof (o as { label?: unknown }).label === 'string'));
  return ok.length === qs.length ? ok : [];
}

/** A question as a card gets it: `source` says where it was found (only ever logged: services/cardLog.ts). */
export interface PendingAsk { id: string; questions: AskQuestion[]; source: 'live' | 'events' | 'log' | 'screen' }

/** Note which state a question card went into (state names only, never anything off the screen). Nothing waits for it. */
export function logCard(tmux: string | undefined, state: string, from?: string, source?: string) {
  if (tmux) void Promise.resolve(api(`/api/sessions/${encodeURIComponent(tmux)}/card-state`, { body: { state, from, source } })).catch(() => undefined);
}

/** How often a window asks the server what question is open: the terminal is read each time, so not every second. */
const OPEN_ASK_MS = 3000;
const sameAsk = (a: PendingAsk | null, b: PendingAsk | null) => a?.id === b?.id && JSON.stringify(a?.questions) === JSON.stringify(b?.questions);

/**
 * The open question Claude asked with AskUserQuestion in this session, if any: from the events this browser holds, or,
 * once it has dropped off that rolling list or never reached it, from the server, which reads the terminal, the session's
 * stored events and Claude's log (GET /open-ask, services/openAsk.ts). The server is asked either way, while the session
 * lives and the page is on screen: that is also how a session whose hooks missed the question gets its needs-you raised.
 */
export function usePendingAsk(session: { id: string; tmux?: string; status: SessionView['status'] } | undefined, enabled = true): PendingAsk | null {
  const ev = useApp((a) => (session ? pendingAskEvent(a.events, session.id) : null));
  const live = useMemo((): PendingAsk | null => {
    const questions = askQuestionsOf(ev);
    return ev && questions.length ? { id: String((ev.payload as { tool_use_id?: string }).tool_use_id ?? ev.id), questions, source: 'live' } : null;
  }, [ev]);
  const [found, setFound] = useState<PendingAsk | null>(null);
  const tmux = session?.tmux, over = session?.status === 'done';
  useEffect(() => {
    setFound(null);
    if (!tmux || over || !enabled) return;
    let on = true;
    let empty = 0; // one empty answer can be a half-drawn frame: a found question goes on the second, like a card's own state
    const load = () => {
      if (document.visibilityState === 'hidden') return;
      void Promise.resolve(api<{ ask?: PendingAsk | null }>(`/api/sessions/${encodeURIComponent(tmux)}/open-ask`))
        .then((r) => {
          if (!on) return;
          empty = r?.ask ? 0 : empty + 1;
          if (empty !== 1) setFound((old) => (sameAsk(old, r?.ask ?? null) ? old : r?.ask ?? null));
        })
        .catch((e: { status?: number }) => { if (on && e?.status === 404) setFound(null); }); // the session has gone
    };
    load();
    const h = setInterval(load, OPEN_ASK_MS);
    return () => { on = false; clearInterval(h); };
  }, [tmux, over, enabled]);
  const logged = useRef('');
  const ask = live ?? found;
  useEffect(() => {
    if (!ask || ask.source === 'live' || logged.current === ask.id) return;
    logged.current = ask.id;
    logCard(tmux, 'question-found', undefined, ask.source);
  }, [ask, tmux]);
  return ask;
}

interface Pick { picks: number[]; other: string; notes?: string }

/**
 * Do this question's options carry sketches ("preview")? Claude Code then draws it differently: no box for own words,
 * and notes on the picked option instead ("n to add notes"). The hook's questions carry the sketches, so this is known
 * for every question, not only the one on screen.
 */
export function isSketchQuestion(q: AskQuestion): boolean {
  return q.options.some((o) => typeof o.preview === 'string' && o.preview.trim() !== '');
}

/** Is every question answered (one choice: exactly one pick or typed text; several: at least one of either)? */
export function askComplete(questions: AskQuestion[], answers: Pick[]): boolean {
  return questions.every((q, i) => {
    const a = answers[i]; const n = (a?.picks.length ?? 0) + (a?.other.trim() ? 1 : 0);
    return q.multiSelect ? n >= 1 : n === 1;
  });
}

/**
 * The owner's answers as a plain message, for when they couldn't be driven into the terminal's picker: one line per
 * question ("question → answer"), so nothing he typed is lost when the card goes away.
 */
export function askAnswersMessage(questions: AskQuestion[], answers: Pick[]): string {
  const lines = questions.map((q, i) => {
    const a = answers[i] ?? { picks: [], other: '' };
    const text = [...a.picks.map((j) => q.options[j]?.label ?? ''), ...(a.other.trim() ? [a.other.trim()] : [])].filter(Boolean).join(', ');
    const notes = a.notes?.trim() ? ` (notes: ${a.notes.trim()})` : '';
    return `- ${q.question} → ${text || '(no answer)'}${notes}`;
  });
  return `My answers to your questions:\n${lines.join('\n')}`;
}

/**
 * What a card does about what the terminal shows now. 'ready': these very questions, untouched. 'cutoff': a picker that
 * can't be read whole, or reads wrong because it is squeezed; 'scrolled': the same with its option list scrolled: the
 * answer still goes (the server makes room first, then judges). 'step': a picker part-way through (answered in the
 * Terminal window, a question moved on to, or another question than this card's): the card shows the question on screen.
 * 'review': Claude's "Review your answers". 'none': no picker.
 */
export type CardState = 'ready' | 'cutoff' | 'scrolled' | 'step' | 'review' | 'none';
export interface CardReading { state: CardState; onScreen: AskScreen | null; step: AskQuestion | null }

export function readCard(text: string, questions: AskQuestion[]): CardReading {
  const a = parseAsk(text);
  if (!a) return { state: pickerHintShown(text) ? 'cutoff' : 'none', onScreen: null, step: null };
  if (a.kind === 'review') return { state: 'review', onScreen: a, step: null };
  const at = questions.findIndex((q) => askNorm(q.question) === askNorm(a.question));
  if (a.tabs.some((t) => t.answered) || at !== 0) return a.scrolled && at === 0 ? { state: 'scrolled', onScreen: a, step: null } : { state: 'step', onScreen: a, step: at >= 0 ? questions[at] : askFromScreen(a) };
  if (a.scrolled) return { state: 'scrolled', onScreen: a, step: null };
  return { state: askMatches(a, questions[0]) ? 'ready' : 'cutoff', onScreen: a, step: null };
}

/** The first question without an answer, as a person says it, or '' when all have one. */
export function missingAnswer(questions: AskQuestion[], answers: Pick[]): string {
  for (let i = 0; i < questions.length; i++) {
    if (askComplete([questions[i]], [answers[i] ?? NO_ANSWER])) continue;
    return questions.length > 1 ? `Question ${i + 1} still needs an answer.` : 'Pick an answer first, or type one.';
  }
  return '';
}
const NO_ANSWER: Pick = { picks: [], other: '', notes: '' };

/** How long "Answered" may stand with the same question still on screen before the card lets go of it. */
const ANSWERED_MS = 15_000;
/** Two readings a moment apart must agree before a card changes state: one read can catch a half-drawn frame. */
const RECHECK_MS = 300;

const useStyles = makeStyles({
  card: { minWidth: 0, overflow: 'visible', borderLeft: `4px solid ${tokens.colorPaletteMarigoldBorderActive}`, padding: '18px 20px', gap: '14px' },
  head: { display: 'flex', gap: '12px', alignItems: 'center' },
  q: { display: 'grid', gap: '8px' },
  qHead: { display: 'flex', gap: '8px', alignItems: 'center', flexWrap: 'wrap' },
  opts: { display: 'flex', gap: '8px', flexWrap: 'wrap' },
  opt: { whiteSpace: 'normal', textAlign: 'left', maxWidth: '360px', height: 'auto', minHeight: '40px', justifyContent: 'flex-start', padding: '6px 12px' },
  // Interview cards: big, easy targets (feature #4).
  optBig: { maxWidth: '520px', minWidth: '220px', minHeight: '64px', padding: '10px 16px', fontSize: tokens.fontSizeBase400 },
  qBig: { fontSize: tokens.fontSizeBase500, lineHeight: tokens.lineHeightBase500 },
  desc: { display: 'block', fontWeight: tokens.fontWeightRegular, fontSize: tokens.fontSizeBase200, opacity: 0.85 },
  actions: { display: 'flex', gap: '10px', alignItems: 'center', flexWrap: 'wrap' },
  // Send stays in reach however tall the card is: it sticks to the bottom of the list while the card scrolls under it.
  // Sticky stops at the list's padding, which would leave the card's rows showing under the bar (--cw-list-pad: views.tsx).
  bar: { position: 'sticky', bottom: 'calc(-1 * var(--cw-list-pad, 0px))', zIndex: 1, margin: '0 -20px -18px', padding: '8px 20px', borderRadius: '0 0 4px 4px', background: tokens.colorNeutralBackground2, borderTop: `1px solid ${tokens.colorNeutralStroke2}` },
  review: { display: 'grid', gap: '6px' },
  tight: { padding: '8px 12px', gap: '8px' },
  barTight: { margin: '0 -12px -8px', padding: '6px 12px' },
});

/**
 * Claude asked with AskUserQuestion: each question with its options as buttons (several may be ticked when the
 * question allows it) and a "Type something else" box (a "Notes (optional)" box on a question with sketches, which
 * takes words only as notes on the picked option). Answering drives the terminal's picker through
 * POST /api/sessions/:tmux/ask, which re-reads the screen before every key. `fallback` shows instead while the
 * terminal isn't displaying these questions (e.g. The owner pressed Esc there, or it's another kind of prompt).
 */
export default function QuestionCard({ session, questions, fallback = null, compact = false, tight = false, big = false, decideLabel, source }: {
  session: SessionView; questions: AskQuestion[]; fallback?: ReactNode; compact?: boolean;
  /** The window is short: less padding, so more of the question shows. */ tight?: boolean;
  /** Interview window: larger question and buttons. */ big?: boolean;
  /** Interview window: a button that answers every unanswered question with this text ("Not sure, you decide"). */ decideLabel?: string;
  /** Where the question was found (logged only). */ source?: string;
}) {
  const s = useStyles();
  const tmux = session.tmux;
  // scrolled or cutoff: not everything can be seen yet, and the answer still goes: the server makes room first. step: part-way through.
  const [screen, setScreen] = useState<'loading' | CardState>('loading');
  const [reading, setReading] = useState<CardReading | null>(null);
  const [busy, setBusy] = useState(false);
  const [sent, setSent] = useState(false);
  const [error, setError] = useState('');
  const [submitted, setSubmitted] = useState(false); // Submit answers was pressed on the review
  // A picker part-way through is answered one step at a time, whatever step the screen is on.
  const step = screen === 'step' ? reading?.step ?? null : null;
  const shown = step ? [step] : questions;
  const key = shown.map((q) => q.question).join('|');
  const [answers, setAnswers] = useState<Pick[]>(() => shown.map(() => ({ ...NO_ANSWER })));
  const [answersFor, setAnswersFor] = useState(key);
  // A red note stays until the next answer: it may say where his answers went.
  if (answersFor !== key) { setAnswersFor(key); setAnswers(shown.map(() => ({ ...NO_ANSWER }))); setSent(false); }

  const was = useRef('loading');
  const logState = (state: string) => { if (was.current !== state) { logCard(tmux, state, was.current, source); was.current = state; } };
  const busyNow = useRef(false);
  busyNow.current = busy;

  // Only offer the buttons while the terminal really shows these questions. While an answer is being pressed the card
  // holds still: it is the driver's own steps that the screen shows then.
  const questionsKey = questions.map((q) => q.question).join('|');
  useEffect(() => {
    if (!tmux) return;
    let live = true;
    let again: ReturnType<typeof setTimeout> | undefined;
    let current: CardState | 'loading' = 'loading';
    let first: CardState | null = null; // the new state seen once, waiting for a second reading to agree
    const read = async () => {
      const r = await api<{ text: string }>(`/api/sessions/${encodeURIComponent(tmux)}/screen`).catch(() => null);
      if (!live || !r) return;
      if (busyNow.current) { first = null; return; }
      const next = readCard(r.text, questions);
      if (current !== 'loading' && next.state !== current && first !== next.state) { first = next.state; clearTimeout(again); again = setTimeout(() => void read(), RECHECK_MS); return; }
      first = null;
      current = next.state;
      setScreen(next.state);
      setReading(next);
      logState(next.state);
    };
    void read();
    const h = setInterval(() => void read(), 1500);
    return () => { live = false; clearInterval(h); clearTimeout(again); };
  }, [tmux, questionsKey]);

  // "Answered" that stands with a picker still up: the answer didn't take after all, so the buttons come back.
  useEffect(() => {
    if (!sent || screen === 'review') return; // on the review it isn't stuck: Submit answers is next
    const t = setTimeout(() => {
      setSent(false);
      setSubmitted(false);
      setError("CodeWorks sent your answer, but Claude's question is still open. Look at it again and answer once more, or cancel it.");
      logState('stuck-sent');
    }, ANSWERED_MS);
    return () => clearTimeout(t);
  }, [sent, screen]);

  const submit = async (list: Pick[]) => {
    if (!tmux || busy) return;
    const missing = missingAnswer(shown, list);
    if (missing) { setError(missing); return; }
    setBusy(true); setError('');
    try {
      await api(`/api/sessions/${encodeURIComponent(tmux)}/ask`, { body: { questions: shown, answers: list.map((a) => ({ picks: a.picks, other: a.other.trim() || undefined, notes: a.notes?.trim() || undefined })), ...(step ? { step: true } : {}) } });
      setSent(true);
      logState('sent');
    } catch (e) {
      logState('failed');
      const msg = (e as Error).message;
      // Don't lose what the owner picked and typed: put it in the message box (not sent) for him to send once the
      // terminal's picker is closed. A lone one-click pick is skipped: it's one tap to redo.
      const keep = shown.length > 1 || list.some((a) => a.other.trim() || a.notes?.trim());
      let saved = '';
      if (keep) {
        try {
          const where = await putInMessageBox(session, askAnswersMessage(shown, list));
          saved = where === 'terminal' ? " Your answers are in Claude's input line in the terminal (not sent)." : ' Your answers are in the message box below (not sent): cancel the question here, then send them.';
        } catch { saved = ` Your answers: ${askAnswersMessage(shown, list).replace(/\n/g, ' ')}`; }
      }
      setError(msg + saved);
    } finally { setBusy(false); }
  };
  const cancel = async () => {
    if (!tmux) return;
    setBusy(true); setError('');
    // The question on screen goes along: a step can be one this card wasn't first made for.
    try { await api(`/api/sessions/${encodeURIComponent(tmux)}/ask`, { body: { cancel: true, questions: step && !questions.includes(step) ? [...questions, step] : questions } }); setSent(true); logState('cancelled'); }
    catch (e) { setError((e as Error).message); } finally { setBusy(false); }
  };
  const submitReview = async () => {
    if (!tmux) return;
    setBusy(true); setError('');
    try { await api(`/api/sessions/${encodeURIComponent(tmux)}/ask`, { body: { submitReview: true, review: reading?.onScreen?.review ?? [] } }); setSent(true); setSubmitted(true); logState('sent'); }
    catch (e) { setError((e as Error).message); logState('failed'); } finally { setBusy(false); }
  };

  // Once the picker is gone (answered, or Esc in the terminal) the card steps aside.
  if (!tmux || screen === 'none') return <>{fallback}</>;
  const review = screen === 'review' ? reading?.onScreen ?? null : null;
  const waiting = (sent && !review) || submitted; // an answer that ended on the review isn't finished: Submit answers comes next
  const oneClick = shown.length === 1 && !shown[0].multiSelect; // one click answers it, like a permission prompt
  const anySketch = shown.some(isSketchQuestion);
  const update = (i: number, f: (a: Pick) => Pick) => setAnswers((cur) => cur.map((a, k) => (k === i ? f(a) : a)));
  const choose = (i: number, j: number) => {
    const q = shown[i];
    if (q.multiSelect) { update(i, (a) => ({ ...a, picks: a.picks.includes(j) ? a.picks.filter((x) => x !== j) : [...a.picks, j].sort((x, y) => x - y) })); return; }
    const next = answers.map((a, k) => (k === i ? { picks: [j], other: '', notes: a.notes } : a));
    setAnswers(next);
    setError('');
    // A question with sketches may take notes on the pick: one click doesn't send it, the Send button does.
    if (oneClick && !isSketchQuestion(q)) void submit(next);
  };
  // A short terminal locks nothing: the server makes room, then judges (2026-10-30). Only an answer on its way does.
  const locked = busy || waiting || screen === 'loading';
  // An answer begun and not sent lives only here: marked like the Files editor's unsaved edits, so the window's menu ›
  // Move to asks first and a layout read late (workbook.ts settle) waits, since either remounts the card empty.
  const unsent = !waiting && answers.some((a) => a.picks.length > 0 || !!a.other.trim());
  return (
    <Card className={tight ? `${s.card} ${s.tight}` : s.card} appearance="filled-alternative" data-unsaved={unsent ? 'true' : undefined} data-testid="question-card" data-state={screen}>
      <div className={s.head}>
        <QuestionCircle24Filled primaryFill={tokens.colorPaletteMarigoldForeground1} />
        <Text size={compact ? 400 : 500} weight="semibold">{review ? 'Check your answers' : shown.length > 1 ? `Claude has ${shown.length} questions for you` : 'Claude is asking you'}</Text>
      </div>
      {review ? (
        <div className={s.review} data-testid="card-review">
          {review.unanswered && <Text weight="semibold" style={{ color: tokens.colorPaletteMarigoldForeground2 }}>Some questions have no answer yet.</Text>}
          {review.review.map((r, i) => <Text key={i}><b>{r.question}</b> {r.answer || 'No answer'}</Text>)}
        </div>
      ) : shown.map((q, i) => {
        const a = answers[i] ?? NO_ANSWER;
        return (
          <div key={i} className={s.q} data-question>
            <div className={s.qHead}>
              {q.header && <Badge appearance="tint" color="brand">{q.header}</Badge>}
              <Text weight="semibold" className={big ? s.qBig : undefined}>{q.question}</Text>
              {q.multiSelect && <Text size={200} style={{ color: tokens.colorNeutralForeground3 }}>(pick any)</Text>}
            </div>
            <div className={s.opts} role={q.multiSelect ? 'group' : 'radiogroup'} aria-label={q.question}>
              {q.options.map((o, j) => {
                const on = a.picks.includes(j);
                const icon = q.multiSelect ? (on ? <CheckboxChecked20Filled /> : <CheckboxUnchecked20Regular />) : (on ? <RadioButton20Filled /> : <RadioButton20Regular />);
                return (
                  <Button key={j} className={big ? `${s.opt} ${s.optBig}` : s.opt} size="large" icon={icon} appearance={on ? 'primary' : 'secondary'} disabled={locked}
                    role={q.multiSelect ? 'checkbox' : 'radio'} aria-checked={on} onClick={() => choose(i, j)}>
                    <span><b>{o.label}</b>{o.description && o.description !== o.label && <span className={s.desc}>{o.description}</span>}</span>
                  </Button>
                );
              })}
            </div>
            {isSketchQuestion(q) ? <Input value={a.notes ?? ''} disabled={locked} placeholder="Notes (optional)…" aria-label={`Notes (optional) for: ${q.question}`} input={{ enterKeyHint: 'send' }}
              onChange={(_, d) => update(i, (x) => ({ ...x, notes: d.value }))}
              onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); void submit(answers); } }} /> :
            <Input value={a.other} disabled={locked} placeholder="Type something else…" aria-label={`Type something else for: ${q.question}`} input={{ enterKeyHint: 'send' }}
              onChange={(_, d) => { setError(''); update(i, (x) => ({ ...x, picks: q.multiSelect ? x.picks : d.value.trim() ? [] : x.picks, other: d.value })); }}
              onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); void submit(answers); } }} />}
          </div>
        );
      })}
      {error && <Text style={{ color: tokens.colorPaletteRedForeground1 }} data-testid="card-error">{error}</Text>}
      {screen === 'loading' && <Spinner size="tiny" label="Checking the terminal…" />}
      {step && !waiting && <Text data-testid="card-step">The terminal is part-way through this, so this card shows the step it is on now.</Text>}
      {(screen === 'scrolled' || screen === 'cutoff') && !waiting && (
        <Text data-testid="card-cutoff">The terminal is too short to show all of this. Answer here anyway: CodeWorks makes the terminal bigger for a moment, then puts it back.</Text>
      )}
      <div className={`${s.actions} ${s.bar} ${tight ? s.barTight : ''}`} data-testid="card-bar">
        {waiting ? <Text>Answered. Waiting for Claude to carry on…</Text> : (
          <>
            {review && <Button appearance="primary" icon={<Send20Filled />} disabled={busy} onClick={() => void submitReview()} data-testid="submit-review">Submit answers</Button>}
            {!review && !oneClick && <Button appearance="primary" icon={<Send20Filled />} disabled={locked} onClick={() => void submit(answers)}>{shown.length > 1 ? 'Send answers' : 'Send answer'}</Button>}
            {!review && oneClick && (answers[0]?.other.trim() || isSketchQuestion(shown[0])) && <Button appearance="primary" icon={<Send20Filled />} disabled={locked} onClick={() => void submit(answers)}>Send answer</Button>}
            {!review && decideLabel && !anySketch && <Button appearance="secondary" disabled={locked} data-testid="decide-for-me"
              onClick={() => void submit(answers.map((a) => (a.picks.length || a.other.trim() ? a : { ...a, picks: [], other: decideLabel })))}>{decideLabel}</Button>}
            {error || screen !== 'ready'
              ? <Button appearance="primary" disabled={busy} onClick={() => void cancel()} title="Press Esc in the picker: Claude is told you declined" data-testid="cancel-question">Cancel the question</Button>
              : <Button appearance="subtle" disabled={busy} onClick={() => void cancel()} title="Press Esc in the picker: Claude is told you declined">Don't answer</Button>}
            {busy && <Spinner size="tiny" />}
          </>
        )}
      </div>
    </Card>
  );
}
