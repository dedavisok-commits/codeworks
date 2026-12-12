import { useEffect, useState, type KeyboardEvent } from 'react';
import { Badge, Button, Input, MessageBar, MessageBarBody, Select, Spinner, Text, Textarea, makeStyles, tokens } from '@fluentui/react-components';
import {
  Add16Regular, ArrowClockwise16Regular, ArrowDown16Regular, ArrowUp16Regular, ChevronDown16Regular, ChevronRight16Regular, Delete16Regular,
  Edit16Regular, Pause16Regular, Play16Regular,
} from '@fluentui/react-icons';
import type { SessionView } from '../../lib/types';
import { CopyButton } from '../views';
import { fmtTime } from './askClaude';
import { useBoxLabel } from './BoxTag';
import { Slot } from '../../features/Slot';
import { useSlotProject } from './slotProject';
import {
  fromLocalInput, holdText, jobAdd, jobDelete, jobEdit, jobMove, jobPause, jobRetry, pausedText, splitJobs, toLocalInput, useUpNext, waitText,
  type UpNextJob, type WaitChoice,
} from './upNext';

/**
 * The Up next window: the owner lines up jobs for this session while it works. Each waits until the session is free (its turn
 * has really ended, no question is on screen, nothing was typed there in the last minute, its checklist is all ticked) and
 * then goes through the normal Send, one at a time and in order, marked "Sent 2:05 PM". Before a job goes he can edit,
 * move, pause or delete it, and a job can wait for a set time or for his 5-hour limit to reset. Jobs waiting when the
 * session ends are paused, with the reason on each.
 */

const useStyles = makeStyles({
  root: { display: 'grid', gridTemplateRows: 'auto minmax(0, 1fr)', height: '100%', minHeight: 0 },
  top: { display: 'grid', gap: '6px', padding: '10px 12px', borderBottom: `1px solid ${tokens.colorNeutralStroke2}`, background: tokens.colorNeutralBackground2 },
  addRow: { display: 'grid', gridTemplateColumns: 'minmax(0, 1fr) auto', gap: '8px', alignItems: 'end' },
  waitRow: { display: 'flex', gap: '8px', alignItems: 'center', flexWrap: 'wrap' },
  list: { overflowY: 'auto', padding: '10px 12px', display: 'flex', flexDirection: 'column', gap: '10px', minHeight: 0, '& > *': { flexShrink: 0 } },
  card: { display: 'grid', gap: '6px', padding: '10px 12px', borderRadius: '8px', border: `1px solid ${tokens.colorNeutralStroke2}`, background: tokens.colorNeutralBackground1, minWidth: 0 },
  head: { display: 'flex', gap: '8px', alignItems: 'center', flexWrap: 'wrap' },
  jid: { fontFamily: tokens.fontFamilyMonospace },
  text: { whiteSpace: 'pre-wrap', wordBreak: 'break-word', lineHeight: 1.5 },
  actions: { display: 'flex', gap: '6px', alignItems: 'center', flexWrap: 'wrap' },
  toggle: { justifySelf: 'start', alignSelf: 'flex-start' },
  muted: { color: tokens.colorNeutralForeground3 },
  error: { color: tokens.colorPaletteRedForeground1 },
});

/** Enter does it, Shift+Enter makes a new line (and nothing fires while an input method is composing). */
const onEnter = (go: () => void) => (e: KeyboardEvent<HTMLTextAreaElement>) => {
  if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); go(); }
};

type Pick = { kind: 'free' | 'time' | 'reset'; time: string };
const pickOf = (j?: UpNextJob): Pick => ({ kind: j?.wait?.kind ?? 'free', time: j?.wait?.kind === 'time' ? toLocalInput(j.wait.at) : '' });
/** What the picker says, as the server takes it; a string is why it can't be used yet. */
function choiceOf(p: Pick): WaitChoice | string {
  if (p.kind === 'free') return null;
  if (p.kind === 'reset') return { kind: 'reset' };
  const at = fromLocalInput(p.time);
  return Number.isFinite(at) ? { kind: 'time', at } : 'Pick the time first.';
}

