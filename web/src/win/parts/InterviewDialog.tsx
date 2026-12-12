import { useCallback, useEffect, useRef, useState } from 'react';
import {
  Dialog, DialogSurface, DialogBody, DialogTitle, DialogContent, DialogActions, Button, Field, Dropdown, Option,
  Textarea, RadioGroup, Radio, MessageBar, MessageBarBody, Text, Checkbox,
} from '@fluentui/react-components';
import { api } from '../../lib/api';
import { useApp } from '../../store/app';
import { openSheet } from './actions';
import MicButton from './MicButton';
import { useAccountChoice, useAccounts } from './AccountTag';
import { COORDINATOR_MODEL_NOTE, CoordinatorBox, coordinatorDefault } from './CoordinatorBox';
import { IS_CLEAN, PROFILE } from '../../profile';
import { SlotBoundary, useSlotEntries } from '../../features/Slot';

const MODELS = [
  { id: 'opus', label: 'Opus · Most capable' },
  { id: 'sonnet', label: 'Sonnet · Fast and strong' },
  { id: 'haiku', label: 'Haiku · Quickest' },
];

/**
 * The rows features add above Start (slot interview.row). Each row gets its own value and setter, so it is drawn here and not
 * by <Slot>; the value goes to the start as `parts[<feature id>]`. A row's `setValue` is the same function on every render.
 */
function FeatureRows({ rows, project, idea, setIdea, parts, setPart }: { rows: ReturnType<typeof useSlotEntries<'interview.row'>>; project: string; idea: string; setIdea: (v: string) => void; parts: Record<string, unknown>; setPart: (feature: string, value: unknown) => void }) {
  const setters = useRef(new Map<string, (v: unknown) => void>());
  const setterFor = (id: string) => {
    let f = setters.current.get(id);
    if (!f) { f = (v) => setPart(id, v); setters.current.set(id, f); }
    return f;
  };
  return <>{rows.map((e) => (
    <div key={e.key} role="group" aria-label={`${e.label}, from ${e.title}`} data-slot="interview.row" data-feature={e.feature}>
      <SlotBoundary title={e.title}><e.render project={project} idea={idea} setIdea={setIdea} value={parts[e.feature]} setValue={setterFor(e.feature)} /></SlotBoundary>
    </div>
  ))}</>;
}

/**
 * "Interview me" (feature #4): the owner types or dictates a rough idea; a new session in the project interviews him about
 * it one question at a time and writes the spec (docs/specs/<idea>.md). Its worksheet opens on the Interview window.
 */
