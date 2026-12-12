import { useEffect, useId, useState } from 'react';
import { Button, MessageBar, MessageBarBody, Text, makeStyles, tokens } from '@fluentui/react-components';
import { ChevronDown16Regular, ChevronRight16Regular } from '@fluentui/react-icons';
import type { SlotProps } from '../types';
import { NOT_ENOUGH, barShare, countCell, testsCell, timeCell, trendText, weekLabel } from './text';
import type { CountedItem, CountRow, Measure, TestsRow, TimeRow, Trend, WorkHealthReport } from './types';
import { useWorkHealth } from './useWorkHealth';

/**
 * The Work health section of the To-do & plan window: week by week, how long turns take, how long the owner waits, whether
 * tests passed when a turn ended, and signs of rework. Trends and counts only: one neutral colour, no good or bad, no totals across
 * projects, no scores. A week with too little data says "not enough data" with how many items there were. Each reading says what it
 * counted, and a week's items can be listed so the owner can disagree.
 */

const useStyles = makeStyles({
  root: { marginTop: '14px', paddingTop: '10px', borderTop: `1px solid ${tokens.colorNeutralStroke2}`, display: 'grid', gap: '8px' },
  toggle: {
    display: 'flex', alignItems: 'center', gap: '6px', width: '100%', boxSizing: 'border-box', padding: '2px 0', margin: 0, border: 'none', background: 'transparent',
    color: 'inherit', fontFamily: 'inherit', textAlign: 'left', cursor: 'pointer', ':focus-visible': { outline: `2px solid ${tokens.colorStrokeFocus2}`, outlineOffset: '2px' },
  },
  block: { display: 'grid', gap: '3px', minWidth: 0 },
  muted: { color: tokens.colorNeutralForeground3, overflowWrap: 'anywhere' },
  row: { display: 'grid', gridTemplateColumns: '3.6em minmax(0, 1fr)', gap: '4px 8px', alignItems: 'center', fontSize: tokens.fontSizeBase200, minWidth: 0 },
  rowBtn: {
    display: 'grid', gridTemplateColumns: '3.6em minmax(0, 1fr)', gap: '4px 8px', alignItems: 'center', width: '100%', boxSizing: 'border-box', padding: '1px 0', margin: 0,
    border: 'none', background: 'transparent', color: 'inherit', font: 'inherit', fontSize: tokens.fontSizeBase200, textAlign: 'left', cursor: 'pointer',
    ':hover': { background: tokens.colorSubtleBackgroundHover }, ':focus-visible': { outline: `2px solid ${tokens.colorStrokeFocus2}`, outlineOffset: '-2px' },
  },
  barWrap: { display: 'grid', gap: '1px', minWidth: 0 },
  bar: { height: '6px', borderRadius: '3px', background: tokens.colorNeutralForeground3 },
  items: { margin: '2px 0 4px 3.6em', padding: '4px 8px', display: 'grid', gap: '2px', fontSize: tokens.fontSizeBase200, background: tokens.colorNeutralBackground2, borderRadius: '4px', maxHeight: '180px', overflowY: 'auto' },
});

type RowOf<R> = { week: string; cell: string; value: number | null; n: number; row: R };

function Block({ title, definition, trend, rows, max, measure, onItems, listed }: {
  title: string; definition: string; trend?: string; rows: Array<{ week: string; cell: string; value: number | null; n: number }>; max: number; measure: Measure;
  onItems: (m: Measure, week: string) => void; listed: { measure: Measure; week: string; items: CountedItem[] | 'loading' | string; total?: number } | null;
}) {
  const s = useStyles();
  const shown = rows.filter((r) => r.cell);
  return (
    <div className={s.block} role="group" aria-label={title}>
      <Text weight="semibold" size={200}>{title}</Text>
      <Text size={100} className={s.muted}>{definition}</Text>
      {trend && <Text size={200}>{trend}</Text>}
      {shown.length === 0 && <Text size={200} className={s.muted}>Nothing yet in the weeks shown.</Text>}
      {shown.map((r) => (
        <div key={r.week}>
          <button type="button" className={s.rowBtn} aria-label={`${title}, week of ${weekLabel(r.week)}: ${r.cell}. Show what was counted.`} onClick={() => onItems(measure, r.week)}>
            <span>{weekLabel(r.week)}</span>
            <span className={s.barWrap}>
              <span>{r.cell}</span>
              <span className={s.bar} style={{ width: `${Math.round(barShare(r.value, max) * 100)}%`, opacity: r.cell.startsWith(NOT_ENOUGH) ? 0.25 : 1 }} aria-hidden="true" />
            </span>
          </button>
          {listed && listed.measure === measure && listed.week === r.week && (
            <div className={s.items} role="list" aria-label={`What was counted, week of ${weekLabel(r.week)}`}>
              {listed.items === 'loading' ? <Text size={200}>Loading...</Text>
                : typeof listed.items === 'string' ? <Text size={200}>{listed.items}</Text>
                : listed.items.length ? <>
                  {(listed.total ?? 0) > listed.items.length && <Text size={200} className={s.muted}>Showing the newest {listed.items.length} of {listed.total}; older ones are left out.</Text>}
                  {listed.items.map((i) => <Text key={`${i.at}${i.text}`} size={200} role="listitem">{i.text}</Text>)}
                </> : <Text size={200}>Nothing was counted.</Text>}
            </div>
          )}
        </div>
      ))}
    </div>
  );
}

