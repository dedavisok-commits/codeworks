import { useCallback, useEffect, useState, type ReactNode } from 'react';
import { Button, Input, ProgressBar, Spinner, Text, Badge, makeStyles, tokens } from '@fluentui/react-components';
import { ArrowUndo16Regular, DocumentText20Regular, Send16Filled, CheckmarkCircle20Filled, TaskListLtr20Regular } from '@fluentui/react-icons';
import { api } from '../../lib/api';
import { useApp } from '../../store/app';
import type { SessionView } from '../../lib/types';
import QuestionCard, { usePendingAsk } from './QuestionCard';
import Approval from './Approval';
import { ago } from './actions';
import { Slot } from '../../features/Slot';

/**
 * The Interview window (feature #4): Claude's current question as a big card with "Not sure, you decide", a progress
 * bar from the "3 of ~12" Claude puts in each question's header, the questions answered so far (each can be changed),
 * and the spec Claude keeps, live. When the spec says it's finished, "Send to planning" asks the same session for PLAN.md.
 */

export interface InterviewQuestion {
  id: string; question: string; header?: string; options: Array<{ label: string; description?: string }>; multiSelect?: boolean;
  answer: string | null; declined?: boolean; /** changed later: the first answer */ original?: string | null;
}
export interface InterviewState {
  idea: string; /** the interview's depth: quick, standard or full (Right-sized specs); absent from an older server */ size?: 'quick' | 'standard' | 'full'; specPath: string; spec: string | null; specAt: number | null; finished: boolean;
  questions: InterviewQuestion[]; progress: { n: number; total: number } | null; /** Explain it back: this interview asks about the student's own changes and the spec is their practice report */ mode?: 'explain'; /** null: no "you decide" button (a quiz) */ decideLabel: string | null; planPrompt: string; /** Send to planning was sent */ planned: boolean;
}

/** The message that changes an earlier answer (an open question is closed first, never answered with it; Claude then carries on). */
export const changeMessage = (question: string, answer: string) =>
  `I'm changing my answer to "${question}": ${answer}\nUpdate the spec, then carry on with the interview.`;

/** How far along: Claude's own "n of ~total" when it gave one, else the count answered so far. */
export function progressText(st: Pick<InterviewState, 'questions' | 'progress' | 'finished'>): { value: number | undefined; label: string } {
  const answered = st.questions.filter((q) => q.answer !== null).length;
  if (st.finished) return { value: 1, label: `Finished · ${answered} question${answered === 1 ? '' : 's'} answered` };
  if (st.progress) {
    const left = Math.max(0, st.progress.total - st.progress.n);
    return { value: Math.min(0.97, (st.progress.n - 1) / st.progress.total), label: `Question ${st.progress.n} of about ${st.progress.total}${left ? ` · about ${left} more after this` : ' · nearly done'}` };
  }
  return { value: answered ? undefined : 0, label: answered ? `${answered} answered` : 'Claude is reading the project before the first question' };
}

/* ---- a small, safe Markdown view for the spec (headings, lists, checkboxes, bold, code; no HTML) ---- */

