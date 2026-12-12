import { useEffect, useRef, useState, type KeyboardEvent } from 'react';
import { Badge, Button, MessageBar, MessageBarBody, Spinner, Text, Textarea, makeStyles, tokens } from '@fluentui/react-components';
import { Checkmark16Regular, ChevronDown16Regular, ChevronRight16Regular, Edit16Regular, Search16Regular, Send16Filled } from '@fluentui/react-icons';
import type { SessionView } from '../../lib/types';
import { CopyButton, RichText } from '../views';
import {
  askAccept, askAdd, askDeeper, askResubmit, fmtTime, sortForWindow, splitAnswers, statusLine, useAskClaude, useMarkSeen,
  type AskClaudeQuestion, type AskClaudeStatus,
} from './askClaude';
import { useBoxLabel } from './BoxTag';

/**
 * The Ask AI window: the owner's own list of questions for this session's Claude.
 * CodeWorks hands each question to Claude after its next step (even mid-task), reminds it until it is answered, and
 * keeps a turn from ending while one is open; Claude answers it at once or has a background helper dig. The answer
 * shows under its question with Accepted, Dig deeper and Edit & resubmit; earlier answers stay folded under it.
 */

const STATUS: Record<AskClaudeStatus, { label: string; color: 'warning' | 'brand' | 'success' | 'informative'; border: string }> = {
  open: { label: 'Open', color: 'warning', border: '#d97706' },
  helper: { label: 'Being looked into by a helper', color: 'brand', border: '#4f46e5' },
  answered: { label: 'Answered', color: 'success', border: '#16a34a' },
  accepted: { label: 'Accepted', color: 'informative', border: tokens.colorNeutralStroke1 },
};

/**
 * "Hasn't checked in" waits this long after the first reply that said so: a session that just started (or CodeWorks
 * just restarted) has its first check-in up to 15 s away, and that is no reason to worry the owner.
 */
const OFFLINE_AFTER = 15_000;

const useStyles = makeStyles({
  root: { display: 'grid', gridTemplateRows: 'auto minmax(0, 1fr)', height: '100%', minHeight: 0 },
  top: { display: 'grid', gap: '6px', padding: '10px 12px', borderBottom: `1px solid ${tokens.colorNeutralStroke2}`, background: tokens.colorNeutralBackground2 },
  askRow: { display: 'grid', gridTemplateColumns: 'minmax(0, 1fr) auto', gap: '8px', alignItems: 'end' },
  list: { overflowY: 'auto', padding: '10px 12px', display: 'flex', flexDirection: 'column', gap: '10px', minHeight: 0, '& > *': { flexShrink: 0 } },
  card: { display: 'grid', gap: '8px', padding: '10px 12px', borderRadius: '8px', border: `1px solid ${tokens.colorNeutralStroke2}`, background: tokens.colorNeutralBackground1, minWidth: 0 },
  head: { display: 'flex', gap: '8px', alignItems: 'center', flexWrap: 'wrap' },
  qid: { fontFamily: tokens.fontFamilyMonospace },
  text: { whiteSpace: 'pre-wrap', wordBreak: 'break-word', lineHeight: 1.5 },
  line: { display: 'flex', gap: '6px', alignItems: 'center' },
  answer: { display: 'grid', gap: '4px', padding: '8px 10px', borderRadius: '6px', background: tokens.colorNeutralBackground3, minWidth: 0 },
  foot: { display: 'flex', gap: '8px', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap' },
  actions: { display: 'flex', gap: '8px', alignItems: 'center', flexWrap: 'wrap' },
  earlier: { display: 'grid', gap: '4px', padding: '8px 10px', borderRadius: '6px', border: `1px dashed ${tokens.colorNeutralStroke2}`, minWidth: 0 },
  toggle: { justifySelf: 'start', alignSelf: 'flex-start' },
  muted: { color: tokens.colorNeutralForeground3 },
  error: { color: tokens.colorPaletteRedForeground1 },
});

/** Enter does it, Shift+Enter makes a new line (and nothing fires while an input method is composing). */
const onEnter = (go: () => void) => (e: KeyboardEvent<HTMLTextAreaElement>) => {
  if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); go(); }
};

