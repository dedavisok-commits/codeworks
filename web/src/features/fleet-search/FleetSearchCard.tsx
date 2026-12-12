import { useState } from 'react';
import { Button, Card, Checkbox, Dropdown, Input, MessageBar, MessageBarBody, Option, Text, tokens } from '@fluentui/react-components';
import { api } from '../../lib/api';
import { useApp } from '../../store/app';
import { ago, confirmOutsideRunning, openOrContinue, openSheet } from '../../win/parts/actions';
import { confirmMates } from '../../win/parts/folderMates';

export interface Hit {
  eventId: number;
  at: number;
  session: string;
  sessionName: string;
  project: string;
  folder: string;
  kind: string;
  tool: string;
  label: string;
  failed: boolean;
  hidden?: boolean;
}
export interface Answer {
  hits?: Hit[];
  hidden?: number;
  more?: boolean;
  days?: number;
  /** toGo: the finished or failed steps not read yet (event ids count every kind of event, so their gap is not used). */
  indexing?: { indexedTo?: number; latest?: number; toGo?: number };
}

const KINDS: Array<{ id: string; label: string }> = [
  { id: '', label: 'Every kind of step' },
  { id: 'command', label: 'Commands' },
  { id: 'file', label: 'Files read or changed' },
  { id: 'search', label: 'Searches' },
  { id: 'web', label: 'Web pages fetched' },
  { id: 'other', label: 'Other tools' },
];
const DAYS: Array<{ id: string; label: string }> = [
  { id: '', label: 'As far back as kept' },
  { id: '30', label: 'Last 30 days' },
  { id: '7', label: 'Last 7 days' },
  { id: '1', label: 'Last day' },
];

const baseName = (p: string) => p.split('/').filter(Boolean).pop() ?? p;

/**
 * Home's "What Claude did" card (slot home.card): searches the commands Claude ran and the files it touched in every session
 * (GET /api/fleet-search). Each result names its session, project and time; Open goes to a running session's worksheet, or
 * continues a past one the way Home's Sessions list does (with its two questions). Draws a plain message on any error and
 * never throws on a missing or partial answer.
 */
