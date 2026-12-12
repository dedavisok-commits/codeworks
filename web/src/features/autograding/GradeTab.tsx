import { useState } from 'react';
import { Badge, Button, Checkbox, Input, MessageBar, MessageBarBody, Text, makeStyles, tokens } from '@fluentui/react-components';
import { api } from '../../lib/api';
import type { SlotProps } from '../types';
import { RUN_WORD, TEST_WORD, dayOf, scoreLine, type CopyCheck, type FileText, type GradeRun } from './grade';
import { useGrade } from './useGrade';

/**
 * The Plan window's Grade tab: the teacher's tests (grading.json) as they will run, the person's approval, Run now, the last
 * few runs with a score and feedback, the timer, the name for the scores file and the file itself. Every result says it is "as run on
 * your server": a practice score, not a grade. Only tests approved here ever run.
 */
const useStyles = makeStyles({
  root: { display: 'grid', gap: '12px', alignContent: 'start', padding: '10px 12px', overflowY: 'auto', height: '100%', boxSizing: 'border-box', minHeight: 0 },
  row: { display: 'flex', gap: '6px', flexWrap: 'wrap', alignItems: 'center' },
  box: { display: 'grid', gap: '4px', padding: '8px 10px', borderRadius: '6px', border: `1px solid ${tokens.colorNeutralStroke2}`, background: tokens.colorNeutralBackground2 },
  cmd: { fontFamily: tokens.fontFamilyMonospace, overflowWrap: 'anywhere' },
  pre: { margin: '4px 0 0', padding: '6px 8px', maxHeight: '200px', overflow: 'auto', whiteSpace: 'pre-wrap', overflowWrap: 'anywhere', fontFamily: tokens.fontFamilyMonospace, fontSize: tokens.fontSizeBase100, background: tokens.colorNeutralBackground3, borderRadius: '4px' },
  muted: { color: tokens.colorNeutralForeground3 },
});

const runColor = (r: GradeRun) => (r.state === 'running' ? 'informative' : r.state === 'incomplete' ? 'warning' : r.score === r.outOf ? 'success' : 'danger');

function RunView({ r, first }: { r: GradeRun; first: boolean }) {
  const s = useStyles();
  const [open, setOpen] = useState(first);
  return (
    <div className={s.box} data-testid="grade-run">
      <div className={s.row}>
        <Badge color={runColor(r)} appearance="filled">{RUN_WORD[r.state]}</Badge>
        <Text weight="semibold">{scoreLine(r)}</Text>
        <Text size={200} className={s.muted}>{dayOf(r.at)}{r.source === 'timer' ? ', run by the timer' : ''}{r.commit ? `, commit ${r.commit.slice(0, 8)}` : ''}</Text>
        <Button size="small" appearance="subtle" aria-expanded={open} onClick={() => setOpen(!open)}>{open ? 'Hide' : 'Show'} the tests</Button>
      </div>
      {r.dirty && <Text size={200}>Some changes were not saved in git when this ran, so the commit does not describe every file that was tested.</Text>}
      {open && (
        <>
          {r.warnings.map((w) => <Text key={w} size={200} className={s.muted}>{w}</Text>)}
          {r.tests.map((t) => (
            <div key={t.title}>
              <div className={s.row}>
                <Badge color={t.state === 'passed' ? 'success' : t.state === 'failed' ? 'danger' : 'warning'} appearance="tint">{TEST_WORD[t.state]}</Badge>
                <Text size={200} weight="semibold">{t.title}</Text>
                <Text size={200} className={s.muted}>{t.earned} of {t.points} points</Text>
              </div>
              {t.reason && <Text size={200}>{t.reason}</Text>}
              {t.detail && <pre className={s.pre} aria-label={`${t.title} output`}>{t.detail}</pre>}
            </div>
          ))}
        </>
      )}
    </div>
  );
}

