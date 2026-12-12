import { useEffect, useState } from 'react';
import { Spinner, Text, makeStyles, mergeClasses, tokens } from '@fluentui/react-components';
import { Bot16Regular, ChevronDown12Regular, ChevronRight12Regular, ArrowMinimize16Regular, DismissCircle16Filled, Question16Regular, Wrench16Regular } from '@fluentui/react-icons';
import { api } from '../../lib/api';
import type { SessionView } from '../../lib/types';
import { duration } from './actions';
import { Slot } from '../../features/Slot';
import { statusLine, useClock, useStepBriefs } from './statusLine';

/**
 * What the Conversation window shows besides the two of them talking:
 * Claude's steps, which open with a tap (a touch screen has no hover) and go red when they failed, the questions with what
 * came of them, helpers' notices and compactions, and which helpers are at work.
 */
export interface StepRef { name: string; summary: string; id?: string; failed?: boolean }
export interface AskRow { question: string; header?: string; answer?: string; declined?: boolean; options?: Array<{ label: string; description?: string }> }
export interface NoticeRow { kind: 'helper' | 'compact'; title: string; detail?: string }
export interface StepDetail { name: string; fields: Array<{ label: string; value: string }>; output: string; failed: boolean; cut: boolean; withheld?: string; done?: boolean }