/** When a job goes: as soon as the session is free, at a set time, or after the 5-hour limit resets. */
function WaitPicker({ value, onChange, reset, now, none }: { value: Pick; onChange(p: Pick): void; reset: number | null; now: number; none?: boolean }) {
  const s = useStyles();
  return (
    <div className={s.waitRow}>
      <Text size={200}>Goes</Text>
      <Select size="small" aria-label="When it goes" value={value.kind} onChange={(_, d) => onChange({ ...value, kind: d.value as Pick['kind'], time: d.value === 'time' && !value.time ? toLocalInput(now + 3600_000) : value.time })}>
        <option value="free">as soon as the session is free</option>
        <option value="time">at a set time</option>
        <option value="reset" disabled={reset === null}>{none ? 'after the 5-hour limit resets (your plan has no 5-hour limit)' : reset === null ? 'after the 5-hour limit resets (not known yet)' : `after the 5-hour limit resets (${fmtTime(reset, now)})`}</option>
      </Select>
      {value.kind === 'time' && <Input size="small" type="datetime-local" aria-label="Time it goes" value={value.time} onChange={(_, d) => onChange({ ...value, time: d.value })} />}
    </div>
  );
}

function JobItem({ job, place, last, now, busy, error, reset, none, onAct, onSave }: {
  job: UpNextJob; place: number; last: boolean; now: number; busy: boolean; error?: string; reset: number | null; none?: boolean;
  onAct(what: 'up' | 'down' | 'pause' | 'resume' | 'retry' | 'delete'): void; onSave(text: string, wait: WaitChoice): Promise<boolean>;
}) {
  const s = useStyles();
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState('');
  const [pick, setPick] = useState<Pick>(pickOf());
  const [why, setWhy] = useState('');
  useEffect(() => { if (job.status !== 'waiting') setEditing(false); }, [job.status]);
  const save = async () => {
    const c = choiceOf(pick);
    if (typeof c === 'string') { setWhy(c); return; }
    if (draft.trim() && !busy && (await onSave(draft.trim(), c))) setEditing(false);
  };
  const failed = job.status === 'failed';
  const sending = job.status === 'sending';
  const border = failed ? '#dc2626' : sending ? '#2563eb' : job.paused ? tokens.colorNeutralStroke1 : '#1e3a8a';
  return (
    <div className={s.card} style={{ borderLeft: `4px solid ${border}` }} data-testid="up-next-job" data-jid={job.id} data-status={job.status}>
      <div className={s.head}>
        <Text weight="semibold">{`${place}.`}</Text>
        <Text className={s.jid}>{job.id}</Text>
        {failed && <Badge appearance="tint" color="danger">Didn&apos;t send</Badge>}
        {sending && <Badge appearance="tint" color="brand" icon={<Spinner size="extra-tiny" />}>Sending…</Badge>}
        {job.paused && !failed && <Badge appearance="tint" color="informative">Paused</Badge>}
        {job.wait && <Text size={200} className={s.muted} data-testid="up-next-wait">{waitText(job.wait, now)}</Text>}
        <Text size={200} className={s.muted} style={{ marginLeft: 'auto' }} title={new Date(job.addedAt).toLocaleString()}>{`Added ${fmtTime(job.addedAt, now)}`}</Text>
      </div>
      {editing ? (
        <div style={{ display: 'grid', gap: 6 }}>
          <Textarea value={draft} onChange={(_, d) => setDraft(d.value)} aria-label="The job" resize="vertical" autoFocus textarea={{ style: { minHeight: 56 } }}
            onKeyDown={(e) => { if (e.key === 'Escape') { e.preventDefault(); setEditing(false); } else onEnter(() => void save())(e); }} />
          <WaitPicker value={pick} onChange={(p) => { setPick(p); setWhy(''); }} reset={reset} now={now} none={none} />
          <div className={s.actions}>
            <Button appearance="primary" disabled={busy || !draft.trim()} onClick={() => void save()}>Save</Button>
            <Button onClick={() => setEditing(false)}>Cancel</Button>
            <Text size={200} className={s.muted}>Enter saves · Shift+Enter new line · Esc cancels</Text>
          </div>
          {why && <Text size={200} className={s.error}>{why}</Text>}
        </div>
      ) : (
        <Text block className={s.text}>{job.text}</Text>
      )}
      {failed && job.error && <Text size={200} className={s.error} data-testid="up-next-failed">{job.error}</Text>}
      {pausedText(job) && <Text size={200} className={s.muted} data-testid="up-next-paused-why">{pausedText(job)}</Text>}
      {!editing && !sending && (
        <div className={s.actions}>
          {failed ? (
            <Button size="small" icon={<ArrowClockwise16Regular />} disabled={busy} onClick={() => onAct('retry')} title="Put it back in the list: it goes again once the session is free">Try again</Button>
          ) : (
            <>
              <Button size="small" icon={<ArrowUp16Regular />} disabled={busy || place === 1} onClick={() => onAct('up')} aria-label="Move up" title="Move up: goes sooner" />
              <Button size="small" icon={<ArrowDown16Regular />} disabled={busy || last} onClick={() => onAct('down')} aria-label="Move down" title="Move down: goes later" />
              <Button size="small" icon={job.paused ? <Play16Regular /> : <Pause16Regular />} disabled={busy} onClick={() => onAct(job.paused ? 'resume' : 'pause')}
                title={job.paused ? 'Let it go again in its place' : 'Hold it back: the jobs after it go first'}>{job.paused ? 'Resume' : 'Pause'}</Button>
              <Button size="small" icon={<Edit16Regular />} disabled={busy} onClick={() => { setDraft(job.text); setPick(pickOf(job)); setWhy(''); setEditing(true); }}>Edit</Button>
            </>
          )}
          <Button size="small" icon={<Delete16Regular />} disabled={busy} onClick={() => onAct('delete')} title="Take it off the list">Delete</Button>
        </div>
      )}
      {error && <Text size={200} className={s.error}>{error}</Text>}
    </div>
  );
}

