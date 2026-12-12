import { useId, useState } from 'react';
import { Text, makeStyles, mergeClasses, tokens } from '@fluentui/react-components';
import type { SessionView } from '../../lib/types';
import { ago } from './actions';
import {
  capital, chipText, currentStep, etaLine, etaText, fmtMin, howText, reminderText, trackEntryText, trackEtaBasis, trackEtaText, trackLine,
  useTodo, whenText, whoLines,
  type StepClaude, type StepState, type TodoMeter, type TodoPlanItem, type TodoStep, type TodoView, type TrackView,
} from './todo';

/**
 * The To-do & plan window: the current task's steps from Claude's step checklist, each
 * clickable for When / How / Who / ETA, and the whole plan (PLAN.md). The meters say how their estimate was worked out.
 */

/** A step running past its estimate: its chip, and (red only) its ETA line. */
const OVER = { color: '#dc2626', fontWeight: 600 } as const;
const OVER_TEXT = { color: '#dc2626' } as const;
/** An item that waits on the owner. */
const WAITS = { color: tokens.colorStatusWarningForeground3, fontWeight: 600 } as const;
const ICON: Record<StepState, string> = { done: '✅', running: '▶️', waiting: '⏳', paused: '⏸️', later: '⬜' };
const PLAN_ROWS: Array<[keyof StepClaude, string]> = [['when', 'When'], ['how', 'How'], ['who', 'Who'], ['eta', 'ETA']];
const basename = (f: string) => f.split('/').pop() ?? f;