const timeRows = (rows: TimeRow[]): Array<RowOf<TimeRow>> => rows.map((row) => ({ week: row.week, cell: timeCell(row), value: row.median, n: row.n, row }));
const testRows = (rows: TestsRow[]): Array<RowOf<TestsRow>> => rows.map((row) => ({ week: row.week, cell: testsCell(row), value: row.share, n: row.withTests, row }));
const countRows = (rows: CountRow[] | null): Array<RowOf<CountRow>> => (rows ?? []).map((row) => ({ week: row.week, cell: countCell(row), value: row.n, n: row.n, row }));

export function WorkHealthBody({ report, onItems, listed }: { report: WorkHealthReport; onItems: (m: Measure, w: string) => void; listed: { measure: Measure; week: string; items: CountedItem[] | 'loading' | string; total?: number } | null }) {
  const s = useStyles();
  const d = report.definitions;
  const maxTime = (rows: TimeRow[]) => Math.max(0, ...rows.map((r) => r.high ?? r.median ?? 0));
  const common = { onItems, listed };
  const reworkMax = (rows: CountRow[] | null) => Math.max(1, ...(rows ?? []).map((r) => r.n));
  return (
    <div style={{ display: 'grid', gap: 12 }}>
      <Block title="Time to done" definition={d.timeToDone} trend={trendText(report.timeToDone.trend, 'time', report.minTrendWeeks)} rows={timeRows(report.timeToDone.rows)} max={maxTime(report.timeToDone.rows)} measure="done" {...common} />
      <Block title="Time waiting on you" definition={d.waiting} trend={trendText(report.waiting.trend, 'time', report.minTrendWeeks)} rows={timeRows(report.waiting.rows)} max={maxTime(report.waiting.rows)} measure="wait" {...common} />
      <Block title="Tests passing at done" definition={d.tests} trend={trendText(report.tests.trend, 'share', report.minTrendWeeks)} rows={testRows(report.tests.rows)} max={1} measure="tests" {...common} />
      <div className={s.block} role="group" aria-label="Rework">
        <Text weight="semibold" size={200}>Rework</Text>
        <Text size={100} className={s.muted}>Three readings, shown apart and never added up. Each can be wrong: open a week to see what it counted.</Text>
      </div>
      <Block title="Files put back from a restore point" definition={d.restores} rows={countRows(report.rework.restores)} max={reworkMax(report.rework.restores)} measure="restores" {...common} />
      <Block title={'Prompts starting "Not yet:"'} definition={d.notYet} rows={countRows(report.rework.notYet)} max={reworkMax(report.rework.notYet)} measure="not-yet" {...common} />
      {report.rework.reverts
        ? <Block title="Reverts in git" definition={d.reverts} rows={countRows(report.rework.reverts)} max={reworkMax(report.rework.reverts)} measure="reverts" {...common} />
        : <Text size={200} className={s.muted}>Reverts and files edited again are not shown: this project's git history could not be read.</Text>}
      {report.rework.reedits && <Block title="Files changed again within a day" definition={d.reedits} rows={countRows(report.rework.reedits)} max={reworkMax(report.rework.reedits)} measure="reedits" {...common} />}
      {report.notes.map((n) => <Text key={n} size={100} className={s.muted}>{n}</Text>)}
    </div>
  );
}

export function WorkHealth({ session }: SlotProps['todo.section']) {
  const s = useStyles();
  const [open, setOpen] = useState(false);
  const bodyId = useId();
  const { report, error, items } = useWorkHealth(session.id, open);
  const [listed, setListed] = useState<{ measure: Measure; week: string; items: CountedItem[] | 'loading' | string; total?: number } | null>(null);
  // A list opened for another session is not this one's.
  useEffect(() => { setListed(null); }, [session.id]);
  const showItems = (measure: Measure, week: string) => {
    if (listed && listed.measure === measure && listed.week === week) { setListed(null); return; }
    setListed({ measure, week, items: 'loading' });
    items(measure, week).then((r) => setListed((l) => (l && l.measure === measure && l.week === week ? { measure, week, items: r.items, total: r.total } : l)))
      .catch((e: unknown) => setListed((l) => (l && l.measure === measure && l.week === week ? { measure, week, items: e instanceof Error ? e.message : String(e) } : l)));
  };
  return (
    <div className={s.root} data-testid="work-health">
      <button type="button" className={s.toggle} aria-expanded={open} aria-controls={bodyId} onClick={() => setOpen(!open)}>
        {open ? <ChevronDown16Regular /> : <ChevronRight16Regular />}
        <Text weight="semibold">Work health</Text>
        <Text size={200} className={s.muted}>trends by week, never targets or scores</Text>
      </button>
      {open && (
        <div id={bodyId}>
          {error && <MessageBar intent="warning"><MessageBarBody>{error}{report ? ' The figures below are from the last time it was read.' : ''}</MessageBarBody></MessageBar>}
          {!report && !error && <Text size={200}>Loading...</Text>}
          {report && <WorkHealthBody report={report} onItems={showItems} listed={listed} />}
        </div>
      )}
      {open && report && <Button size="small" appearance="subtle" onClick={() => setListed(null)} disabled={!listed}>Close the list</Button>}
    </div>
  );
}

export type { Trend };