function inline(text: string): ReactNode[] {
  const out: ReactNode[] = [];
  const re = /(\*\*[^*]+\*\*|`[^`]+`)/g;
  let last = 0, m: RegExpExecArray | null, k = 0;
  while ((m = re.exec(text))) {
    if (m.index > last) out.push(text.slice(last, m.index));
    const t = m[0];
    out.push(t.startsWith('**') ? <b key={k++}>{t.slice(2, -2)}</b> : <code key={k++} style={{ fontFamily: tokens.fontFamilyMonospace, fontSize: '0.92em', background: tokens.colorNeutralBackground3, padding: '0 4px', borderRadius: 4 }}>{t.slice(1, -1)}</code>);
    last = m.index + t.length;
  }
  if (last < text.length) out.push(text.slice(last));
  return out;
}

export function SpecDoc({ text }: { text: string }) {
  const blocks: ReactNode[] = [];
  let list: ReactNode[] = [];
  let para: string[] = [];
  let pre: string[] | null = null;
  const flush = () => {
    if (para.length) { blocks.push(<p key={blocks.length} style={{ margin: '6px 0', lineHeight: 1.55 }}>{inline(para.join(' '))}</p>); para = []; }
    if (list.length) { blocks.push(<ul key={blocks.length} style={{ margin: '4px 0 8px', paddingLeft: 22, lineHeight: 1.55 }}>{list}</ul>); list = []; }
  };
  for (const raw of text.split('\n')) {
    const line = raw.replace(/\s+$/, '');
    if (pre) { if (/^```/.test(line)) { blocks.push(<pre key={blocks.length} style={{ fontFamily: tokens.fontFamilyMonospace, background: tokens.colorNeutralBackground3, padding: 8, borderRadius: 6, overflowX: 'auto' }}>{pre.join('\n')}</pre>); pre = null; } else pre.push(raw); continue; }
    if (/^```/.test(line)) { flush(); pre = []; continue; }
    const h = /^(#{1,4})\s+(.*)$/.exec(line);
    if (h) { flush(); const size = [26, 21, 17, 15][h[1].length - 1]; blocks.push(<div key={blocks.length} role="heading" aria-level={h[1].length} style={{ fontSize: size, fontWeight: 700, margin: h[1].length === 1 ? '2px 0 8px' : '16px 0 4px' }}>{inline(h[2])}</div>); continue; }
    const li = /^\s*(?:[-*+]|\d+[.)])\s+(\[[ xX]\]\s+)?(.*)$/.exec(line);
    if (li) {
      if (para.length) { const p = para; para = []; blocks.push(<p key={blocks.length} style={{ margin: '6px 0', lineHeight: 1.55 }}>{inline(p.join(' '))}</p>); }
      const box = li[1] ? (/x/i.test(li[1]) ? '☑ ' : '☐ ') : '';
      list.push(<li key={list.length}>{box}{inline(li[2])}</li>);
      continue;
    }
    if (/^\|/.test(line)) { flush(); blocks.push(<div key={blocks.length} style={{ fontFamily: tokens.fontFamilyMonospace, whiteSpace: 'pre', overflowX: 'auto', fontSize: '0.9em' }}>{line}</div>); continue; }
    if (!line.trim()) { flush(); continue; }
    if (list.length) flush();
    para.push(line.trim());
  }
  if (pre) blocks.push(<pre key={blocks.length}>{pre.join('\n')}</pre>);
  flush();
  return <div data-testid="interview-spec">{blocks}</div>;
}

const useStyles = makeStyles({
  root: { display: 'grid', gridTemplateColumns: 'minmax(0, 11fr) minmax(0, 9fr)', height: '100%', minHeight: 0 },
  left: { overflowY: 'auto', padding: '16px 20px', display: 'flex', flexDirection: 'column', gap: '16px', minHeight: 0, '& > *': { flexShrink: 0 } },
  right: { overflowY: 'auto', padding: '16px 22px', borderLeft: `1px solid ${tokens.colorNeutralStroke2}`, background: tokens.colorNeutralBackground2, minHeight: 0 },
  idea: { color: tokens.colorNeutralForeground3, display: '-webkit-box', WebkitLineClamp: '3', WebkitBoxOrient: 'vertical', overflow: 'hidden', whiteSpace: 'pre-wrap' },
  waiting: { display: 'flex', gap: '10px', alignItems: 'center', padding: '22px 20px', borderRadius: '8px', background: tokens.colorNeutralBackground2 },
  done: { display: 'grid', gap: '10px', padding: '18px 20px', borderRadius: '8px', borderLeft: `4px solid ${tokens.colorPaletteGreenBorderActive}`, background: tokens.colorNeutralBackground2 },
  hist: { display: 'grid', gap: '8px' },
  item: { display: 'grid', gap: '6px', padding: '10px 12px', borderRadius: '8px', border: `1px solid ${tokens.colorNeutralStroke2}` },
  itemTop: { display: 'flex', gap: '8px', alignItems: 'baseline' },
  ans: { color: tokens.colorBrandForeground1, fontWeight: tokens.fontWeightSemibold },
  opts: { display: 'flex', gap: '6px', flexWrap: 'wrap' },
  muted: { color: tokens.colorNeutralForeground3 },
});

function useInterview(session: SessionView) {
  const [st, setSt] = useState<InterviewState | null>(null);
  const [err, setErr] = useState('');
  // Reload when this session's events move (a question asked or answered), and every few seconds for the spec file.
  const lastEvent = useApp((a) => { for (let i = a.events.length - 1; i >= 0; i--) if (a.events[i].session_id === session.id) return a.events[i].id; return 0; });
  const load = useCallback(() => api<InterviewState>(`/api/interviews/${session.id}`).then((r) => { setSt(r); setErr(''); }).catch((e) => setErr((e as Error).message)), [session.id]);
  useEffect(() => { const t = setTimeout(() => void load(), 400); return () => clearTimeout(t); }, [load, lastEvent]);
  useEffect(() => { const h = setInterval(() => void load(), 3000); return () => clearInterval(h); }, [load]);
  return { st, err, reload: load };
}

function Answered({ q, n, onChange, busy, readOnly = false }: { q: InterviewQuestion; n: number; onChange: (answer: string) => Promise<boolean>; busy: boolean; /** a quiz: answers are not changed afterwards */ readOnly?: boolean }) {
  const s = useStyles();
  const [open, setOpen] = useState(false);
  const [text, setText] = useState('');
  const send = async (a: string) => { if (a.trim() && (await onChange(a.trim()))) { setOpen(false); setText(''); } };
  return (
    <div className={s.item} data-testid="interview-answered">
      <div className={s.itemTop}>
        <Text weight="semibold" style={{ flexShrink: 0 }}>{n}.</Text>
        <Text style={{ flex: 1 }}>{q.question}</Text>
        {!readOnly && <Button size="small" appearance="subtle" icon={<ArrowUndo16Regular />} onClick={() => setOpen((x) => !x)}>{open ? 'Keep it' : q.declined ? 'Answer it' : 'Change'}</Button>}
      </div>
      <Text className={q.declined ? s.muted : s.ans}>{q.declined ? 'Not answered' : q.answer}</Text>
      {q.original !== undefined && <Text size={200} className={s.muted} data-testid="interview-changed-from">Changed from: {q.original ?? 'not answered'}</Text>}
      {open && (
        <div style={{ display: 'grid', gap: 6 }}>
          <div className={s.opts}>
            {q.options.filter((o) => o.label !== q.answer).map((o) => <Button key={o.label} size="small" disabled={busy} title={o.description} onClick={() => void send(o.label)}>{o.label}</Button>)}
          </div>
          <div style={{ display: 'flex', gap: 6 }}>
            <Input style={{ flex: 1 }} value={text} disabled={busy} placeholder="Or type the new answer…" aria-label={`New answer for: ${q.question}`}
              onChange={(_, d) => setText(d.value)} onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); void send(text); } }} />
            <Button appearance="primary" icon={<Send16Filled />} disabled={busy || !text.trim()} onClick={() => void send(text)}>Change answer</Button>
          </div>
        </div>
      )}
    </div>
  );
}

export default function InterviewView({ session }: { session: SessionView }) {
  const s = useStyles();
  const { st, err, reload } = useInterview(session);
  const ask = usePendingAsk(session, !!session.interview);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<{ text: string; bad?: boolean } | null>(null);
  const [plannedHere, setPlanned] = useState(false);

  if (!session.interview) return <Text style={{ padding: 16, display: 'block' }}>This session wasn't started with "Interview me", so there is no interview to show.</Text>;
  if (!st) return <div style={{ padding: 16 }}>{err ? <Text>{err}</Text> : <Spinner size="tiny" label="Loading the interview…" />}</div>;

  /** Send a message to Claude the way the Conversation window's Send does, except an open question is always closed first (never answered with it). */
  const say = async (text: string, done: string): Promise<boolean> => {
    if (!session.tmux) { setNote({ text: "This session isn't running in CodeWorks any more.", bad: true }); return false; }
    setBusy(true); setNote(null);
    try {
      // answer: false: a change or the planning request is never typed into an open question as its answer (it closes it).
      const r = await api<{ sent?: boolean; warning?: string; note?: string }>(`/api/sessions/${encodeURIComponent(session.tmux)}/input`, { body: { text, submit: true, answer: false } });
      // `note`: what Send did with a question that was open (typed in as its answer, or closed first): said too.
      setNote(r.sent === false ? { text: r.warning ?? "It didn't send.", bad: true } : { text: r.note ? `${done} ${r.note}` : done });
      void reload();
      return r.sent !== false;
    } catch (e) { setNote({ text: `Not sent: ${(e as Error).message}`, bad: true }); return false; } finally { setBusy(false); }
  };

  // A question the owner didn't answer (closed by Esc, or by sending a change) that Claude asked again later shows once, as the later one.
  const answered = st.questions.filter((q, i) => q.answer !== null || (q.declined && !st.questions.slice(i + 1).some((x) => x.question === q.question)));
  // Esc in the picker (or "Don't answer") sends no hook event, so the hooks still show the question as open: the
  // transcript says whether it was answered or declined.
  const askOpen = ask && !st.questions.some((q) => q.id.startsWith(`${ask.id}:`) && (q.answer !== null || q.declined)) ? ask : null;
  const explain = st.mode === 'explain';
  const planned = st.planned || plannedHere;
  const starting = st.questions.length === 0 && Date.now() - session.startedAt < 3 * 60_000 && session.status !== 'done';
  const p = progressText(st);
  let current: ReactNode;
  if (askOpen) {
    current = <QuestionCard key={askOpen.id} session={session} questions={askOpen.questions} big decideLabel={st.decideLabel ?? undefined} source={askOpen.source}
      fallback={session.status === 'needs_input' ? <Approval session={session} /> : <div className={s.waiting}><Spinner size="tiny" /><Text>Waiting for the question to show in the terminal…</Text></div>} />;
  } else if (session.status === 'needs_input') {
    current = <Approval session={session} />;
  } else if (st.finished && explain) {
    current = (
      <div className={s.done} data-testid="interview-finished">
        <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}><CheckmarkCircle20Filled primaryFill={tokens.colorPaletteGreenForeground1} /><Text weight="semibold" size={500}>Your report is ready</Text></div>
        <Text>It's in <code>{st.specPath}</code>. Read it on the right. It is practice, not a grade, and it stays on this server.</Text>
      </div>
    );
  } else if (st.finished) {
    current = (
      <div className={s.done} data-testid="interview-finished">
        <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}><CheckmarkCircle20Filled primaryFill={tokens.colorPaletteGreenForeground1} /><Text weight="semibold" size={500}>The spec is finished</Text></div>
        <Text>It's in <code>{st.specPath}</code>. Read it on the right; change any answer below and Claude updates it.</Text>
        <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
          <Button appearance="primary" icon={<TaskListLtr20Regular />} disabled={busy || planned || session.status === 'working'}
            title="Claude writes PLAN.md from the spec (a checklist the Whole plan meter tracks). Nothing is built until you say so."
            onClick={async () => { if (await say(st.planPrompt, 'Sent. Claude is writing PLAN.md from the spec.')) setPlanned(true); }}>
            {planned ? 'Sent to planning' : 'Send to planning'}
          </Button>
          <Text size={200} className={s.muted}>Writes PLAN.md (a new section if there is one already). Nothing gets built yet.</Text>
        </div>
        <Slot name="interview.finished" props={{ session, specPath: st.specPath }} />
      </div>
    );
  } else if (session.status === 'working' || starting) {
    current = <div className={s.waiting}><Spinner size="tiny" /><Text>{explain ? (st.questions.length === 0 ? 'Claude is reading your changes before the first question…' : 'Claude is thinking of the next question…') : st.questions.length === 0 ? 'Claude is looking at the project before the first question…' : 'Claude is updating the spec and thinking of the next question…'}</Text></div>;
  } else {
    current = <div className={s.waiting}><Text>{!session.tmux || session.status === 'done' ? 'This session has ended. Continue it from Home to carry on with the interview.' : "Claude isn't asking anything right now. Type in the Conversation window to tell it to carry on."}</Text></div>;
  }

  return (
    <div className={s.root} data-testid="interview-view">
      <div className={s.left}>
        <div style={{ display: 'grid', gap: 4 }}>
          <Text weight="semibold" size={600}>{explain ? 'Explain my work' : 'Interview'}</Text>
          <Text className={s.idea} title={st.idea}>{st.idea}</Text>
          {st.size && st.size !== 'standard' && <Text size={200} className={s.muted} data-testid="interview-size">{st.size === 'quick' ? 'Quick interview: a short spec for a small job.' : 'Full interview: deeper questions, with principles and checkable requirements.'}</Text>}
        </div>
        <div style={{ display: 'grid', gap: 6 }}>
          <ProgressBar value={p.value} thickness="large" color={st.finished ? 'success' : 'brand'} aria-label="Interview progress" />
          <Text size={300} data-testid="interview-progress">{p.label}</Text>
        </div>
        {current}
        {note && <Text style={{ color: note.bad ? tokens.colorPaletteRedForeground1 : tokens.colorPaletteGreenForeground1 }}>{note.text}</Text>}
        {answered.length > 0 && (
          <div className={s.hist}>
            <Text weight="semibold">Your answers so far</Text>
            {answered.map((q, i) => <Answered key={q.id} q={q} n={i + 1} busy={busy} readOnly={explain}
              onChange={async (a) => {
                if (!(await say(changeMessage(q.question, a), 'Sent. Claude will update the spec, then carry on.'))) return false;
                await api(`/api/interviews/${session.id}/change`, { body: { questionId: q.id, answer: a } }).catch(() => undefined);
                void reload();
                return true;
              }} />)}
          </div>
        )}
      </div>
      <div className={s.right}>
        <div style={{ display: 'flex', gap: 8, alignItems: 'center', marginBottom: 10 }}>
          <DocumentText20Regular />
          <Text weight="semibold" style={{ flex: 1, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }} title={st.specPath}>{st.specPath}</Text>
          {st.spec !== null && <Badge appearance="tint" color={st.finished ? 'success' : 'informative'}>{st.finished ? 'Finished' : 'Draft'}</Badge>}
          {st.specAt && <Text size={200} className={s.muted}>updated {ago(st.specAt)}</Text>}
        </div>
        {st.spec === null ? <Text className={s.muted}>{explain ? 'Your report appears here when the questions are done.' : 'Claude writes the spec here as you answer. It appears once Claude has created the file.'}</Text> : <SpecDoc text={st.spec} />}
      </div>
    </div>
  );
}
