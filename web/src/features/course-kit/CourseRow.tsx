import { useEffect, useRef, useState } from 'react';
import { Button, Checkbox, Dropdown, Field, Input, Option, Text, tokens } from '@fluentui/react-components';
import { api } from '../../lib/api';
import { PERMISSION_WORDS, addsLine, type AssignmentPreview, type CourseListing, type CoursePick } from './course';

const NONE = '';

/**
 * Get assignment (slot newProject.row): a teacher's course repository in, one assignment out. The student types the course's
 * address, presses Show, picks an assignment and reads what it adds (the CLAUDE.md, done.md and any skills are shown in full).
 * The value it sets is `{ prepared, digest, skills? }`: the server holds what was shown and applies exactly that.
 */
export function CourseRow({ setValue }: { root: string; name: string; value: unknown; setValue(v: unknown): void }) {
  const [source, setSource] = useState('');
  const [exact, setExact] = useState('');
  const [list, setList] = useState<CourseListing | null>(null);
  const [pick, setPick] = useState(NONE);
  const [view, setView] = useState<AssignmentPreview | null>(null);
  const [skills, setSkills] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const seq = useRef(0);

  // The value follows what is shown: nothing is sent unless an assignment was read and checked.
  useEffect(() => {
    if (view?.prepared && view.assignment) setValue({ prepared: view.prepared, digest: view.assignment.digest, ...(skills ? { skills: true } : {}) } satisfies CoursePick);
    else setValue(undefined);
  }, [view, skills, setValue]);

  const show = async () => {
    const n = ++seq.current;
    setBusy(true); setError(''); setList(null); setView(null); setPick(NONE);
    try { const r = await api<CourseListing>('/api/course-kit/preview', { body: { source, ...(exact.trim() ? { commit: exact.trim() } : {}) } }); if (n === seq.current) setList(r); } catch (e) { if (n === seq.current) setError((e as Error).message); } finally { if (n === seq.current) setBusy(false); }
  };
  const choose = async (id: string) => {
    const n = ++seq.current;
    setPick(id); setView(null); setSkills(false); setError('');
    if (!id) return;
    setBusy(true);
    try { const r = await api<AssignmentPreview>('/api/course-kit/preview', { body: { source, assignment: id, commit: exact.trim() || list?.commit } }); if (n === seq.current) setView(r); } catch (e) { if (n === seq.current) setError((e as Error).message); } finally { if (n === seq.current) setBusy(false); }
  };
  const a = view?.assignment;

  return (
    <div style={{ display: 'grid', gap: 8 }} data-testid="course-row">
      <Field label="Get an assignment from a course" hint="Optional. Type the address of your teacher's course (an https address of a public repository), press Show, then pick the assignment. CodeWorks uses no login for it.">
        <div style={{ display: 'flex', gap: 6 }}>
          <Input aria-label="Course address" placeholder="https://..." value={source} onChange={(_, d) => { setSource(d.value); seq.current++; setList(null); setView(null); setPick(NONE); }} style={{ flex: 1, minWidth: 0 }} />
          <Button disabled={busy || !source.trim()} onClick={() => void show()}>{busy && !list ? 'Reading...' : 'Show'}</Button>
        </div>
      </Field>
      <Field label="Exact version (optional)" hint="If your teacher gave you a version id (a 40-character commit), type it here so you get exactly the version they froze.">
        <Input aria-label="Exact version" value={exact} onChange={(_, d) => { setExact(d.value); seq.current++; setList(null); setView(null); setPick(NONE); }} style={{ minWidth: 0 }} />
      </Field>
      {error && <Text size={200} role="alert" style={{ color: tokens.colorPaletteRedForeground1 }} data-testid="course-error">{error}</Text>}
      {list && !list.course && <Text size={200} role="alert" style={{ color: tokens.colorPaletteRedForeground1 }}>{list.problems.join('. ')}.</Text>}
      {list?.course && (
        <Field label={`${list.course.name} (version ${list.course.version})`}>
          <Dropdown aria-label="Assignment" placeholder="Pick an assignment" value={list.assignments.find((x) => x.id === pick)?.title ?? (pick || '')} selectedOptions={[pick]} onOptionSelect={(_, d) => void choose(d.optionValue ?? NONE)} style={{ minWidth: 0, width: '100%' }}>
            {list.assignments.map((x) => <Option key={x.id} value={x.id} disabled={!!x.problem} text={x.title ?? x.id}>{x.title ?? x.id}{x.problem ? ` (${x.problem})` : x.due ? ` · due ${x.due}` : ''}</Option>)}
          </Dropdown>
        </Field>
      )}
      {view && !a && <Text size={200} role="alert" style={{ color: tokens.colorPaletteRedForeground1 }} data-testid="course-problems">This assignment does not pass its check: {view.problems.join('. ')}.</Text>}
      {a && (
        <div style={{ display: 'grid', gap: 6, padding: 10, borderRadius: 8, border: `1px solid ${tokens.colorNeutralStroke2}` }} data-testid="course-details">
          <Text weight="semibold">{a.title}{a.due ? ` · due ${a.due}` : ''}{a.points !== null ? ` · ${a.points} points` : ''}</Text>
          <Text size={200}>{addsLine(a, skills)} Permission default: {PERMISSION_WORDS[a.permissionMode] ?? a.permissionMode}. This is shown to you and noted in the project; you still pick the session's options below.</Text>
          <Text size={200} style={{ color: tokens.colorNeutralForeground3 }}>Tests run only when you hand in, and only after you approve the commands in the Plan window's Done tab. The result says it was run on your server; your teacher re-runs the work to mark it.</Text>
          {view?.warnings.map((w) => <Text key={w} size={200} style={{ color: tokens.colorPaletteMarigoldForeground1 }}>{w}.</Text>)}
          {a.claudeMd !== null && <details><summary style={{ cursor: 'pointer' }}>The assignment's CLAUDE.md (Claude follows it)</summary><pre style={{ whiteSpace: 'pre-wrap', fontFamily: tokens.fontFamilyMonospace, fontSize: 12 }}>{a.claudeMd}</pre></details>}
          {a.done !== null && <details><summary style={{ cursor: 'pointer' }}>The done.md (the test command you will be asked to approve{a.doneTest ? `: ${a.doneTest}` : ''})</summary><pre style={{ whiteSpace: 'pre-wrap', fontFamily: tokens.fontFamilyMonospace, fontSize: 12 }}>{a.done}</pre></details>}
          {a.skills.length > 0 && (
            <>
              <Checkbox checked={skills} onChange={(_, d) => setSkills(d.checked === true)} label={`Add the teacher's ${a.skills.length} skill file${a.skills.length === 1 ? '' : 's'} (read them first)`} />
              <details><summary style={{ cursor: 'pointer' }}>The skills</summary>{a.skills.map((s) => <div key={s.path}><Text size={200} weight="semibold">{s.path}</Text><pre style={{ whiteSpace: 'pre-wrap', fontFamily: tokens.fontFamilyMonospace, fontSize: 12 }}>{s.text}</pre></div>)}</details>
            </>
          )}
          {a.left.length > 0 && <Text size={200} style={{ color: tokens.colorNeutralForeground3 }}>Left out (not text): {a.left.join(', ')}.</Text>}
        </div>
      )}
    </div>
  );
}
