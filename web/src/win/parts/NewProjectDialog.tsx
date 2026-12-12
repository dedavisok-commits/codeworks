import { useCallback, useEffect, useMemo, useRef, useState, type Dispatch, type SetStateAction } from 'react';
import {
  Dialog, DialogSurface, DialogBody, DialogTitle, DialogContent, DialogActions, Button, Field, Dropdown, Option, Input,
  Textarea, Checkbox, RadioGroup, Radio, MessageBar, MessageBarBody, Text, Badge, Spinner, tokens,
} from '@fluentui/react-components';
import { Add16Regular, Delete16Regular, LockClosed16Regular } from '@fluentui/react-icons';
import { api } from '../../lib/api';
import { useApp } from '../../store/app';
import { openSheet } from './actions';
import MicButton from './MicButton';
import { useAccountChoice, useAccounts } from './AccountTag';
import { COORDINATOR_MODEL_NOTE, CoordinatorBox, coordinatorDefault } from './CoordinatorBox';
import {
  type AndroidInfo, NO_ANDROID, appNameProblem, packageProblem, titleCase, thisAppSection, previewAndroidClaudeMd, rootClaudeMdNote,
  androidInterviewIdea, androidStartPrompt, androidUnavailable,
} from './newAndroidApp';
import { IS_CLEAN, PROFILE } from '../../profile';
import { useFeatureOn } from '../../features/state';
import { SlotBoundary, useSlotEntries } from '../../features/Slot';
import { withPointer } from './rulesPointer';

/** A section of the main CLAUDE.md (server/src/services/newProject.ts › parseSections). */
export interface Section { id: string; title: string; text: string; required: boolean; why?: string }
export interface MemoryDraft { name: string; description: string; type: 'project' | 'user' | 'feedback' | 'reference'; body: string; /** this screen only: keeps a row's identity (dictation lands in the right one) */ id?: string }
export const MEMORY_TYPE_LABEL: Record<MemoryDraft['type'], string> = { project: 'About the project', user: 'About you', feedback: 'How to work', reference: 'Where to find things' };

/** The new CLAUDE.md as it will be written (buildClaudeMd on the server, then the rules index's pointer block after the title). */
export function previewClaudeMd(name: string, sections: Section[], optional: string[], notes: string, pointer?: string | null): string {
  const parts = [`# ${name || '<name>'}`, ...sections.filter((s) => s.required || optional.includes(s.id)).map((s) => s.text.trimEnd())];
  if (notes.trim()) parts.push(`## Project notes\n\n${notes.trim()}`);
  return withPointer(parts.join('\n\n') + '\n', pointer);
}

export const NAME_RE = /^[a-z0-9][a-z0-9._-]{0,63}$/i;

let draftSeq = 0;
/** A blank memory entry with its own id. */
export const newMemoryDraft = (): MemoryDraft => ({ name: '', description: '', type: 'project', body: '', id: `m${++draftSeq}` });
/** What the server takes for each entry (the row id stays on this screen). */
export const toEntries = (xs: MemoryDraft[]) => xs.map(({ name, description, type, body }) => ({ name, description, type, body }));
/** What an entry still needs, or '' when it is complete. */
export const draftProblem = (m: MemoryDraft) => (!m.name.trim() && !m.body.trim() ? 'needs a title and text, or remove it' : !m.name.trim() ? 'needs a title' : !m.body.trim() ? 'needs some text' : '');
/** Dictated words go after whatever the entry says now (not what it said when Stop was clicked). */
export const appendDictation = (items: MemoryDraft[], at: (m: MemoryDraft, j: number) => boolean, t: string) =>
  items.map((x, j) => (at(x, j) ? { ...x, body: x.body.trim() ? `${x.body.trimEnd()} ${t}` : t } : x));