const useStyles = makeStyles({
  root: { display: 'grid', gap: '10px', alignContent: 'start', minWidth: 0 },
  meter: { display: 'grid', gap: '4px', minWidth: 0 },
  meterTop: { display: 'flex', justifyContent: 'space-between', gap: '8px', fontSize: tokens.fontSizeBase200 },
  track: { height: '10px', borderRadius: '5px', background: tokens.colorNeutralBackground5, overflow: 'hidden' },
  muted: { color: tokens.colorNeutralForeground3 },
  quiet: { padding: '4px 8px', borderRadius: '6px', color: tokens.colorStatusWarningForeground3, background: tokens.colorStatusWarningBackground1, border: `1px solid ${tokens.colorStatusWarningBorder1}` },
  list: { display: 'grid', gap: '1px', minWidth: 0 },
  row: {
    display: 'flex', alignItems: 'baseline', gap: '8px', width: '100%', boxSizing: 'border-box', padding: '5px 8px', margin: 0, textAlign: 'left',
    border: 'none', borderRadius: '6px', background: 'transparent', color: 'inherit', fontFamily: 'inherit', fontSize: tokens.fontSizeBase300, lineHeight: tokens.lineHeightBase300,
    cursor: 'pointer', ':hover': { background: tokens.colorSubtleBackgroundHover }, ':focus-visible': { outline: `2px solid ${tokens.colorStrokeFocus2}`, outlineOffset: '-2px' },
  },
  still: { cursor: 'default', ':hover': { background: 'transparent' } },
  icon: { flexShrink: 0, width: '1.4em', textAlign: 'center' },
  num: { flexShrink: 0, color: tokens.colorNeutralForeground3, fontVariantNumeric: 'tabular-nums' },
  text: { flex: '1 1 auto', minWidth: 0, overflowWrap: 'anywhere' },
  chip: { flexShrink: 0, maxWidth: '55%', fontSize: tokens.fontSizeBase200, color: tokens.colorNeutralForeground3, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' },
  detail: {
    display: 'grid', gap: '6px', margin: '2px 8px 8px 30px', padding: '8px 10px', borderRadius: '6px', fontSize: tokens.fontSizeBase200, lineHeight: tokens.lineHeightBase200,
    background: tokens.colorNeutralBackground2, borderLeft: `3px solid ${tokens.colorBrandStroke1}`,
  },
  drow: { display: 'grid', gridTemplateColumns: '44px 1fr', gap: '10px', alignItems: 'baseline' },
  dlabel: { fontWeight: tokens.fontWeightSemibold, color: tokens.colorNeutralForeground2 },
  dvalue: { display: 'grid', gap: '2px', minWidth: 0, overflowWrap: 'anywhere' },
  planned: { color: tokens.colorNeutralForeground3 },
  sections: { display: 'flex', flexWrap: 'wrap', gap: '2px 14px' },
  trackEta: { color: tokens.colorNeutralForeground2 },
  trackRow: { fontSize: tokens.fontSizeBase200, lineHeight: tokens.lineHeightBase200, color: tokens.colorNeutralForeground2, padding: '3px 8px' },
  trackHead: { fontWeight: tokens.fontWeightSemibold, color: tokens.colorNeutralForeground2 },
  trackItem: { display: 'grid', gap: '1px', minWidth: 0, overflowWrap: 'anywhere' },
  older: { borderTop: `1px dashed ${tokens.colorNeutralStroke2}`, paddingTop: '4px', color: tokens.colorNeutralForeground3 },
});

/**
 * Claude's track record with its estimates: one line under the Current task meter (click it for the full list of timed
 * steps, and the reminders CodeWorks gave Claude about its checklist in this session).
 */
function TrackRecord({ t, open, onToggle }: { t: TrackView; open: boolean; onToggle: () => void }) {
  const s = useStyles();
  const id = useId();
  return (
    <div>
      <button type="button" className={mergeClasses(s.row, s.trackRow)} data-testid="todo-track" aria-expanded={open} aria-controls={open ? id : undefined} onClick={onToggle}>
        <span className={s.text}>{trackLine(t)}</span>
        <span className={s.chip}>{open ? 'hide' : 'show all'}</span>
      </button>
      {open && (
        <div id={id} className={s.detail} data-testid="todo-track-detail">
          <span className={s.trackHead}>Timed steps, newest first{t.steps.length ? ` (the record counts the latest ${t.count})` : ''}</span>
          {!t.steps.length && <span>None yet. A step counts once Claude ticks it, if it had an ETA line and CodeWorks saw it start.</span>}
          {t.steps.map((e, i) => (
            <div key={e.id || i} className={mergeClasses(s.trackItem, i === t.count ? s.older : undefined)} data-testid="todo-track-step">
              {i === t.count && <span>Older (not counted)</span>}
              <span style={e.workMin > e.estimateMin ? OVER_TEXT : undefined}>{e.text}</span>
              <span className={s.muted}>{trackEntryText(e)}</span>
            </div>
          ))}
          <span className={s.trackHead}>Reminders CodeWorks gave Claude about its checklist in this session</span>
          {!t.reminders.length && <span data-testid="todo-track-no-reminders">None.</span>}
          {t.reminders.map((r, i) => <span key={i} data-testid="todo-track-reminder">{reminderText(r)}</span>)}
        </div>
      )}
    </div>
  );
}

/**
 * A progress meter: done of total, the bar, the ETA line and how that ETA was worked out. compact (the Conversation
 * window's strip) puts the ETA and its basis on one line, cut short with the whole text on hover.
 */
export function TodoMeterBar({ title, m, color, compact = false }: { title: string; m: TodoMeter | null; color: string; compact?: boolean }) {
  const s = useStyles();
  const eta = m ? etaLine(m.eta, m.total - m.done) : '';
  const basis = m ? capital(m.eta.basis) : '';
  return (
    <div className={s.meter}>
      <div className={s.meterTop}><Text weight="semibold">{title}</Text><Text>{m ? `${m.done} of ${m.total} · ${m.percent}%` : 'no checklist yet'}</Text></div>
      <div className={s.track}><div style={{ width: `${m?.percent ?? 0}%`, height: '100%', background: color, transition: 'width .4s' }} /></div>
      {!m ? <Text size={200} className={s.muted}>{title === 'Current task' ? 'Appears when Claude lists its steps' : 'Add PLAN.md to the project'}</Text>
        : compact ? (
          <Text size={200} block truncate wrap={false} className={s.muted} title={basis ? `${eta} · ${basis}` : eta}>
            <span data-testid="meter-eta">{eta}</span>{basis && <> · <span data-testid="meter-basis">{basis}</span></>}
          </Text>
        ) : (
          <>
            <Text size={200} weight="semibold" data-testid="meter-eta">{eta}</Text>
            {basis && <Text size={200} className={s.muted} data-testid="meter-basis">{basis}</Text>}
          </>
        )}
    </div>
  );
}

/** One line of a step's details: the label, then its lines (Claude's own plan lines in grey). */
function DetailRow({ label, testid, lines, over = false }: { label: string; testid?: string; lines: Array<string | false>; over?: boolean }) {
  const s = useStyles();
  return (
    <div className={s.drow} data-testid={testid} style={over ? OVER_TEXT : undefined}>
      <span className={s.dlabel}>{label}</span>
      <div className={s.dvalue}>{lines.filter((l): l is string => !!l).map((l, i) => <div key={i} className={l.startsWith("Claude's plan: ") ? s.planned : undefined}>{l}</div>)}</div>
    </div>
  );
}

function StepRow({ st, view, current, open, onToggle }: { st: TodoStep; view: TodoView; current: number | null; open: boolean; onToggle: () => void }) {
  const s = useStyles();
  const id = useId();
  const chip = chipText(st, current);
  return (
    <div>
      <button type="button" className={s.row} data-testid="todo-step" data-state={st.state} aria-expanded={open} aria-controls={open ? id : undefined} onClick={onToggle}>
        <span className={s.icon}>{ICON[st.state]}</span>
        <span className={s.num}>{st.n}.</span>
        <span className={s.text} style={st.state === 'done' ? { textDecoration: 'line-through' } : undefined}>{st.text}</span>
        {chip && <span className={s.chip} data-testid="todo-step-chip" data-over={st.over ? 'true' : undefined} style={st.over ? OVER : st.waitsOnOwner && st.state === 'later' ? WAITS : undefined} title={chip}>{chip}</span>}
      </button>
      {open && (
        <div id={id} className={s.detail} data-testid="todo-step-detail">
          <DetailRow label="When" testid="todo-detail-when" lines={[whenText(st, current), !!st.claude.when && `Claude's plan: ${st.claude.when}`]} />
          <DetailRow label="How" testid="todo-detail-how" lines={[howText(st, view.source)]} />
          <DetailRow label="Who" testid="todo-detail-who" lines={whoLines(st, view.now)} />
          <DetailRow label="ETA" testid="todo-detail-eta" lines={[etaText(st)]} over={st.over} />
        </div>
      )}
    </div>
  );
}

/** An open PLAN.md item; clickable when Claude wrote detail lines under it. */
function PlanItemRow({ it, open, onToggle }: { it: TodoPlanItem; open: boolean; onToggle: () => void }) {
  const s = useStyles();
  const id = useId();
  const rows = PLAN_ROWS.filter(([k]) => it.claude[k]);
  const chip = it.waitsOnOwner ? 'waits on you' : it.estimateMin !== null ? `about ${fmtMin(it.estimateMin)}` : '';
  const body = (
    <>
      <span className={s.icon}>⬜</span>
      <span className={s.text}>{it.text}</span>
      {chip && <span className={s.chip} data-testid="todo-plan-chip" style={it.waitsOnOwner ? WAITS : undefined} title={chip}>{chip}</span>}
    </>
  );
  if (!rows.length) return <div className={mergeClasses(s.row, s.still)} data-testid="todo-plan-item">{body}</div>;
  return (
    <div>
      <button type="button" className={s.row} data-testid="todo-plan-item" aria-expanded={open} aria-controls={open ? id : undefined} onClick={onToggle}>{body}</button>
      {open && <div id={id} className={s.detail} data-testid="todo-plan-detail">{rows.map(([k, label]) => <DetailRow key={k} label={label} lines={[it.claude[k]]} />)}</div>}
    </div>
  );
}

function sourceLine(v: TodoView): string {
  if (v.source === "Claude's to-do list") return "From Claude's own to-do list";
  return `From the step checklist${v.file ? ` ${basename(v.file)}` : ''}${v.changedAt !== null ? `, changed ${ago(v.changedAt, v.now)}` : ''}`;
}

/** The To-do & plan window's body (the token totals below it stay in views.tsx). */
export function TodoPlanView({ session }: { session: SessionView }) {
  const s = useStyles();
  const v = useTodo(session.id);
  // Open details, by step: several may be open at once, and a new list (other texts) starts closed.
  const [open, setOpen] = useState<ReadonlySet<string>>(() => new Set());
  const toggle = (key: string) => setOpen((o) => { const n = new Set(o); if (!n.delete(key)) n.add(key); return n; });
  const steps = v?.steps ?? [];
  const current = currentStep(steps);
  const quiet = v?.quietMin ?? null;
  const plan = v?.plan ?? null;
  const more = plan ? plan.total - plan.done - plan.open.length : 0;
  return (
    <div className={s.root} data-testid="todo-plan">
      <TodoMeterBar title="Current task" m={v?.task ?? null} color="#2563eb" />
      {v?.task && trackEtaText(v.track) && (
        <Text size={200} className={s.trackEta} data-testid="todo-track-eta" title={trackEtaBasis(v.track)}>{trackEtaText(v.track)}</Text>
      )}
      {v && <TrackRecord t={v.track} open={open.has('track')} onToggle={() => toggle('track')} />}
      {v?.source && <Text size={200} className={s.muted} data-testid="todo-source" title={v.file ?? undefined}>{sourceLine(v)}</Text>}
      {quiet !== null && quiet >= 10 && session.status === 'working' && (
        <Text size={200} className={s.quiet} data-testid="todo-quiet">The list hasn't changed for {quiet} min of work</Text>
      )}
      {v && steps.length > 0 && (
        <>
          <div className={s.list}>
            {steps.map((st) => {
              const key = `s${st.n}:${st.text}`;
              return <StepRow key={key} st={st} view={v} current={current} open={open.has(key)} onToggle={() => toggle(key)} />;
            })}
          </div>
          <Text size={200} className={s.muted} data-testid="todo-help">Click a step to see when, how, who and how long. Times count Claude's working time only: not time waiting for you, and not nights.</Text>
        </>
      )}
      <TodoMeterBar title="Whole plan" m={plan} color="#16a34a" />
      {plan && plan.sections.length > 0 && (
        <div className={s.sections}>{plan.sections.map((sec, i) => <Text key={i} size={200} data-testid="todo-plan-section"><b>{sec.name}</b> · {sec.done}/{sec.total}</Text>)}</div>
      )}
      {plan && plan.open.length > 0 && (
        <div className={s.list}>
          {plan.open.map((it) => {
            const key = `p${it.n}:${it.text}`;
            return <PlanItemRow key={key} it={it} open={open.has(key)} onToggle={() => toggle(key)} />;
          })}
        </div>
      )}
      {plan && more > 0 && (
        <Text size={200} className={s.muted}>{plan.open.length ? '…and ' : ''}{more} {plan.open.length ? 'more ' : ''}open item{more === 1 ? '' : 's'} in {basename(plan.file) || plan.source || 'the plan'}</Text>
      )}
    </div>
  );
}