export default function FleetSearchCard() {
  const projects = useApp((s) => s.projects) ?? [];
  const sessions = useApp((s) => s.sessions) ?? [];
  const showHidden = useApp((s) => s.showHidden);
  const [q, setQ] = useState('');
  const [kind, setKind] = useState('');
  const [days, setDays] = useState('');
  const [project, setProject] = useState('');
  const [hidden, setHidden] = useState(!!showHidden);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [answer, setAnswer] = useState<Answer | null>(null);

  const run = async () => {
    const words = q.trim();
    if (words.length < 3) { setError('Type at least 3 characters to search.'); return; }
    if (words.length > 64) { setError('Search for at most 64 characters.'); return; }
    setBusy(true); setError('');
    try {
      const p = new URLSearchParams({ q: words });
      if (days) p.set('days', days);
      if (kind) p.set('kind', kind);
      if (project) p.set('project', project);
      if (hidden) p.set('showHidden', '1');
      setAnswer(await api<Answer>(`/api/fleet-search?${p.toString()}`));
    } catch (e) { setError((e as Error).message || 'The search did not work.'); setAnswer(null); } finally { setBusy(false); }
  };

  const open = (h: Hit) => {
    const live = sessions.find((s) => s.id === h.session);
    if (live?.tmux && live.status !== 'done') { void openSheet({ sessionId: live.id, tmux: live.tmux, cwd: live.cwd }); return; }
    openOrContinue({ id: h.session, cwd: h.folder }, { confirmOutside: confirmOutsideRunning, confirmMates }).catch((e: Error) => setError(`Couldn't open that session: ${e.message || 'that did not work'}`));
  };

  const hits = Array.isArray(answer?.hits) ? answer.hits : [];
  const toGo = answer?.indexing?.toGo;
  const gap = typeof toGo === 'number' && toGo > 0 ? toGo : 0;
  // A backlog is shown only once it is at least one reading's worth (the indexer reads 50 at a time).
  const behind = gap >= 50 ? gap : 0;
  const kindLabel = KINDS.find((k) => k.id === kind)?.label ?? KINDS[0].label;
  const daysLabel = DAYS.find((d) => d.id === days)?.label ?? DAYS[0].label;
  const projectLabel = project ? baseName(project) : 'Every project';

  return (
    <Card data-testid="fleet-search" role="search" aria-label="What Claude did" style={{ display: 'grid', gap: 8, padding: 14 }}>
      <Text weight="semibold" size={400}>What Claude did</Text>
      <Text size={200} style={{ color: tokens.colorNeutralForeground3 }}>Find a command Claude ran or a file it touched, in every session: up to the 100,000 most recent steps, as far back as CodeWorks keeps its activity record (30 days unless changed).</Text>
      <form style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }} onSubmit={(e) => { e.preventDefault(); void run(); }}>
        <Input aria-label="Search what Claude did" placeholder="mysqldump, config.php…" value={q} maxLength={64} onChange={(_, d) => setQ(d.value)} style={{ flex: '1 1 180px' }} data-testid="fleet-search-q" />
        <Button type="submit" appearance="primary" disabled={busy} data-testid="fleet-search-go">Search</Button>
      </form>
      <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center' }}>
        <Dropdown aria-label="Kind of step" value={kindLabel} selectedOptions={[kind]} onOptionSelect={(_, d) => setKind(d.optionValue ?? '')} style={{ minWidth: 150 }}>
          {KINDS.map((k) => <Option key={k.id || 'all'} value={k.id}>{k.label}</Option>)}
        </Dropdown>
        <Dropdown aria-label="Project" value={projectLabel} selectedOptions={[project]} onOptionSelect={(_, d) => setProject(d.optionValue ?? '')} style={{ minWidth: 130 }}>
          <Option value="">Every project</Option>
          {projects.map((p) => <Option key={p.path} value={p.path} text={p.name}>{p.name}</Option>)}
        </Dropdown>
        <Dropdown aria-label="How far back" value={daysLabel} selectedOptions={[days]} onOptionSelect={(_, d) => setDays(d.optionValue ?? '')} style={{ minWidth: 120 }}>
          {DAYS.map((d) => <Option key={d.id || 'kept'} value={d.id}>{d.label}</Option>)}
        </Dropdown>
        <Checkbox label="Include hidden sessions" checked={hidden} onChange={(_, d) => setHidden(!!d.checked)} />
      </div>
      {error && <MessageBar intent="error"><MessageBarBody>{error}</MessageBarBody></MessageBar>}
      {answer && (
        <div style={{ display: 'grid', gap: 4 }} data-testid="fleet-search-results">
          <Text size={200} role="status" data-testid="fleet-search-count">
            {hits.length ? `${hits.length} step${hits.length === 1 ? '' : 's'} found` : 'Nothing found'}
            {answer.more ? ' · more matches than shown: narrow the search' : ''}
            {answer.hidden ? ` · ${answer.hidden} more in hidden sessions` : ''}
            {behind ? ` · still reading older steps (${behind} to go)` : ''}
          </Text>
          <ul aria-label="Steps found" style={{ listStyle: 'none', margin: 0, padding: 0, display: 'grid', gap: 4, maxHeight: 'calc(40dvh / var(--cw-scale, 1))', overflow: 'auto' }}>
            {hits.map((h) => (
              <li key={h.eventId} data-testid={`fleet-hit-${h.eventId}`} style={{ display: 'grid', gridTemplateColumns: '1fr auto', gap: 6, alignItems: 'center', borderTop: `1px solid ${tokens.colorNeutralStroke2}`, paddingTop: 4 }}>
                <div style={{ minWidth: 0 }}>
                  <Text size={300} style={{ display: 'block', overflowWrap: 'anywhere' }}>{h.label}{h.failed ? ' (failed)' : ''}</Text>
                  <Text size={200} style={{ color: tokens.colorNeutralForeground3 }}>{h.sessionName || 'A session'} · {baseName(h.project)} · {ago(h.at)}{h.hidden ? ' · hidden' : ''}</Text>
                </div>
                <Button size="small" onClick={() => open(h)} aria-label={`Open the session that did this: ${h.sessionName || baseName(h.project)}`}>Open</Button>
              </li>
            ))}
          </ul>
        </div>
      )}
    </Card>
  );
}