export function GradeTab({ project }: SlotProps['plan.tab']) {
  const s = useStyles();
  const { status: g, error, busy, act, approve, changedWhileLooking, acknowledge } = useGrade(project);
  const [name, setName] = useState<string | null>(null);
  const [copy, setCopy] = useState<CopyCheck | null>(null);
  const [fileError, setFileError] = useState('');
  const [viewed, setViewed] = useState<FileText | null>(null);
  if (!g) return <div className={s.root}><Text>{error || 'Loading...'}</Text></div>;
  const running = !!g.running;
  const newest = g.runs[0];
  const download = async () => {
    setFileError('');
    try {
      const res = await api<Response>(`/api/autograding/csv?project=${encodeURIComponent(project)}`, { raw: true });
      const url = URL.createObjectURL(await res.blob());
      const a = document.createElement('a'); a.href = url; a.download = 'scores.csv'; a.click();
      setTimeout(() => URL.revokeObjectURL(url), 10_000);
    } catch (e) { setFileError(e instanceof Error ? e.message : String(e)); }
  };
  const view = async (path: string) => { try { setViewed(await api<FileText>(`/api/autograding/view?project=${encodeURIComponent(project)}&path=${encodeURIComponent(path)}`)); setFileError(''); } catch (e) { setFileError(e instanceof Error ? e.message : String(e)); } };
  const checkCopy = async () => { try { setCopy(await api<CopyCheck>(`/api/autograding/verify?project=${encodeURIComponent(project)}`)); } catch (e) { setFileError(e instanceof Error ? e.message : String(e)); } };
  return (
    <div className={s.root} data-testid="grade-tab">
      <div>
        <Text weight="semibold" size={400}>Grade</Text>
        <div><Text size={200}>{g.words}</Text></div>
        {g.assignment && <div><Text size={200} className={s.muted}>{g.assignment.title} ({g.assignment.course}){g.assignment.points !== null ? `, ${g.assignment.points} points on the assignment` : ''}</Text></div>}
      </div>
      {error && <MessageBar intent="error"><MessageBarBody>{error}</MessageBarBody></MessageBar>}
      {g.warnings.map((w) => <MessageBar key={w} intent="warning"><MessageBarBody>{w}</MessageBarBody></MessageBar>)}

      <div className={s.box} role="group" aria-label="The tests in grading.json">
        {/* The list is grading.json as it is now; after an edit the approved copy (which is what runs) is a different set. */}
        <Text weight="semibold">{!g.approved ? 'The tests in grading.json' : g.differs ? 'The tests in grading.json now (not approved)' : 'The tests you approved'}</Text>
        {g.approved && g.differs && <Text size={200}>The approved copy runs: {g.approved.tests} test{g.approved.tests === 1 ? '' : 's'}, {g.approved.outOf} points in all.</Text>}
        {!g.file.exists && <Text size={200}>{g.file.problem}</Text>}
        {g.file.exists && g.file.problem && <MessageBar intent="error"><MessageBarBody>{g.file.problem}</MessageBarBody></MessageBar>}
        {g.file.tests.map((t) => (
          <div key={t.title} data-testid="grade-test">
            <Text size={200}><b>{t.title}</b> ({t.points} point{t.points === 1 ? '' : 's'}, up to {t.timeout} seconds)</Text>
            <div><code className={s.cmd}>{t.command}</code></div>
            {t.expect !== undefined && <Text size={200} className={s.muted}>Passes when the output {t.match === 'exact' ? 'is exactly' : t.match === 'regex' ? 'matches the pattern' : 'includes'}: <code className={s.cmd}>{t.expect}</code></Text>}
          </div>
        ))}
        {g.file.tests.length > 0 && <Text size={200}>{g.file.outOf} points in all. Each test runs in the sandbox: no network, your project read-only, no input.</Text>}
        {g.deps.files.length > 0 && (
          <div role="group" aria-label="Files the approval covers" data-testid="grade-covered">
            <Text size={200} className={s.muted}>{g.deps.explicit ? "The approval covers these files of your teacher's (a change to any of them stops grading until you approve again):" : 'The approval covers these files the commands run (a change to any of them stops grading until you approve again):'}</Text>
            {g.deps.files.map((f) => (
              <div key={f} className={s.row}>
                <code className={s.cmd}>{f}</code>
                {g.deps.hashes?.[f] && <Text size={100} className={s.muted}>{g.deps.hashes[f].slice(0, 10)}</Text>}
                {!f.endsWith('/') && !f.includes(' (') && <Button size="small" appearance="subtle" aria-label={`View ${f}`} onClick={() => void view(f)}>View</Button>}
              </div>
            ))}
            {viewed && <pre className={s.pre} aria-label={`Contents of ${viewed.path}`}>{viewed.text ?? viewed.note}</pre>}
          </div>
        )}
        {g.timerBlocked && <MessageBar intent="warning"><MessageBarBody>The timer did not run at {dayOf(g.timerBlocked.at)}: {g.timerBlocked.changes.join('; ')}. Approve again to go on.</MessageBarBody></MessageBar>}
        {changedWhileLooking && (
          <MessageBar intent="warning"><MessageBarBody>
            The file changed while you were looking (Claude may have edited it). Read it again above, then say you have.
            <Button size="small" onClick={acknowledge}>I have read the new version</Button>
          </MessageBarBody></MessageBar>
        )}
        <div className={s.row}>
          <Button appearance="primary" disabled={busy || !g.sandbox || !!g.file.problem || !g.file.exists || changedWhileLooking || (!!g.approved && !g.differs && g.deps.changed.length === 0)} onClick={() => void approve()}>
            {g.approved ? 'Approve this version' : 'Approve these tests'}
          </Button>
          {g.approved && <Text size={200} className={s.muted}>{g.differs ? 'The file differs from the approved copy, which keeps running.' : `Approved ${dayOf(g.approved.at)}.`}</Text>}
        </div>
      </div>

      <div className={s.box}>
        <Text weight="semibold">Run</Text>
        <div className={s.row}>
          <Button disabled={busy || running || !g.approved} onClick={() => void act('run')}>{running ? 'Running...' : 'Run now'}</Button>
          {running && <Button disabled={busy} onClick={() => void act('stop')}>Stop</Button>}
          {!g.approved && <Text size={200} className={s.muted}>Approve the tests first: only approved tests run.</Text>}
        </div>
        <Checkbox checked={g.timer.on} disabled={busy || !g.approved} label={`Run them by themselves when my files change, at most every ${g.timer.minutes} minutes`}
          onChange={(_, d) => void act('timer', { on: d.checked === true, minutes: g.timer.minutes })} />
        {g.timer.on && <Text size={200} className={s.muted}>The timer needs a git project and runs one test at a time. It is off until you turn it on.</Text>}
      </div>

      <div className={s.box} data-testid="grade-runs">
        <Text weight="semibold">Recent runs (the newest five are kept)</Text>
        {g.runs.length === 0 && <Text size={200}>No run yet.</Text>}
        {g.runs.map((r, i) => <RunView key={r.id} r={r} first={i === 0} />)}
      </div>

      <div className={s.box}>
        <Text weight="semibold">The scores file for your teacher</Text>
        <Text size={200}>One row: name, assignment, score, out of, commit, tests hash, date and "as run on". It comes from CodeWorks' own record of the newest run, so editing the files in the project does not change it. It is a practice score: your teacher re-runs your work to mark it. Nothing is sent anywhere.</Text>
        <div className={s.row}>
          <Input aria-label="Name for the scores file" placeholder="Your name (optional)" value={name ?? g.name} maxLength={60} onChange={(_, d) => setName(d.value)} />
          <Button disabled={busy || name === null || name === g.name} onClick={() => { void act('name', { name: name ?? '' }); setName(null); }}>Save name</Button>
          <Button disabled={busy || newest?.state !== 'complete'} onClick={() => void download()}>Download scores.csv</Button>
          <Button disabled={busy || !newest} onClick={() => void checkCopy()}>Check the copy in my project</Button>
        </div>
        {fileError && <Text size={200}>{fileError}</Text>}
        {copy && <Text size={200} data-testid="grade-copy">{copy.note}</Text>}
        <Text size={200} className={s.muted}>A copy of the newest run is also in your project, in .codeworks/grade/ (result.json and feedback.md), for you and Claude to read.</Text>
      </div>
    </div>
  );
}