const useStyles = makeStyles({
  tools: { display: 'flex', flexWrap: 'wrap', gap: '5px', marginTop: '6px' },
  tool: {
    display: 'inline-flex', alignItems: 'center', gap: '5px', padding: '2px 9px', borderRadius: '999px', border: 'none', background: '#e0f2fe', color: '#075985', font: 'inherit',
    fontSize: '0.85em', maxWidth: '100%', minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap',
  },
  toolOpen: { cursor: 'pointer', ':hover': { background: '#bae6fd' } },
  toolFailed: { background: '#fee2e2', color: '#b91c1c', ':hover': { background: '#fecaca' } },
  toolText: { minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis' },
  detail: { width: '100%', marginTop: '6px', padding: '8px 10px', borderRadius: '8px', background: tokens.colorNeutralBackground1, border: `1px solid ${tokens.colorNeutralStroke2}`, display: 'grid', gap: '6px', minWidth: 0 },
  field: { display: 'grid', gap: '2px', minWidth: 0 },
  label: { color: tokens.colorNeutralForeground3, fontSize: tokens.fontSizeBase200 },
  value: { fontFamily: tokens.fontFamilyMonospace, fontSize: tokens.fontSizeBase200, whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' },
  output: { fontFamily: tokens.fontFamilyMonospace, fontSize: tokens.fontSizeBase200, whiteSpace: 'pre-wrap', overflowWrap: 'anywhere', maxHeight: '320px', overflowY: 'auto', margin: 0 },
  ask: { display: 'grid', gap: '2px', marginTop: '6px', padding: '6px 10px', borderRadius: '8px', borderLeft: `3px solid ${tokens.colorPaletteMarigoldBorderActive}`, background: tokens.colorNeutralBackground1 },
  askHead: { display: 'flex', gap: '5px', alignItems: 'center', color: tokens.colorNeutralForeground3, fontSize: tokens.fontSizeBase200 },
  notice: { display: 'flex', gap: '6px', alignItems: 'center', marginLeft: '40px', minWidth: 0, padding: '3px 10px', borderRadius: '8px', color: tokens.colorNeutralForeground2, background: tokens.colorNeutralBackground2, fontSize: '0.9em', border: 'none', font: 'inherit', textAlign: 'left' },
  noticeText: { flex: 1, minWidth: 0, overflowWrap: 'anywhere' },
  noticeOpen: { cursor: 'pointer', ':hover': { background: tokens.colorNeutralBackground2Hover } },
  failedRow: { display: 'flex', gap: '6px', alignItems: 'center', padding: '6px 10px', borderRadius: '8px', background: '#fee2e2', color: '#b91c1c' },
  strip: { borderTop: `1px solid ${tokens.colorNeutralStroke2}`, padding: '4px 12px', display: 'grid', gap: '4px', background: tokens.colorNeutralBackground2, minWidth: 0 },
  stripRow: { display: 'flex', gap: '6px', alignItems: 'center', minWidth: 0, border: 'none', background: 'none', font: 'inherit', color: tokens.colorNeutralForeground2, padding: '2px 0', textAlign: 'left', cursor: 'pointer' },
  stripText: { minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' },
  helper: { display: 'grid', gap: '1px', paddingLeft: '18px', minWidth: 0 },
});

/** One step opened: what it was told to do and what came back, as the server lets out (services/stepDetail.ts). */
function StepOpen({ sessionId, id }: { sessionId: string; id: string }) {
  const s = useStyles();
  const [d, setD] = useState<StepDetail | null>(null);
  const [err, setErr] = useState('');
  useEffect(() => {
    let live = true;
    api<StepDetail>(`/api/history/${encodeURIComponent(sessionId)}/step?tool=${encodeURIComponent(id)}`)
      .then((r) => { if (live) setD(r); }).catch((e: Error) => { if (live) setErr(e.message || "Couldn't read this step."); });
    return () => { live = false; };
  }, [sessionId, id]);
  if (err) return <div className={s.detail} data-testid="step-detail"><Text style={{ color: tokens.colorPaletteRedForeground1 }}>{err}</Text></div>;
  if (!d) return <div className={s.detail} data-testid="step-detail"><Spinner size="extra-tiny" label="Reading the step…" labelPosition="after" /></div>;
  return (
    <div className={s.detail} data-testid="step-detail">
      {d.fields.map((f, i) => <div key={i} className={s.field}><span className={s.label}>{f.label}</span><span className={s.value}>{f.value}</span></div>)}
      {d.withheld ? <Text data-testid="step-withheld">{d.withheld}</Text>
        : d.output ? <div className={s.field}><span className={s.label}>{d.failed ? 'It failed with' : 'What came back'}{d.cut ? ' (the middle is left out)' : ''}</span><pre className={s.output} data-testid="step-output">{d.output}</pre></div>
          : <Text className={s.label}>{d.done === false ? 'Still running: nothing has come back yet.' : 'Nothing came back.'}</Text>}
    </div>
  );
}

/** A message's steps. Each opens with a tap, one at a time, under the row. A question's step has its own row (AskRows). */
export function StepChips({ sessionId, tools }: { sessionId: string; tools: StepRef[] }) {
  const s = useStyles();
  const [open, setOpen] = useState<string | null>(null);
  const shown = tools.filter((t) => t.name !== 'AskUserQuestion');
  if (!shown.length) return null;
  return (
    <div className={s.tools}>
      {shown.map((t, j) => {
        const label = t.summary || t.name, icon = t.failed ? <DismissCircle16Filled /> : <Wrench16Regular />;
        const look = mergeClasses(s.tool, t.id ? s.toolOpen : undefined, t.failed ? s.toolFailed : undefined);
        return t.id
          ? <button key={j} type="button" className={look} title={t.summary} aria-expanded={open === t.id} data-testid="step-chip" data-failed={t.failed ? 'true' : undefined} onClick={() => setOpen((o) => (o === t.id ? null : t.id!))}>{icon}<span className={s.toolText}>{t.failed ? `Failed: ${label}` : label}</span></button>
          : <span key={j} className={look} title={t.summary} data-failed={t.failed ? 'true' : undefined}>{icon}<span className={s.toolText}>{t.failed ? `Failed: ${label}` : label}</span></span>;
      })}
      {open && <StepOpen key={open} sessionId={sessionId} id={open} />}
    </div>
  );
}

/** The questions Claude asked in a message, each with what came of it: they stay after the card has gone. */
export function AskRows({ asks, open = true, session }: { asks: AskRow[]; /** A question is open now: one with no answer yet may be it. */ open?: boolean; /** The session the rows belong to: features add to an answered row (slot conversation.answer). */ session?: SessionView }) {
  const s = useStyles();
  return <>{asks.map((a, i) => (
    <div key={i} className={s.ask} data-testid="ask-row">
      <span className={s.askHead}><Question16Regular />Claude asked{a.header ? ` (${a.header})` : ''}</span>
      <span>{a.question}</span>
      {a.answer !== undefined ? <><b data-testid="ask-answer">You answered: {a.answer}</b>{session && <Slot name="conversation.answer" props={{ session, ask: { question: a.question, ...(a.header ? { header: a.header } : {}), answer: a.answer, ...(a.options ? { options: a.options } : {}) } }} />}</>
        : a.declined ? <i data-testid="ask-declined">You didn't answer it</i>
          : open ? <i data-testid="ask-open">Waiting for your answer</i> : <i data-testid="ask-declined">It closed without an answer</i>}
    </div>
  ))}</>;
}

/** A helper's notice or a compaction, in the place it happened. A notice with more to it opens with a tap. */
export function NoticeLine({ notice, time }: { notice: NoticeRow; time: string }) {
  const s = useStyles();
  const [open, setOpen] = useState(false);
  const icon = notice.kind === 'compact' ? <ArrowMinimize16Regular /> : <Bot16Regular />;
  const row = <>{notice.detail && (open ? <ChevronDown12Regular /> : <ChevronRight12Regular />)}{icon}<span className={s.noticeText}>{notice.title}</span>{time && <Text size={100}>{time}</Text>}</>;
  return (
    <div data-testid="notice-row" data-kind={notice.kind}>
      {notice.detail
        ? <button type="button" className={mergeClasses(s.notice, s.noticeOpen)} style={{ width: 'calc(100% - 40px)' }} aria-expanded={open} data-testid="notice-toggle" onClick={() => setOpen((o) => !o)}>{row}</button>
        : <div className={s.notice}>{row}</div>}
      {open && notice.detail && <div className={s.detail} style={{ marginLeft: 40, width: 'calc(100% - 40px)' }}><pre className={s.output}>{notice.detail}</pre></div>}
    </div>
  );
}

/** The session ended in a failure, which leaves nothing in the log to show. */
export function FailedRow({ session }: { session: SessionView }) {
  const s = useStyles();
  if (session.status !== 'failed') return null;
  return <div className={s.failedRow} data-testid="session-failed"><DismissCircle16Filled /><span>Claude stopped with an error: {session.lastError?.message || 'no reason was given'}</span></div>;
}

/** Which helpers are at work and what the session is doing: the part of the Terminal's bottom lines the window lacked. */
export function HelpersStrip({ session }: { session: SessionView }) {
  return session.subagents.length ? <Helpers session={session} /> : null;
}

function Helpers({ session }: { session: SessionView }) {
  const s = useStyles();
  const now = useClock();
  const steps = useStepBriefs();
  const [open, setOpen] = useState(false);
  const n = session.subagents.length;
  return (
    <div className={s.strip} data-testid="helpers-strip">
      <button type="button" className={s.stripRow} aria-expanded={open} data-testid="helpers-toggle" onClick={() => setOpen((o) => !o)}>
        {open ? <ChevronDown12Regular /> : <ChevronRight12Regular />}<Bot16Regular />
        <b>{n === 1 ? '1 helper at work' : `${n} helpers at work`}</b>
        <span className={s.stripText}>{statusLine(session, steps[session.id], now)}</span>
      </button>
      {open && session.subagents.map((h) => (
        <div key={h.id} className={s.helper} data-testid="helper-row">
          <b>{h.type}{h.description ? `: ${h.description}` : ''}</b>
          <span className={s.stripText}>{h.activity} · {duration(h.startedAt)}</span>
        </div>
      ))}
    </div>
  );
}
