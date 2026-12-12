import { useEffect, useState } from 'react';
import { Button, Text, makeStyles, tokens } from '@fluentui/react-components';
import { History20Regular } from '@fluentui/react-icons';
import type { SessionView } from '../../lib/types';
import { fmtTime } from './askClaude';
import { stateText, useClock } from './statusLine';
import { awayText, countsOf, errorText, gotIt, helperText, isEmpty, laterText, useCard, useCatchUp } from './catchUp';

/**
 * The catch-up card at the top of a session's Conversation window (parts/catchUp.ts): what CodeWorks saw the session do
 * while the owner was away, and what it is doing now. Got it folds it away (in every CodeWorks window of this browser).
 */

const useStyles = makeStyles({
  card: {
    margin: '10px 14px 0', padding: '10px 12px', borderRadius: '8px', display: 'grid', gap: '6px', flexShrink: 0,
    background: tokens.colorNeutralBackground1, border: `1px solid ${tokens.colorNeutralStroke2}`, borderLeft: '5px solid #2563eb',
    boxShadow: tokens.shadow4, maxHeight: 'calc(38dvh / var(--cw-scale, 1))', overflowY: 'auto',
  },
  head: { display: 'flex', alignItems: 'center', gap: '8px' },
  icon: { color: '#2563eb', flexShrink: 0 },
  title: { flex: 1, minWidth: 0 },
  part: { display: 'grid', gap: '2px' },
  list: { margin: 0, paddingLeft: '20px', display: 'grid', gap: '1px' },
  muted: { color: tokens.colorNeutralForeground3 },
  bad: { color: tokens.colorPaletteRedForeground1 },
  good: { color: tokens.colorPaletteGreenForeground1 },
  mono: { fontFamily: tokens.fontFamilyMonospace, fontSize: '0.92em' },
  link: { padding: '0 4px', minWidth: 0, height: 'auto' },
});

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

export default function CatchUpCard({ session }: { session: SessionView }) {
  const s = useStyles();
  const card = useCard(session.id);
  const { data, error } = useCatchUp(session.id, card);
  const [names, setNames] = useState(false);
  const now = useClock();
  const empty = !!data && isEmpty(countsOf(data));
  // Nothing happened while he was away: there is nothing to catch up on, so the card goes by itself.
  useEffect(() => { if (card && empty) gotIt(session.id); }, [card, empty, session.id]);
  if (!card || (!data && !error) || empty) return null;
  const done = (
    <Button size="small" appearance="primary" data-testid="catchup-got-it" title="Fold this card away (it doesn't change anything in the session)" onClick={() => gotIt(session.id)}>Got it</Button>
  );
  if (!data) {
    return (
      <div className={s.card} data-testid="catchup-card">
        <div className={s.head}><History20Regular className={s.icon} /><Text className={s.title} data-testid="catchup-error">Couldn't get what happened while you were away: {error}</Text>{done}</div>
      </div>
    );
  }
  const t = (ms: number) => fmtTime(ms, now);
  return (
    <section className={s.card} data-testid="catchup-card" aria-label="What happened while you were away">
      <div className={s.head}>
        <History20Regular className={s.icon} />
        <Text weight="semibold" className={s.title} data-testid="catchup-title">{awayText(card.from, card.back, now)}</Text>
        {done}
      </div>
      {data.steps.length > 0 && (
        <div className={s.part} data-testid="catchup-steps">
          <Text weight="semibold">{plural(data.steps.length, 'step')} ticked</Text>
          <ul className={s.list}>{data.steps.map((x) => <li key={x.n}><Text>Step {x.n}: {x.text} <span className={s.muted}>· {t(x.at)}</span></Text></li>)}</ul>
        </div>
      )}
      {data.fileCount > 0 && (
        <div className={s.part} data-testid="catchup-files">
          <Text><Text weight="semibold">{plural(data.fileCount, 'file')} changed</Text>
            <Button size="small" appearance="transparent" className={s.link} data-testid="catchup-files-toggle" aria-expanded={names} onClick={() => setNames((v) => !v)}>{names ? 'Hide names' : 'Show names'}</Button>
          </Text>
          {names && (
            <ul className={s.list} data-testid="catchup-file-names">
              {data.files.map((f) => <li key={f.path}><Text className={s.mono}>{f.path}</Text> <Text className={s.muted}>· {f.edits > 1 ? `${f.edits} edits, last ${t(f.at)}` : t(f.at)}</Text></li>)}
              {data.fileCount > data.files.length && <li><Text className={s.muted}>and {data.fileCount - data.files.length} more</Text></li>}
            </ul>
          )}
        </div>
      )}
      {data.commits.length > 0 && (
        <div className={s.part} data-testid="catchup-commits">
          <Text weight="semibold">{plural(data.commits.length, 'commit')}</Text>
          <ul className={s.list}>{data.commits.map((c) => <li key={c.hash}><Text><span className={s.mono}>{c.hash.slice(0, 7)}</span> {c.message} <span className={s.muted}>({c.branch}) · {t(c.at)}</span></Text></li>)}</ul>
        </div>
      )}
      {data.helpers.length > 0 && (
        <div className={s.part} data-testid="catchup-helpers">
          <Text weight="semibold">{plural(data.helpers.length, 'helper')} ran</Text>
          <ul className={s.list}>{data.helpers.map((h, i) => <li key={i}><Text>{helperText(h, now)}</Text></li>)}</ul>
        </div>
      )}
      {data.answers.length > 0 && (
        <div className={s.part} data-testid="catchup-answers">
          <Text weight="semibold">{plural(data.answers.length, 'Ask AI answer')} <Text className={s.muted}>(read them in the Ask AI window)</Text></Text>
          <ul className={s.list}>{data.answers.map((a, i) => <li key={i}><Text>{a.id}: {a.question} <span className={s.muted}>· {t(a.at)}</span></Text></li>)}</ul>
        </div>
      )}
      {data.errors.length > 0 && (
        <div className={s.part} data-testid="catchup-errors">
          <Text weight="semibold">{plural(data.errors.reduce((n, e) => n + e.count, 0), 'error')}</Text>
          <ul className={s.list}>{data.errors.map((e, i) => (
            <li key={i}><Text className={e.passedLater ? undefined : s.bad}>{errorText(e, now)}</Text>{laterText(e) && <Text className={e.passedLater ? s.good : s.muted}> · {laterText(e)}</Text>}</li>
          ))}</ul>
        </div>
      )}
      <Text data-testid="catchup-now"><Text weight="semibold">Now:</Text> {stateText(session, now)}</Text>
    </section>
  );
}