export default function UpNextView({ session }: { session: SessionView }) {
  const s = useStyles();
  const { data, error, reload } = useUpNext(session.id);
  const boxLabel = useBoxLabel(session.host);
  const slotProject = useSlotProject(session);
  const [text, setText] = useState('');
  const [pick, setPick] = useState<Pick>(pickOf());
  const [busy, setBusy] = useState(false);
  const [addError, setAddError] = useState('');
  const [itemError, setItemError] = useState<{ jid: string; text: string } | null>(null);
  const [showSent, setShowSent] = useState(false);
  const list = data ? (Array.isArray(data.list) ? data.list : null) : undefined; // undefined: still loading
  const now = Date.now();
  const reset = data?.fiveHourReset ?? null;
  const none = data?.noFiveHour === true;
  const { toGo, sent } = splitJobs(list ?? []);
  const hold = holdText(data?.hold ?? null, now);

  const add = async () => {
    const t = text.trim();
    if (!t || busy || !list) return;
    const c = choiceOf(pick);
    if (typeof c === 'string') { setAddError(c); return; }
    setBusy(true); setAddError('');
    try { await jobAdd(session.id, t, c); setText(''); setPick(pickOf()); } catch (e) { setAddError((e as Error).message); } finally { setBusy(false); void reload(); }
  };
  const run = async (jid: string, call: () => Promise<unknown>): Promise<boolean> => {
    setBusy(true); setItemError(null);
    try { await call(); return true; } catch (e) { setItemError({ jid, text: (e as Error).message }); return false; } finally { setBusy(false); void reload(); }
  };
  const act = (j: UpNextJob, k: number) => (what: 'up' | 'down' | 'pause' | 'resume' | 'retry' | 'delete') => void run(j.id, () => {
    switch (what) {
      case 'up': return jobMove(session.id, j.id, k - 1);
      case 'down': return jobMove(session.id, j.id, k + 1);
      case 'pause': return jobPause(session.id, j.id, true);
      case 'resume': return jobPause(session.id, j.id, false);
      case 'retry': return jobRetry(session.id, j.id);
      case 'delete': return jobDelete(session.id, j.id);
    }
  });

  return (
    <div className={s.root} data-testid="up-next">
      <div className={s.top}>
        {list === null && (data?.reason === 'other-box' || boxLabel) ? (
          <MessageBar intent="info" layout="multiline" data-testid="up-next-other-box"><MessageBarBody>{`Up next isn't available for sessions on ${boxLabel ?? 'other boxes'} yet. Send jobs in the Conversation window instead.`}</MessageBarBody></MessageBar>
        ) : list === null ? (
          <MessageBar intent="info" layout="multiline" data-testid="up-next-unavailable"><MessageBarBody>Up next works in sessions CodeWorks started. This one was started outside CodeWorks: use Home › Bring into CodeWorks to line up jobs for it here.</MessageBarBody></MessageBar>
        ) : null}
        <div className={s.addRow}>
          <Textarea value={text} onChange={(_, d) => setText(d.value)} aria-label="The job" placeholder="Line up a job for Claude… (Enter adds · Shift+Enter new line)"
            resize="vertical" disabled={!list} textarea={{ style: { minHeight: 60 } }} onKeyDown={onEnter(() => void add())} />
          <Button appearance="primary" icon={<Add16Regular />} disabled={!list || busy || !text.trim()} onClick={() => void add()}>Add</Button>
        </div>
        {list && <WaitPicker value={pick} onChange={(p) => { setPick(p); setAddError(''); }} reset={reset} now={now} none={none} />}
        {addError && <Text size={200} className={s.error} data-testid="up-next-error">{addError}</Text>}
        <Text size={200} className={s.muted}>Jobs go one at a time through the normal Send once the session is free: its turn has ended, no question is on screen, nothing was typed there for a minute, and its checklist is all ticked.</Text>
      </div>
      <div className={s.list}>
        {list === undefined && (error ? <Text className={s.error}>{error}</Text> : <Spinner size="tiny" label="Loading the list…" />)}
        {list && error && <Text size={200} className={s.muted}>{`Couldn't refresh the list: ${error}`}</Text>}
        {list && toGo.length > 0 && <Text size={200} weight="semibold" data-testid="up-next-hold">{hold ?? 'Ready: the next job goes within a few seconds.'}</Text>}
        {list && list.length === 0 && <Text className={s.muted}>No jobs lined up.</Text>}
        {toGo.map((j, k) => (
          <JobItem key={j.id} job={j} place={k + 1} last={k === toGo.length - 1} now={now} busy={busy} reset={reset} none={none}
            error={itemError?.jid === j.id ? itemError.text : undefined} onAct={act(j, k)}
            onSave={(t, w) => run(j.id, () => jobEdit(session.id, j.id, t, w))} />
        ))}
        {sent.length > 0 && (
          <Button appearance="subtle" className={s.toggle} aria-expanded={showSent} icon={showSent ? <ChevronDown16Regular /> : <ChevronRight16Regular />}
            onClick={() => setShowSent((x) => !x)}>{`${showSent ? 'Hide' : 'Show'} sent (${sent.length})`}</Button>
        )}
        {showSent && sent.map((j) => (
          <div key={j.id} className={s.card} data-testid="up-next-sent" data-jid={j.id}>
            <div className={s.head}>
              <Text className={s.jid}>{j.id}</Text>
              <Badge appearance="tint" color="success">{`Sent ${fmtTime(j.sentAt ?? 0, now)}`}</Badge>
              <span style={{ marginLeft: 'auto', display: 'flex', gap: 6 }}>
                <CopyButton text={j.text} title="Copy the job" />
                <Button size="small" appearance="subtle" icon={<Delete16Regular />} disabled={busy} onClick={() => void run(j.id, () => jobDelete(session.id, j.id))} aria-label="Delete" title="Take it off the list" />
              </span>
            </div>
            <Text block className={s.text}>{j.text}</Text>
            {itemError?.jid === j.id && <Text size={200} className={s.error}>{itemError.text}</Text>}
          </div>
        ))}
        {slotProject && <Slot name="upnext.section" props={{ session, project: slotProject }} />}
      </div>
    </div>
  );
}