/** Memory entries the owner adds: a title, what kind, and the text. Shared by New project and Rules & memory. */
export function MemoryDrafts({ items, onChange, sessionId, onError }: { items: MemoryDraft[]; onChange: Dispatch<SetStateAction<MemoryDraft[]>>; sessionId: string; onError: (msg: string) => void }) {
  // Every change applies to the latest list, so a dictation that finishes later never undoes typing done meanwhile.
  const rowOf = (m: MemoryDraft, i: number) => (x: MemoryDraft, j: number) => (m.id ? x.id === m.id : j === i);
  const set = (m: MemoryDraft, i: number, patch: Partial<MemoryDraft>) => onChange((prev) => prev.map((x, j) => (rowOf(m, i)(x, j) ? { ...x, ...patch } : x)));
  return (
    <div style={{ display: 'grid', gap: 8 }}>
      {items.map((m, i) => {
        const problem = draftProblem(m);
        const touched = m.name.trim() !== '' || m.body.trim() !== '';
        return (
          <div key={m.id ?? i} style={{ display: 'grid', gap: 6, padding: 10, borderRadius: 8, border: `1px solid ${problem ? tokens.colorPaletteRedBorder2 : tokens.colorNeutralStroke2}` }} data-testid="memory-draft">
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 220px auto', gap: 6 }}>
              <Input value={m.name} placeholder="Title, e.g. Customers are billed monthly" aria-label={`Memory ${i + 1} title`} aria-invalid={touched && !m.name.trim()} onChange={(_, d) => set(m, i, { name: d.value })} />
              <Dropdown value={MEMORY_TYPE_LABEL[m.type]} selectedOptions={[m.type]} onOptionSelect={(_, d) => set(m, i, { type: (d.optionValue ?? 'project') as MemoryDraft['type'] })} aria-label={`Memory ${i + 1} kind`} style={{ minWidth: 0 }}>
                {(Object.keys(MEMORY_TYPE_LABEL) as MemoryDraft['type'][]).map((t) => <Option key={t} value={t}>{MEMORY_TYPE_LABEL[t]}</Option>)}
              </Dropdown>
              <Button appearance="subtle" icon={<Delete16Regular />} aria-label={`Remove memory ${i + 1}`} onClick={() => onChange((prev) => prev.filter((x, j) => !rowOf(m, i)(x, j)))} />
            </div>
            <div style={{ display: 'grid', gridTemplateColumns: '1fr auto', gap: 6, alignItems: 'start' }}>
              <Textarea value={m.body} rows={3} resize="vertical" placeholder="What Claude should remember" aria-label={`Memory ${i + 1} text`} aria-invalid={touched && !m.body.trim()} onChange={(_, d) => set(m, i, { body: d.value })} />
              <MicButton sessionId={sessionId} onText={(t) => onChange((prev) => appendDictation(prev, rowOf(m, i), t))} onError={onError} />
            </div>
            {problem && <Text size={200} style={{ color: tokens.colorPaletteRedForeground1 }} data-testid="memory-draft-problem">Memory entry {i + 1} {problem}.</Text>}
          </div>
        );
      })}
      <Button size="small" icon={<Add16Regular />} style={{ justifySelf: 'start' }} onClick={() => onChange((prev) => [...prev, newMemoryDraft()])}>Add a memory entry</Button>
    </div>
  );
}

export const MODES = [
  { id: 'auto', label: 'Auto' }, { id: 'manual', label: 'Ask me first' }, { id: 'acceptEdits', label: 'Accept file edits' }, { id: 'plan', label: 'Plan only' },
  { id: 'bypassPermissions', label: 'Bypass' },
];

/** Why "Create and start" can't be clicked yet, in words ('' when it can). */
export function createBlocker(x: { loaded: boolean; roots: string[]; root: string; name: string; memories: MemoryDraft[] }): string {
  if (!x.loaded) return '';
  if (!x.roots.length) return 'None of the project folders in Settings › Project roots exists. Add one there first.';
  if (!x.root) return 'Pick where the project goes.';
  if (!x.name.trim()) return 'Type a folder name.';
  if (!NAME_RE.test(x.name.trim())) return 'Fix the folder name.';
  const bad = x.memories.findIndex((m) => draftProblem(m));
  if (bad >= 0) return `Memory entry ${bad + 1} ${draftProblem(x.memories[bad])}.`;
  return '';
}

/** Why "Create and start" can't be clicked yet for an Android app, in words ('' when it can). */
export function androidBlocker(x: { loaded: boolean; root: string | null; why?: string; name: string; appName: string; pkg: string; memories: MemoryDraft[] }): string {
  if (!x.loaded) return '';
  if (!x.root) return `Android apps can't be made right now: ${androidUnavailable(x.why)}`;
  const first = createBlocker({ loaded: true, roots: [x.root], root: x.root, name: x.name, memories: [] });
  if (first) return first;
  if (appNameProblem(x.appName)) return x.appName.trim() ? 'Fix the app name.' : 'Type the app name.';
  if (packageProblem(x.pkg)) return x.pkg.trim() ? 'Fix the package id.' : 'Type a package id.';
  return createBlocker({ loaded: true, roots: [x.root], root: x.root, name: x.name, memories: x.memories });
}