function QuestionItem({ q, now, busy, error, onAccept, onDeeper, onResubmit }: {
  q: AskClaudeQuestion; now: number; busy: boolean; error?: string;
  onAccept(): void; onDeeper(): void; onResubmit(text: string): Promise<boolean>;
}) {
  const s = useStyles();
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState('');
  const [showEarlier, setShowEarlier] = useState(false);
  // Acted on in another window (Accepted, Dig deeper): the rewording closes with the buttons it replaced.
  useEffect(() => { if (q.status !== 'answered') setEditing(false); }, [q.status]);
  const { current, earlier } = splitAnswers(q);
  const line = statusLine(q, now);
  const st = STATUS[q.status] ?? STATUS.open;
  const reworded = draft.trim() && draft.trim() !== q.text.trim();
  const resubmit = async () => { if (reworded && !busy && (await onResubmit(draft.trim()))) setEditing(false); };
  return (
    <div className={s.card} style={{ borderLeft: `4px solid ${st.border}` }} data-testid="ask-claude-question" data-qid={q.id} data-status={q.status}>
      <div className={s.head}>
        <Text weight="semibold" className={s.qid}>{q.id}</Text>
        <Badge appearance="tint" color={st.color}>{st.label}</Badge>
        <Text size={200} className={s.muted} style={{ marginLeft: 'auto' }} data-testid="ask-claude-asked" title={new Date(q.askedAt).toLocaleString()}>{`Asked ${fmtTime(q.askedAt, now)}`}</Text>
      </div>
      <Text block className={s.text}>{q.text}</Text>
      {line && (
        <div className={s.line} data-testid="ask-claude-state">
          {q.status === 'helper' && <Spinner size="extra-tiny" />}
          <Text size={200} className={s.muted}>{line}</Text>
        </div>
      )}
      {current && (
        <div className={s.answer}>
          <div data-testid="ask-claude-answer"><RichText text={current.text} /></div>
          <div className={s.foot}>
            <Text size={200} className={s.muted} data-testid="ask-claude-answered-at">{`Answered ${fmtTime(current.at, now)}${current.helper ? ' · found by a helper' : ''}`}</Text>
            <CopyButton text={current.text} title="Copy the answer" />
          </div>
        </div>
      )}
      {q.status === 'accepted' && <Text size={200} className={s.muted} data-testid="ask-claude-accepted-at">{`Accepted ${fmtTime(q.acceptedAt ?? current?.at ?? q.askedAt, now)}`}</Text>}
      {q.status === 'answered' && (editing ? (
        <div style={{ display: 'grid', gap: 6 }}>
          <Textarea value={draft} onChange={(_, d) => setDraft(d.value)} aria-label="Reworded question" resize="vertical" autoFocus textarea={{ style: { minHeight: 56 } }}
            onKeyDown={(e) => { if (e.key === 'Escape') { e.preventDefault(); setEditing(false); } else onEnter(() => void resubmit())(e); }} />
          <div className={s.actions}>
            <Button appearance="primary" icon={<Send16Filled />} disabled={busy || !reworded} onClick={() => void resubmit()}
              title={reworded ? 'Claude answers the new wording; this answer moves under Earlier answers' : 'Change the wording first'}>Resubmit</Button>
            <Button onClick={() => setEditing(false)}>Cancel</Button>
            <Text size={200} className={s.muted}>Enter resubmits · Shift+Enter new line · Esc cancels</Text>
          </div>
        </div>
      ) : (
        <div className={s.actions}>
          <Button appearance="primary" icon={<Checkmark16Regular />} disabled={busy} onClick={onAccept} title="I accept the answer: the question closes">Accepted</Button>
          <Button icon={<Search16Regular />} disabled={busy} onClick={onDeeper} title="It didn't explain enough: Claude gives a fuller explanation">Dig deeper</Button>
          <Button icon={<Edit16Regular />} disabled={busy} onClick={() => { setDraft(q.text); setEditing(true); }} title="Claude didn't get what you meant: reword the question and it is answered again">Edit & resubmit</Button>
        </div>
      ))}
      {error && <Text size={200} className={s.error}>{error}</Text>}
      {earlier.length > 0 && (
        <>
          <Button size="small" appearance="transparent" className={s.toggle} aria-expanded={showEarlier} icon={showEarlier ? <ChevronDown16Regular /> : <ChevronRight16Regular />}
            onClick={() => setShowEarlier((x) => !x)}>{`Earlier answers (${earlier.length})`}</Button>
          {showEarlier && earlier.map((a, k) => (
            <div key={k} className={s.earlier} data-testid="ask-claude-earlier">
              <Text size={200} weight="semibold">{`Answer ${k + 1} · ${fmtTime(a.at, now)}${a.helper ? ' · found by a helper' : ''}`}</Text>
              {a.question.trim() !== q.text.trim() && <Text size={200} className={s.muted}>{`To your earlier wording: "${a.question}"`}</Text>}
              <RichText text={a.text} />
            </div>
          ))}
        </>
      )}
    </div>
  );
}

