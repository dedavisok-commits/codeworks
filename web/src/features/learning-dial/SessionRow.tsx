import { useEffect, useState } from 'react';
import { Button, Field, Select, Textarea } from '@fluentui/react-components';
import { api, ApiError } from '../../lib/api';
import type { SlotProps } from '../types';
import { HONEST, LABELS, LEVEL_IDS, RESTART, WORDS, isLevelId, useLevel, type LevelId } from './learning';

/**
 * A row of the New session dialog (slot newSession.row): the project's Learning level. It shows the level now and, on "Set the
 * level", saves a new one for the whole project through the person-only route (a session start cannot lower a student's level,
 * so the start itself carries nothing). Coach shows a box for the files it protects (one per line; blank: every file).
 * Hidden for a folder session (no project).
 */
export default function SessionRow({ project, folder, coordinator }: SlotProps['newSession.row']) {
  const dir = folder ?? project;
  const [seq, setSeq] = useState(0);
  const now = useLevel(dir ? `/api/learning-dial/level?project=${encodeURIComponent(dir)}` : null, seq);
  const [pick, setPick] = useState<LevelId | null>(null);
  const [files, setFiles] = useState<string | null>(null);
  const [said, setSaid] = useState('');
  const [bad, setBad] = useState('');
  useEffect(() => { setPick(null); setFiles(null); setSaid(''); setBad(''); }, [dir]);
  if (!dir || !now) return null;
  const level = pick ?? now.level;
  const text = files ?? now.files.join('\n');
  const locked = now.source === 'assignment';
  const changed = level !== now.level || (level === 'coach' && text.trim() !== now.files.join('\n').trim());
  const save = async () => {
    setBad(''); setSaid('');
    try {
      await api('/api/learning-dial/level', { method: 'PUT', body: { project: dir, level, files: level === 'coach' ? text : [] } });
      setSaid(`Saved: ${LABELS[level]}.`); setPick(null); setFiles(null); setSeq((n) => n + 1);
    } catch (e) { setBad(e instanceof ApiError ? e.message : 'Could not save the level.'); }
  };
  return (
    <section aria-label="Learning level" data-testid="learning-row" style={{ display: 'grid', gap: 6 }}>
      <Field label="Learning level for this project" hint={`${WORDS[level]} ${HONEST}`}>
        <Select value={level} disabled={locked} data-testid="learning-select" onChange={(_, d) => { if (isLevelId(d.value)) setPick(d.value); }}>
          {LEVEL_IDS.map((id) => <option key={id} value={id}>{LABELS[id]}</option>)}
        </Select>
      </Field>
      {locked && <span data-testid="learning-locked">This project's assignment sets the level{now.from ? ` (${now.from})` : ''}, so it can't be changed here.</span>}
      {level === 'coach' && !locked && (
        <Field label="Files Claude must not edit (one per line, from the project's top folder)" hint="A folder name covers everything inside it; * is a wildcard. Blank: every file in the project.">
          <Textarea value={text} rows={3} data-testid="learning-files" onChange={(_, d) => setFiles(d.value)} />
        </Field>
      )}
      {level !== 'just-do-it' && coordinator && <span style={{ opacity: 0.8 }}>A Coordinator session hands the coding to a background helper that the style does not reach; the refusals still apply to it.</span>}
      {!locked && changed && <Button appearance="primary" data-testid="learning-save" onClick={() => { void save(); }}>Set the level for this project</Button>}
      {!locked && <span style={{ opacity: 0.8 }}>{RESTART}</span>}
      {said && <span role="status" data-testid="learning-said">{said}</span>}
      {bad && <span role="alert" data-testid="learning-bad">{bad}</span>}
    </section>
  );
}
