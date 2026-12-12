import { useCallback, useEffect, useState } from 'react';
import { Badge, Button, Checkbox, MessageBar, MessageBarBody, Text, tokens } from '@fluentui/react-components';
import { api } from '../../lib/api';
import type { SlotProps } from '../types';
import { SkillLabPanel } from './SkillLabPanel';
import { STATE_WORDS, dayOf, kb, type HandInPreview, type HandInResult, type ProjectCourse, type UpdateView } from './course';

/**
 * The Plan window's Assignment tab: for a project made from a course. What the assignment is, what Hand in will pack (and
 * what it refuses), Hand in itself, the files made so far, and "is there a new version" with the teacher's changes side by side.
 * Nothing here changes the student's files.
 */
export function AssignmentTab({ project }: SlotProps['plan.tab']) {
  const [info, setInfo] = useState<ProjectCourse | null>(null);
  const [prev, setPrev] = useState<HandInPreview | null>(null);
  const [result, setResult] = useState<HandInResult | null>(null);
  const [update, setUpdate] = useState<UpdateView | null>(null);
  const [leave, setLeave] = useState(false);
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const q = encodeURIComponent(project);

  const load = useCallback(async () => {
    try { setInfo(await api<ProjectCourse>(`/api/course-kit/project?project=${q}`)); setError(''); } catch (e) { setError((e as Error).message); }
  }, [q]);
  useEffect(() => { setInfo(null); setPrev(null); setResult(null); setUpdate(null); void load(); }, [load]);

  const act = async (what: string, fn: () => Promise<void>) => { setBusy(what); setError(''); try { await fn(); } catch (e) { setError((e as Error).message); } finally { setBusy(''); } };
  const check = () => act('check', async () => { setPrev(await api<HandInPreview>(`/api/course-kit/hand-in/preview?project=${q}`)); });
  const handIn = () => act('handin', async () => {
    const r = await api<HandInResult>('/api/course-kit/hand-in', { body: { project, leaveUncommitted: leave } });
    setResult(r); setInfo((i) => (i ? { ...i, handIns: r.handIns } : i));
  });
  const download = (name: string) => act('download', async () => {
    const res = await api<Response>(`/api/course-kit/hand-in/download?project=${q}&name=${encodeURIComponent(name)}`, { raw: true });
    const url = URL.createObjectURL(await res.blob());
    const a = document.createElement('a'); a.href = url; a.download = name; a.click();
    setTimeout(() => URL.revokeObjectURL(url), 10_000);
  });
  const checkUpdate = () => act('update', async () => { setUpdate(await api<UpdateView>(`/api/course-kit/update?project=${q}`)); });

  const box = { display: 'grid', gap: 6, padding: '8px 10px', borderRadius: 6, border: `1px solid ${tokens.colorNeutralStroke2}` } as const;
  if (!info) return <div style={{ padding: 12 }}><Text>{error || 'Loading...'}</Text></div>;
  const c = info.course;
  if (!c) return <div style={{ padding: 12 }} data-testid="assignment-none"><Text>This project was not made from a course assignment. To start one, use New project and fill in "Get an assignment from a course".</Text></div>;
  // A skill lab is handed in without a test command (the server allows it; handin.ts): the button never waits for one.
  const lab = c.assignment.kind === 'skill-lab';
  return (
    <div style={{ display: 'grid', gap: 12, alignContent: 'start', padding: '10px 12px', overflowY: 'auto', height: '100%', boxSizing: 'border-box', minHeight: 0 }} data-testid="assignment-tab">
      <div>
        <Text weight="semibold" size={400}>{c.assignment.title}</Text>
        <div><Text size={200}>{c.courseName} (version {c.courseVersion}){c.assignment.due ? ` · due ${c.assignment.due}` : ''}{c.assignment.points !== null ? ` · ${c.assignment.points} points` : ''}{c.assignment.level ? ` · level ${c.assignment.level}` : ''}</Text></div>
        <div><Text size={200} style={{ color: tokens.colorNeutralForeground3 }}>Got on {dayOf(c.at)} from commit {c.commit.slice(0, 10)}.</Text></div>
      </div>
      {error && <MessageBar intent="error"><MessageBarBody>{error}</MessageBarBody></MessageBar>}

      {lab && <SkillLabPanel project={project} />}

      <div style={box}>
        <Text weight="semibold">Hand in</Text>
        <Text size={200}>Hand in runs the tests you approved in the Done tab and packs your work into one file for your teacher. {info.words}</Text>
        <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
          <Button disabled={!!busy} onClick={() => void check()}>{busy === 'check' ? 'Checking...' : 'Check what goes in'}</Button>
        </div>
        {prev && (
          <div style={{ display: 'grid', gap: 4 }} data-testid="handin-preview">
            {prev.blocked.length > 0 && <MessageBar intent="error"><MessageBarBody>Hand in is refused. These look private: {prev.blocked.map((b) => `${b.path} (${b.why})`).join('; ')}. Take them out of the project and its history first.</MessageBarBody></MessageBar>}
            {prev.test.why && !lab && <MessageBar intent="warning"><MessageBarBody>{prev.test.why}.</MessageBarBody></MessageBar>}
            {prev.uncommitted.length > 0 && (
              <MessageBar intent="warning"><MessageBarBody>
                Not saved in git yet, so the file would not hold them: {prev.uncommitted.join(', ')}. Ask Claude to commit your work.
                <Checkbox checked={leave} onChange={(_, d) => setLeave(d.checked === true)} label="Hand in without these changes" />
              </MessageBarBody></MessageBar>
            )}
            <details><summary style={{ cursor: 'pointer' }}>The {prev.files.length + prev.moreFiles} files in the bundle</summary><Text size={200} style={{ fontFamily: tokens.fontFamilyMonospace, overflowWrap: 'anywhere' }}>{prev.files.map((f) => `${f.path} (${kb(f.bytes)})`).join('  ')}</Text></details>
            <Text size={200}>The test that will run: <code>{prev.test.command ?? (lab ? 'none (a skill lab needs none)' : 'none yet')}</code>. Also in the file: the git history, the test results and the requirements. Nothing is sent anywhere.</Text>
            <div><Button appearance="primary" disabled={!!busy || prev.blocked.length > 0 || (!prev.test.command && !lab) || (prev.uncommitted.length > 0 && !leave)} onClick={() => void handIn()}>{busy === 'handin' ? 'Running the tests...' : 'Hand in'}</Button></div>
          </div>
        )}
        {result && (
          <div style={{ display: 'grid', gap: 4 }} data-testid="handin-result">
            <Badge appearance="filled" color={result.state === 'passed' ? 'success' : result.state === 'failed' ? 'danger' : 'warning'}>{STATE_WORDS[result.state]}</Badge>
            <Text size={200}>{result.words}</Text>
            {result.checks.map((k) => <details key={k.id}><summary style={{ cursor: 'pointer' }}>{k.label}: {k.state}</summary><pre style={{ whiteSpace: 'pre-wrap', fontSize: 12 }}>{k.detail}</pre></details>)}
          </div>
        )}
        {(info.handIns ?? []).length > 0 && (
          <div data-testid="handin-files">
            <Text size={200} weight="semibold">Your hand-in files (the newest three are kept)</Text>
            {(info.handIns ?? []).map((h) => <div key={h.name} style={{ display: 'flex', gap: 8, alignItems: 'center' }}><Text size={200}>{h.name} · {kb(h.bytes)} · {dayOf(h.at)}</Text><Button size="small" disabled={!!busy} aria-label={`Download ${h.name}`} onClick={() => void download(h.name)}>Download</Button></div>)}
            <Text size={200}>Give the downloaded file to your teacher the way they asked.</Text>
          </div>
        )}
      </div>

      <div style={box}>
        <Text weight="semibold">A new version from your teacher</Text>
        <div><Button disabled={!!busy} onClick={() => void checkUpdate()}>{busy === 'update' ? 'Looking...' : 'Check for a new version'}</Button></div>
        {update && !update.newer && <Text size={200}>{update.note}</Text>}
        {update?.newer && (
          <div style={{ display: 'grid', gap: 6 }} data-testid="update-view">
            <Text size={200}>The course is now at version {update.courseVersion} (you started from {update.baseVersion}). {update.note}</Text>
            {update.files.map((f) => (
              <details key={f.path}>
                <summary style={{ cursor: 'pointer' }}>{f.path} ({f.change})</summary>
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(14em, 1fr))', gap: 6 }}>
                  <div><Text size={200} weight="semibold">You started from</Text><pre style={{ whiteSpace: 'pre-wrap', fontSize: 12 }}>{f.base ?? '(not there)'}</pre></div>
                  <div><Text size={200} weight="semibold">Your file now</Text><pre style={{ whiteSpace: 'pre-wrap', fontSize: 12 }}>{f.yours ?? '(not there)'}</pre></div>
                  <div><Text size={200} weight="semibold">Your teacher's new version</Text><pre style={{ whiteSpace: 'pre-wrap', fontSize: 12 }}>{f.theirs ?? '(taken away)'}</pre></div>
                </div>
              </details>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