export default function AskClaudeView({ session }: { session: SessionView }) {
  const s = useStyles();
  const { data, error, reload } = useAskClaude(session.id);
  const boxLabel = useBoxLabel(session.host);
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [askError, setAskError] = useState('');
  const [itemError, setItemError] = useState<{ qid: string; text: string } | null>(null);
  const [showAccepted, setShowAccepted] = useState(false);
  const list = data ? (Array.isArray(data.list) ? data.list : null) : undefined; // undefined: still loading
  // The answers shown here count as seen: Home's Needs you stops listing them (it never accepts them).
  const rootRef = useRef<HTMLDivElement>(null);
  useMarkSeen(session.id, list, rootRef);
  const running = !!session.tmux && session.status !== 'done' && session.status !== 'failed';
  // Since when the server has said the bridge isn't checking in (see OFFLINE_AFTER).
  const [quietSince, setQuietSince] = useState<number | null>(null);
  useEffect(() => { setQuietSince((cur) => (list && running && data?.connected === false ? cur ?? Date.now() : null)); }, [data, running]);
  const now = Date.now();
  const offline = quietSince !== null && now - quietSince >= OFFLINE_AFTER;

  const add = async () => {
    const t = text.trim();
    if (!t || busy || list === null) return;
    setBusy(true); setAskError('');
    try { await askAdd(session.id, t); setText(''); } catch (e) { setAskError((e as Error).message); } finally { setBusy(false); void reload(); }
  };
  const run = async (q: AskClaudeQuestion, call: () => Promise<unknown>): Promise<boolean> => {
    setBusy(true); setItemError(null);
    try { await call(); return true; } catch (e) { setItemError({ qid: q.id, text: (e as Error).message }); return false; } finally { setBusy(false); void reload(); }
  };
  const item = (q: AskClaudeQuestion) => (
    <QuestionItem key={q.id} q={q} now={now} busy={busy} error={itemError?.qid === q.id ? itemError.text : undefined}
      onAccept={() => void run(q, () => askAccept(session.id, q.id))}
      onDeeper={() => void run(q, () => askDeeper(session.id, q.id))}
      onResubmit={(t) => run(q, () => askResubmit(session.id, q.id, t))} />
  );
  const { active, accepted } = sortForWindow(list ?? []);

  return (
    <div ref={rootRef} className={s.root} data-testid="ask-claude">
      <div className={s.top}>
        {list === null && (data?.reason === 'other-box' || boxLabel) ? (
          // Claude on a box has no way to reach CodeWorks (every box is one-way), so it can't be handed questions yet.
          <MessageBar intent="info" layout="multiline" data-testid="ask-claude-other-box"><MessageBarBody>{`Ask AI isn't available for sessions on ${boxLabel ?? 'other boxes'} yet: nothing on a box can reach CodeWorks, so Claude there can't be handed your questions. Ask in the Conversation window instead.`}</MessageBarBody></MessageBar>
        ) : list === null ? (
          <MessageBar intent="info" layout="multiline" data-testid="ask-claude-unavailable"><MessageBarBody>Ask AI works in sessions CodeWorks started. This one was started outside CodeWorks: use Home › Bring into CodeWorks to ask it questions here.</MessageBarBody></MessageBar>
        ) : !running ? (
          <MessageBar intent="info" layout="multiline" data-testid="ask-claude-stopped"><MessageBarBody>This session isn't running. Questions wait here and go to Claude when it runs again.</MessageBarBody></MessageBar>
        ) : offline && (
          <MessageBar intent="warning" layout="multiline" data-testid="ask-claude-offline"><MessageBarBody>Claude hasn't checked in with CodeWorks in the last minute, so new questions may wait until it does.</MessageBarBody></MessageBar>
        )}
        <div className={s.askRow}>
          <Textarea value={text} onChange={(_, d) => setText(d.value)} aria-label="Your question" placeholder="Ask Claude a question… (Enter asks · Shift+Enter new line)"
            resize="vertical" disabled={list === null} textarea={{ style: { minHeight: 60 } }} onKeyDown={onEnter(() => void add())} />
          <Button appearance="primary" icon={<Send16Filled />} disabled={list === null || busy || !text.trim()} onClick={() => void add()}>Ask</Button>
        </div>
        {askError && <Text size={200} className={s.error} data-testid="ask-claude-error">{askError}</Text>}
        <Text size={200} className={s.muted}>Questions only: Claude answers between its steps, even mid-task, and won't finish a turn with one open. For a job, use the Conversation window.</Text>
      </div>
      <div className={s.list}>
        {list === undefined && (error ? <Text className={s.error}>{error}</Text> : <Spinner size="tiny" label="Loading your questions…" />)}
        {list && error && <Text size={200} className={s.muted}>{`Couldn't refresh the list: ${error}`}</Text>}
        {list && list.length === 0 && <Text className={s.muted}>No questions yet.</Text>}
        {active.map(item)}
        {accepted.length > 0 && (
          <Button appearance="subtle" className={s.toggle} aria-expanded={showAccepted} icon={showAccepted ? <ChevronDown16Regular /> : <ChevronRight16Regular />}
            onClick={() => setShowAccepted((x) => !x)}>{`${showAccepted ? 'Hide' : 'Show'} accepted (${accepted.length})`}</Button>
        )}
        {showAccepted && accepted.map(item)}
      </div>
    </div>
  );
}