/**
 * The rows features add to a plain project (slot newProject.row), after Folder name. Each row gets its own value and setter, so
 * it is drawn here and not by <Slot>, which hands every entry the same props; the value goes to the start as
 * `parts[<feature id>]`. A row's `setValue` is the same function on every render, and setting the value it already has changes
 * nothing.
 */
function FeatureRows({ rows, root, name, parts, setPart }: { rows: ReturnType<typeof useSlotEntries<'newProject.row'>>; root: string; name: string; parts: Record<string, unknown>; setPart: (feature: string, value: unknown) => void }) {
  const setters = useRef(new Map<string, (v: unknown) => void>());
  const setterFor = (id: string) => {
    let f = setters.current.get(id);
    if (!f) { f = (v) => setPart(id, v); setters.current.set(id, f); }
    return f;
  };
  return <>{rows.map((e) => (
    <div key={e.key} role="group" aria-label={`${e.label}, from ${e.title}`} data-slot="newProject.row" data-feature={e.feature}>
      <SlotBoundary title={e.title}><e.render root={root} name={name} value={parts[e.feature]} setValue={setterFor(e.feature)} /></SlotBoundary>
    </div>
  ))}</>;
}

export type Kind = 'plain' | 'android';
interface Template { main: string; sections: Section[]; roots: string[]; android?: AndroidInfo; /** The rules index's pointer block a new CLAUDE.md gets near its top, or null. */ pointer?: string | null }

/** The project was made (folder, CLAUDE.md, memory, maybe git); what is left to do. */
interface Made {
  dir: string; commit: string | null; gitError?: string; sessionError?: string; sessionId?: string; tmux?: string;
  /** Why the rules index's pointer block isn't in the new CLAUDE.md (its file or markers were missing), or null. */
  pointerNote?: string | null;
  /** Android only: the Android folder's own commit (its .gitignore and CLAUDE.md), and what went wrong there. */
  kind?: Kind; package?: string; parentCommit?: string | null; parentWarning?: string;
}

/**
 * New project: a folder under a project root, git with a first commit, a CLAUDE.md from the main
 * CLAUDE.md's ticked sections, with the rules index's pointer block under its title (previewed as it will be written)
 * plus his own notes, memory entries, then a session in it.
 */