export default function InterviewDialog({ onClose, initialProject }: { onClose: () => void; initialProject?: string }) {
  const projects = useApp((s) => s.projects);
  const loadProjects = useApp((s) => s.loadProjects);
  const [project, setProject] = useState(initialProject ?? '');
  const [idea, setIdea] = useState('');
  // Coordinator: the coordinator interviews him; an Opus main coder builds later.
  const [coordinator, setCoordinator] = useState(() => coordinatorDefault(useApp.getState().settings));
  const [model, setModel] = useState(() => { const d = useApp.getState().settings?.defaultModel; return coordinator || !MODELS.some((m) => m.id === d) ? 'opus' : d!; });
  const [snapshot, setSnapshot] = useState(!IS_CLEAN); // a system snapshot (snap) is home only
  // The Claude account on this server (Main or claude2), asked only while there are two.
  const accounts = useAccounts();
  const [account, setAccount] = useAccountChoice(accounts);
  // What features' rows (slot interview.row) set, by feature id: goes to the start as `parts`, only when something was set.
  const [parts, setParts] = useState<Record<string, unknown>>({});
  const setPart = useCallback((id: string, v: unknown) => setParts((p) => (Object.is(p[id], v) ? p : { ...p, [id]: v })), []);
  const partRows = useSlotEntries('interview.row');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => { void loadProjects(); }, [loadProjects]);
  useEffect(() => { if (!project && projects.length) setProject(projects[0].path); }, [projects, project]);

  const start = async () => {
    setBusy(true); setError('');
    try {
      const settings = useApp.getState().settings;
      const drawn = new Set(partRows.map((e) => e.feature));
      const sent = Object.fromEntries(Object.entries(parts).filter(([id, v]) => v !== undefined && drawn.has(id)));
      const r = await api<{ tmux: string; sessionId: string }>('/api/interviews', { body: { project, idea: idea.trim(), model, effort: settings?.defaultEffort, remoteControl: settings?.remoteControl === true, snapshot, ...(coordinator ? { coordinator: true } : {}), ...(accounts.length > 1 ? { account } : {}), ...(Object.keys(sent).length ? { parts: sent } : {}) } });
      await openSheet({ sessionId: r.sessionId, tmux: r.tmux, cwd: project, interview: true });
      onClose();
    } catch (e) { setError((e as Error).message); } finally { setBusy(false); }
  };
  const selected = projects.find((p) => p.path === project);

  return (
    <Dialog open onOpenChange={(_, d) => { if (!d.open) onClose(); }}>
      <DialogSurface style={{ maxWidth: 640 }}>
        <DialogBody>
          <DialogTitle>Interview me</DialogTitle>
          <DialogContent style={{ display: 'grid', gap: 18, paddingTop: 8 }}>
            <Text>Give Claude a rough idea. It asks you about it one question at a time (click an answer, type your own, or let it decide), and writes the spec as you go.</Text>
            <Field label="Project">
              <Dropdown value={selected?.name ?? project} selectedOptions={[project]} onOptionSelect={(_, d) => setProject(d.optionValue ?? '')}>
                {projects.map((p) => <Option key={p.path} value={p.path} text={p.name}>{p.name}<Text size={200} style={{ marginLeft: 8, opacity: .6 }}>{p.path}</Text></Option>)}
              </Dropdown>
            </Field>
            <Field label="Your idea" hint="A sentence or two is enough, e.g. “a parts inventory screen for the shop”.">
              <div style={{ display: 'grid', gridTemplateColumns: '1fr auto', gap: 8, alignItems: 'start' }}>
                <Textarea rows={4} value={idea} onChange={(_, d) => setIdea(d.value)} placeholder="What do you want to build?" resize="vertical" aria-label="Your idea" />
                <MicButton sessionId="" onText={(t) => setIdea((cur) => (cur.trim() ? `${cur.trimEnd()} ${t}` : t))} onError={setError} />
              </div>
            </Field>
            <FeatureRows rows={partRows} project={project} idea={idea} setIdea={setIdea} parts={parts} setPart={setPart} />
            <Field label="Model" hint={coordinator ? <span data-testid="iv-model-note">{COORDINATOR_MODEL_NOTE}</span> : undefined}>
              {/* Another model turns Coordinator off rather than being greyed out. */}
              <RadioGroup layout="horizontal" value={model} onChange={(_, d) => { setModel(d.value); if (d.value !== 'opus') setCoordinator(false); }}>
                {MODELS.map((m) => <Radio key={m.id} value={m.id} label={m.label} />)}
              </RadioGroup>
            </Field>
            {accounts.length > 1 && (
              <Field label="Claude account" hint="Which of your Claude accounts this interview uses up. The conversation, rules and memory are the same on both.">
                <RadioGroup layout="horizontal" value={account} onChange={(_, d) => setAccount(d.value as '1' | '2')} data-testid="iv-account">
                  {accounts.map((a) => <Radio key={a.id} value={a.id} disabled={!a.loggedIn} label={a.loggedIn ? a.name : `${a.name} · not signed in`} />)}
                </RadioGroup>
              </Field>
            )}
            <Text size={200} style={{ opacity: 0.75 }}>Claude only reads the project and writes the spec (in docs/specs/). It builds nothing until you ask.</Text>
            {!IS_CLEAN && <Checkbox checked={snapshot} onChange={(_, d) => setSnapshot(!!d.checked)}
              label={snapshot ? `Take a snapshot at start (covers system files, not ${PROFILE.snapshotLeavesOut})` : `Skip the snapshot (Claude will ask before touching anything outside ${PROFILE.snapshotLeavesOut})`} />}
            <CoordinatorBox checked={coordinator} testId="iv-coordinator" interview onChange={(on) => { setCoordinator(on); if (on) setModel('opus'); }} />
            {error && <MessageBar intent="error"><MessageBarBody>{error}</MessageBarBody></MessageBar>}
          </DialogContent>
          <DialogActions>
            <Button appearance="secondary" onClick={onClose}>Cancel</Button>
            <Button appearance="primary" disabled={!project || !idea.trim() || busy} onClick={() => void start()}>{busy ? 'Starting…' : 'Start the interview'}</Button>
          </DialogActions>
        </DialogBody>
      </DialogSurface>
    </Dialog>
  );
}