export default function NewProjectDialog({ onClose }: { onClose: () => void }) {
  const loadProjects = useApp((s) => s.loadProjects);
  const defaults = useApp.getState().settings;
  const [tpl, setTpl] = useState<Template | null>(null);
  const [kind, setKind] = useState<Kind>('plain');
  const [root, setRoot] = useState('');
  const [name, setName] = useState('');
  // Android: the app name follows the folder name until the owner types his own.
  const [appNameTyped, setAppNameTyped] = useState<string | null>(null);
  const [pkg, setPkg] = useState('');
  const [interview, setInterview] = useState(true);
  const [optional, setOptional] = useState<string[]>([]);
  const [notes, setNotes] = useState('');
  const [memories, setMemories] = useState<MemoryDraft[]>([]);
  // Coordinator: Settings' default ticks it; ticking it picks Opus.
  const [coordinator, setCoordinator] = useState(() => coordinatorDefault(defaults));
  const [model, setModel] = useState(coordinatorDefault(defaults) ? 'opus' : defaults?.defaultModel ?? 'opus');
  const [mode, setMode] = useState(defaults?.defaultMode ?? 'auto');
  const [prompt, setPrompt] = useState('');
  const [snapshot, setSnapshot] = useState(!IS_CLEAN); // a system snapshot (snap) is home only, as in New session
  // The Claude account on this server (Main or claude2), asked only while there are two.
  const accounts = useAccounts();
  const [account, setAccount] = useAccountChoice(accounts);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [made, setMade] = useState<Made | null>(null);
  // What features' rows (slot newProject.row) set, by feature id: goes to the start as `parts`, only when something was set.
  const [parts, setParts] = useState<Record<string, unknown>>({});
  const setPart = useCallback((id: string, v: unknown) => setParts((p) => (Object.is(p[id], v) ? p : { ...p, [id]: v })), []);
  const partRows = useSlotEntries('newProject.row');

  useEffect(() => {
    api<Template>('/api/projects/template').then((t) => { setTpl(t); setRoot(t.roots.find((r) => r === PROFILE.projectRootExample) ?? t.roots[0] ?? ''); }).catch((e) => setError((e as Error).message));
  }, []);
  const androidOn = useFeatureOn('android-tools'); // Settings › Features › Android tools
  const android = androidOn && kind === 'android';
  const partsSet = !android && Object.values(parts).some((v) => v !== undefined);
  const aRoot = tpl?.android?.root ?? null;
  const aWhy = tpl?.android ? tpl.android.why : NO_ANDROID;
  const appName = appNameTyped ?? titleCase(name);
  const appDir = `${aRoot ?? '<Android apps folder>'}/${name.trim() || '<name>'}`;
  const thisApp = thisAppSection({ appName, pkg, dir: appDir, root: aRoot ?? '<Android apps folder>' });
  const preview = useMemo(() => (!tpl ? '' : android ? previewAndroidClaudeMd(name.trim(), tpl.sections, optional, notes, thisApp, tpl.pointer)
    : previewClaudeMd(name.trim(), tpl.sections, optional, notes, tpl.pointer)), [tpl, android, name, optional, notes, thisApp]);
  const nameOk = NAME_RE.test(name.trim());
  const memOk = memories.every((m) => !draftProblem(m));
  const appNameMsg = appNameProblem(appName);
  const pkgMsg = packageProblem(pkg);
  const blocker = android ? androidBlocker({ loaded: !!tpl, root: aRoot, why: aWhy, name, appName, pkg, memories })
    : createBlocker({ loaded: !!tpl, roots: tpl?.roots ?? [], root, name, memories });
  const canCreate = android ? !!tpl && !blocker : !!tpl && !!root && nameOk && memOk;
  // With an interview the session's first message is the interview itself, so the typed one isn't used.
  const usesPrompt = !android || !interview;
  const session = () => ({ model, permissionMode: mode, effort: defaults?.defaultEffort, prompt: usesPrompt ? prompt : '', snapshot, remoteControl: defaults?.remoteControl === true, allowBypass: defaults?.allowBypass !== false || mode === 'bypassPermissions', ...(coordinator ? { coordinator: true } : {}), ...(accounts.length > 1 ? { account } : {}) });
  const opensInterview = (m: Made | null) => m?.kind === 'android' && interview;
  // Starting the interview again goes through POST /api/interviews, which always runs it in Accept file edits (it writes
  // the spec) and takes no mode, so the mode choice is replaced by a line saying so rather than silently ignored.
  const interviewRetry = !!made && !made.sessionId && opensInterview(made);

  const create = async () => {
    setBusy(true); setError('');
    try {
      const common = { name: name.trim(), optional, notes, memories: toEntries(memories), session: session() };
      const drawn = new Set(partRows.map((e) => e.feature));
      const setParts_ = Object.fromEntries(Object.entries(parts).filter(([id, v]) => v !== undefined && drawn.has(id)));
      const body = android ? { kind: 'android', ...common, appName: appName.trim(), package: pkg.trim(), interview }
        : { root, ...common, ...(Object.keys(setParts_).length ? { parts: setParts_ } : {}) };
      const res = await api<Made>('/api/projects/new', { body });
      const r: Made = android ? { kind: 'android', ...res } : res;
      await loadProjects();
      // Anything short of "made, under git, session running" keeps the dialog open to say so; Create is never offered
      // again (the folder exists now, so it could only fail with "already exists"). A problem with the Android folder's
      // own CLAUDE.md or .gitignore is said here too.
      if (r.sessionError || !r.sessionId || r.commit === null || r.gitError || r.parentWarning || r.pointerNote) {
        setMade(r);
        if (!r.sessionId) setError(r.sessionError ?? 'The project was made, but no session started.');
        return;
      }
      await openSheet({ sessionId: r.sessionId, tmux: r.tmux, cwd: r.dir, ...(opensInterview(r) && { interview: true }) });
      onClose();
    } catch (e) { setError((e as Error).message); } finally { setBusy(false); }
  };
  /** The project is there but its session didn't start: start one in it, like New session does. */
  const startSession = async () => {
    if (!made) return;
    setBusy(true); setError('');
    try {
      const s = session();
      if (opensInterview(made)) {
        // The same interview the new app would have started with.
        const idea = androidInterviewIdea({ appName, pkg, dir: made.dir, root: aRoot ?? '' });
        const r = await api<{ tmux: string; sessionId: string }>('/api/interviews', { body: { project: made.dir, idea, model: s.model, effort: s.effort, remoteControl: s.remoteControl, snapshot: s.snapshot, ...(s.coordinator ? { coordinator: true } : {}), ...(s.account ? { account: s.account } : {}) } });
        await openSheet({ sessionId: r.sessionId, tmux: r.tmux, cwd: made.dir, interview: true });
        onClose();
        return;
      }
      const first = s.prompt.trim() || (made.kind === 'android' && aRoot ? androidStartPrompt(aRoot) : undefined);
      const r = await api<{ tmux: string; sessionId: string }>('/api/sessions', { body: { project: made.dir, ...s, prompt: first } });
      await openSheet({ sessionId: r.sessionId, tmux: r.tmux, cwd: made.dir });
      onClose();
    } catch (e) { setError((e as Error).message); } finally { setBusy(false); }
  };
  const openMade = async () => {
    if (!made?.sessionId) return;
    await openSheet({ sessionId: made.sessionId, tmux: made.tmux, cwd: made.dir, ...(opensInterview(made) && { interview: true }) });
    onClose();
  };

  return (
    <Dialog open onOpenChange={(_, d) => { if (!d.open) onClose(); }}>
      {/* Sized by the screen: vw and dvh grow with the page zoom, so each is divided by it; only the content scrolls, the buttons stay on screen. */}
      <DialogSurface style={{ maxWidth: 1500, width: 'calc(92vw / var(--cw-scale, 1))' }}>
        <DialogBody style={{ maxHeight: 'calc(100dvh / var(--cw-scale, 1) - 48px)' }} data-testid="new-project-body">
          <DialogTitle>New project</DialogTitle>
          <DialogContent style={{ display: 'grid', gridTemplateColumns: 'minmax(0, 1fr) minmax(0, 1fr)', gap: 24, paddingTop: 8, overflowY: 'auto', minHeight: 0 }}>
            {/* What happened stays in view however far the form is scrolled. */}
            {(made || error) && (
              <div style={{ gridColumn: '1 / -1', position: 'sticky', top: 0, zIndex: 1, display: 'grid', gap: 6, background: tokens.colorNeutralBackground1 }}>
                {made && (
                  <MessageBar intent={made.sessionId && made.commit !== null && !made.gitError && !made.parentWarning && !made.pointerNote ? 'success' : 'warning'} data-testid="new-project-made"><MessageBarBody>
                    Made {made.dir}{made.commit ? ` (first commit ${made.commit})` : ''}.
                    {(made.commit === null || made.gitError) && <> It isn't under git yet: {made.gitError || 'git init or the first commit failed'}.</>}
                    {/* The server doesn't say which of its two files changed (often only .gitignore), so name neither. */}
                    {made.parentCommit && <span data-testid="new-project-parent-commit"> The Android apps folder was updated for this app (commit {made.parentCommit}).</span>}
                    {made.parentWarning && <span data-testid="new-project-parent-warning"> The Android apps folder: {made.parentWarning}</span>}
                    {made.pointerNote && <span data-testid="new-project-pointer-note"> {made.pointerNote}</span>}
                    {!made.sessionId && <> Its session didn't start; change the session settings if needed and click Start the session.</>}
                  </MessageBarBody></MessageBar>
                )}
                {error && <MessageBar intent="error" data-testid="new-project-error"><MessageBarBody>{error}</MessageBarBody></MessageBar>}
              </div>
            )}
            {!tpl && !error && <Spinner size="tiny" label="Reading your main CLAUDE.md…" />}
            {tpl && <>
              <div style={{ display: 'grid', gap: 16, alignContent: 'start' }}>
                {!tpl.roots.length && (
                  <MessageBar intent="warning"><MessageBarBody>None of the project folders in Settings › Project roots exists, so there is nowhere to make it. Add one in Settings first.</MessageBarBody></MessageBar>
                )}
                {/* Once the project is made its fields are fixed: only the session settings below can still change. */}
                <fieldset disabled={!!made} style={{ border: 0, padding: 0, margin: 0, minWidth: 0, display: 'grid', gap: 16 }}>
                  {androidOn && ( // the Android app type: while Android tools is switched on
                    <Field label="Type" hint={!aRoot ? `Android app isn't available: ${androidUnavailable(aWhy)}` : android ? 'An Android phone app: Claude builds it with the Android tools, and you see the builds and install it from CodeWorks.' : undefined}>
                      <RadioGroup layout="horizontal" value={kind} onChange={(_, d) => setKind(d.value as Kind)} aria-label="Type">
                        <Radio value="plain" label="Plain project" />
                        <Radio value="android" label="Android app" disabled={!aRoot} title={!aRoot ? androidUnavailable(aWhy) : undefined} />
                      </RadioGroup>
                    </Field>
                  )}
                  {android && aRoot ? <AndroidFields root={aRoot} name={name} setName={setName} nameOk={nameOk} appName={appName} setAppName={setAppNameTyped}
                    appNameMsg={appNameMsg} pkg={pkg} setPkg={setPkg} pkgMsg={pkgMsg} interview={interview} setInterview={setInterview} />
                  : <div style={{ display: 'grid', gridTemplateColumns: 'minmax(260px, auto) minmax(0, 1fr)', gap: 8 }}>
                    <Field label="In">
                      <Dropdown value={root} selectedOptions={[root]} onOptionSelect={(_, d) => setRoot(d.optionValue ?? '')} aria-label="Project folder" style={{ minWidth: 0, width: '100%' }}>
                        {tpl.roots.map((r) => <Option key={r} value={r}>{r}</Option>)}
                      </Dropdown>
                    </Field>
                    <Field label="Folder name" validationState={name && !nameOk ? 'error' : 'none'}
                      validationMessage={name && !nameOk ? 'Letters, numbers, dots, dashes or underscores; starts with a letter or number' : root ? `Creates ${root}/${name.trim() || '<name>'} with git and a first commit` : undefined}>
                      <Input value={name} onChange={(_, d) => setName(d.value)} placeholder="e.g. partsapp" aria-label="Folder name" />
                    </Field>
                  </div>}
                  {!android && <FeatureRows rows={partRows} root={root} name={name.trim()} parts={parts} setPart={setPart} />}
                  <div style={{ display: 'grid', gap: 6 }}>
                    <Text weight="semibold">From your main CLAUDE.md <Text size={200} style={{ color: tokens.colorNeutralForeground3 }}>({tpl.main})</Text></Text>
                    <Text size={200} style={{ color: tokens.colorNeutralForeground3 }}>Your main CLAUDE.md already applies everywhere; tick a section to copy it into this project too.</Text>
                    {tpl.sections.map((s) => (
                      <Checkbox key={s.id} checked={s.required || optional.includes(s.id)} disabled={s.required} data-testid={`section-${s.id}`}
                        onChange={(_, d) => setOptional((o) => (d.checked ? [...o, s.id] : o.filter((x) => x !== s.id)))}
                        label={<span>{s.title} {s.required && <Badge size="small" appearance="tint" color="danger" icon={<LockClosed16Regular />} title={s.why}>always</Badge>}</span>} />
                    ))}
                  </div>
                  <Field label="Add to this project's CLAUDE.md (under Project notes)">
                    <div style={{ display: 'grid', gridTemplateColumns: '1fr auto', gap: 6, alignItems: 'start' }}>
                      <Textarea rows={4} value={notes} onChange={(_, d) => setNotes(d.value)} resize="vertical" placeholder="What this project is, rules for it, anything Claude should always know here" aria-label="Project notes" />
                      <MicButton sessionId="" onText={(t) => setNotes((n) => (n.trim() ? `${n.trimEnd()} ${t}` : t))} onError={setError} />
                    </div>
                  </Field>
                  <Field label="Memory entries for this project" hint="Saved where Claude Code keeps this folder's memory.">
                    <MemoryDrafts items={memories} onChange={setMemories} sessionId="" onError={setError} />
                  </Field>
                </fieldset>
                <div style={{ display: 'grid', gap: 8, paddingTop: 8, borderTop: `1px solid ${tokens.colorNeutralStroke2}` }}>
                  <Text weight="semibold">Then start a session in it</Text>
                  {/* Another model turns Coordinator off rather than being greyed out. */}
                  <RadioGroup layout="horizontal" value={model} onChange={(_, d) => { setModel(d.value); if (d.value !== 'opus') setCoordinator(false); }} aria-label="Model">
                    {['opus', 'sonnet', 'haiku'].map((m) => <Radio key={m} value={m} label={m[0].toUpperCase() + m.slice(1)} />)}
                  </RadioGroup>
                  {coordinator && <Text size={200} style={{ color: tokens.colorNeutralForeground3 }} data-testid="np-model-note">{COORDINATOR_MODEL_NOTE}</Text>}
                  {interviewRetry ? <Text size={200} style={{ color: tokens.colorNeutralForeground3 }} data-testid="interview-retry-mode">Started again from here, the interview runs in Accept file edits (it writes the spec), whatever was picked before; change the mode in the session once it's running.</Text>
                    : <RadioGroup layout="horizontal" value={mode} onChange={(_, d) => setMode(d.value)} aria-label="How much should Claude ask you">
                      {MODES.map((m) => <Radio key={m.id} value={m.id} label={m.label} />)}
                    </RadioGroup>}
                  {usesPrompt ? <Textarea rows={2} value={prompt} onChange={(_, d) => setPrompt(d.value)} aria-label="First message"
                    placeholder={android ? 'What should Claude start on? (optional; left empty, Claude sets up the starter app, builds it and tells you where to see it)' : 'What should Claude start on? (optional)'} />
                    : <Text size={200} style={{ color: tokens.colorNeutralForeground3 }} data-testid="interview-first">The session starts with the interview, so there's no first message to type.</Text>}
                  {accounts.length > 1 && (
                    <Field label="Claude account" hint="Which of your Claude accounts this session uses up. The conversation, rules and memory are the same on both.">
                      <RadioGroup layout="horizontal" value={account} onChange={(_, d) => setAccount(d.value as '1' | '2')} data-testid="np-account">
                        {accounts.map((a) => <Radio key={a.id} value={a.id} disabled={!a.loggedIn} label={a.loggedIn ? a.name : `${a.name} · not signed in`} />)}
                      </RadioGroup>
                    </Field>
                  )}
                  {!IS_CLEAN && <Checkbox checked={snapshot} onChange={(_, d) => setSnapshot(!!d.checked)} label={`Take a snapshot at start (covers system files, not ${PROFILE.snapshotLeavesOut})`} />}
                  <CoordinatorBox checked={coordinator} testId="np-coordinator" interview={android && interview} onChange={(on) => { setCoordinator(on); if (on) setModel('opus'); }} />
                </div>
              </div>
              <div style={{ display: 'grid', gridTemplateRows: android ? 'auto auto auto' : partsSet ? 'auto auto 1fr' : 'auto 1fr', gap: 6, minHeight: 0, alignContent: 'start' }}>
                <Text weight="semibold">{android ? "This app's CLAUDE.md as it will be written" : 'CLAUDE.md as it will be written'}</Text>
                {partsSet && (
                  <Text size={200} style={{ color: tokens.colorNeutralForeground3 }} data-testid="np-parts-note">An option picked on the left may add to this or replace it (the sections you ticked are kept); its row says what it adds.</Text>
                )}
                <pre data-testid="claude-md-preview" style={{ ...PRE, maxHeight: android ? 'calc(44dvh / var(--cw-scale, 1))' : 'calc(68dvh / var(--cw-scale, 1))' }}>{preview}</pre>
                {android && aRoot && tpl.android && <AndroidInstructions root={aRoot} info={tpl.android} />}
              </div>
            </>}
          </DialogContent>
          <DialogActions>
            {!made && blocker && <Text size={200} style={{ color: tokens.colorNeutralForeground3, alignSelf: 'center' }} data-testid="create-blocker">{blocker}</Text>}
            <Button appearance="secondary" onClick={onClose}>{made ? 'Close' : 'Cancel'}</Button>
            {made?.sessionId ? <Button appearance="primary" onClick={() => void openMade()}>Open the session</Button>
              : made ? <Button appearance="primary" disabled={busy} onClick={() => void startSession()}>{busy ? 'Starting…' : 'Start the session'}</Button>
                : <Button appearance="primary" disabled={!canCreate || busy} onClick={() => void create()}>{busy ? 'Creating…' : 'Create and start'}</Button>}
          </DialogActions>
        </DialogBody>
      </DialogSurface>
    </Dialog>
  );
}

const PRE = { margin: 0, padding: 12, borderRadius: 8, background: tokens.colorNeutralBackground3, fontFamily: tokens.fontFamilyMonospace, fontSize: 12, whiteSpace: 'pre-wrap', overflow: 'auto' } as const;

/** Android app: where it goes (the Android apps folder, no picker), its name on the phone, its package id, the interview. */
function AndroidFields(p: {
  root: string; name: string; setName: (v: string) => void; nameOk: boolean; appName: string; setAppName: (v: string) => void; appNameMsg: string;
  pkg: string; setPkg: (v: string) => void; pkgMsg: string; interview: boolean; setInterview: (v: boolean) => void;
}) {
  const appNameErr = p.appName || p.name.trim() ? p.appNameMsg : '';
  return (
    <div style={{ display: 'grid', gap: 12 }} data-testid="android-fields">
      <div style={{ display: 'grid', gridTemplateColumns: 'minmax(260px, auto) minmax(0, 1fr)', gap: 8 }}>
        <Field label="Folder name" validationState={p.name && !p.nameOk ? 'error' : 'none'}
          validationMessage={p.name && !p.nameOk ? 'Letters, numbers, dots, dashes or underscores; starts with a letter or number' : undefined}>
          <Input value={p.name} onChange={(_, d) => p.setName(d.value)} placeholder="e.g. partsapp" aria-label="Folder name" />
        </Field>
        <Field label="Where" hint="Every Android app gets its own folder here, with its own git history.">
          <Text data-testid="android-where" style={{ fontFamily: tokens.fontFamilyMonospace, paddingTop: 6, overflowWrap: 'anywhere' }}>{p.root}/{p.name.trim() || '<name>'}</Text>
        </Field>
      </div>
      <div style={{ display: 'grid', gridTemplateColumns: 'minmax(0, 1fr) minmax(0, 1fr)', gap: 8 }}>
        {/* Nothing to judge until a folder name or an app name is typed (the app name fills in from the folder name). */}
        <Field label="App name" validationState={appNameErr ? 'error' : 'none'}
          validationMessage={appNameErr || 'Shown under the app icon on the phone. Filled in from the folder name; change it if you like.'}>
          <Input value={p.appName} onChange={(_, d) => p.setAppName(d.value)} placeholder="e.g. Parts App" aria-label="App name" />
        </Field>
        <Field label="Package id" validationState={p.pkg && p.pkgMsg ? 'error' : 'none'}
          validationMessage={p.pkg && p.pkgMsg ? p.pkgMsg : "The app's permanent id on Google Play, written like a web address backwards: com.yourname.appname. It can't be changed once the app is published."}>
          <Input value={p.pkg} onChange={(_, d) => p.setPkg(d.value)} placeholder="e.g. com.yourname.partsapp" aria-label="Package id" spellCheck={false} autoCapitalize="off" />
        </Field>
      </div>
      <Checkbox checked={p.interview} onChange={(_, d) => p.setInterview(!!d.checked)} label="Start with an interview about the app" />
      <Text size={200} style={{ color: tokens.colorNeutralForeground3, marginTop: -8 }}>
        {p.interview ? 'Claude asks what the app should do, then writes the spec and the plan. When you say go, it sets up the starter app and builds it.'
          : 'No interview: Claude sets up the starter app and builds it right away, or starts on what you type below.'}
      </Text>
    </div>
  );
}

/** The Android instructions every app here gets from the Android apps folder's CLAUDE.md, and what will happen to that file. */
function AndroidInstructions({ root, info }: { root: string; info: AndroidInfo }) {
  const note = rootClaudeMdNote(info.rootClaudeMd, root);
  const warn = info.rootClaudeMd === 'unusable' || info.rootClaudeMd === 'outdated';
  return (
    <div style={{ display: 'grid', gap: 6 }}>
      {note && <Text size={200} data-testid="android-root-note" style={{ color: warn ? tokens.colorPaletteMarigoldForeground1 : tokens.colorNeutralForeground3 }}>{note}</Text>}
      <details data-testid="android-instructions">
        <summary style={{ cursor: 'pointer', fontWeight: 600 }}>Android instructions (in {root}/CLAUDE.md, for every app)</summary>
        <Text size={200} style={{ display: 'block', color: tokens.colorNeutralForeground3, margin: '6px 0' }}>Claude Code reads every parent folder's CLAUDE.md, so each app here follows these: the Google Play minimum, {IS_CLEAN ? 'building and filing each build in the drop folder' : 'building with cw-android-build'}, testing and signing.</Text>
        <pre data-testid="android-template-preview" style={{ ...PRE, maxHeight: 'calc(44dvh / var(--cw-scale, 1))' }}>{info.template}</pre>
      </details>
    </div>
  );
}
