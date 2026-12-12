import { Suspense, useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import {
  Dialog, DialogSurface, DialogBody, DialogTitle, DialogContent, DialogActions, Button, Field, Dropdown, Option, OptionGroup,
  Textarea, Checkbox, Input, RadioGroup, Radio, MessageBar, MessageBarBody, Text, tokens,
} from '@fluentui/react-components';
import { FolderOpen20Regular } from '@fluentui/react-icons';
import { useAccountChoice, useAccounts } from './AccountTag';
import { COORDINATOR_MODEL_NOTE, CoordinatorBox, coordinatorDefault } from './CoordinatorBox';
import { api } from '../../lib/api';
import { useApp } from '../../store/app';
import type { BoxBrief, RecentFolder, SessionView } from '../../lib/types';
import { lazyPage } from '../../lib/lazyPage';
import { carrySettings, openSheet } from './actions';
import { carriedOnNote, fileName, type CarriedOn } from './handoff';
import { HandoffText } from './HandoffPicker';
import { BROWSE, defaultFolder, folderKind, folderOptions, kindLine, projectOfCwd, recentOf } from './folderBrowser';
import { boxProjectsOf, readyBoxes, type BoxProject, type BoxStatusBrief } from './boxes';
import { FolderMatesNotice, useFolderMates } from './FolderMates';
import { BOX } from '../../lib/box';
import { IS_CLEAN, PROFILE } from '../../profile';
import { useFeatureOn } from '../../features/state';
import { SlotBoundary, useSlotEntries } from '../../features/Slot';
import type { NewSessionFill } from '../../features/types';
import { FixTmux, isTmuxStuck } from './FixTmux';
import { StartLinkBanner, type StartLinkOpen } from '../../features/start-links/StartLinkBanner';

const FolderBrowserDialog = lazyPage(() => import('./FolderBrowser'));

const MODELS = [
  { id: 'opus', label: 'Opus', hint: 'Most capable' },
  { id: 'sonnet', label: 'Sonnet', hint: 'Fast and strong' },
  { id: 'haiku', label: 'Haiku', hint: 'Quickest' },
];
const EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max'];
const MODES = [
  { id: 'manual', label: 'Ask me first', hint: 'Claude asks before edits and commands.' },
  { id: 'acceptEdits', label: 'Accept file edits', hint: 'Edits go through; commands still ask.' },
  { id: 'auto', label: 'Auto', hint: 'Routine actions are approved automatically.' },
  { id: 'plan', label: 'Plan only', hint: 'Researches and plans; changes nothing.' },
  { id: 'bypassPermissions', label: 'Bypass', hint: 'No permission questions at all. Only for trusted work on this sandbox.' },
];
/** Where: this server itself ("local" is never a box id: remote/boxes.ts refuses it). */
const HERE = 'local';

/**
 * The rows features add above Start (slot newSession.row). Each row gets its own value and setter, so it is drawn here and
 * not by <Slot>, which hands every entry the same props; the value goes to the start as `parts[<feature id>]`. A row's
 * `setValue` is the same function on every render (a row may call it in an effect), and setting the value it already has
 * changes nothing.
 */
function FeatureRows({ rows, project, folder, parts, setPart, fill, coordinator, boxes }: { rows: ReturnType<typeof useSlotEntries<'newSession.row'>>; project: string | null; folder: string | null; parts: Record<string, unknown>; setPart: (feature: string, value: unknown) => void; fill: (f: NewSessionFill | null) => void; coordinator: boolean; boxes: NewSessionFill }) {
  const setters = useRef(new Map<string, (v: unknown) => void>());
  const setterFor = (id: string) => {
    let f = setters.current.get(id);
    if (!f) { f = (v) => setPart(id, v); setters.current.set(id, f); }
    return f;
  };
  return <>{rows.map((e) => (
    <div key={e.key} role="group" aria-label={`${e.label}, from ${e.title}`} data-slot="newSession.row" data-feature={e.feature}>
      <SlotBoundary title={e.title}><e.render project={project} folder={folder} value={parts[e.feature]} setValue={setterFor(e.feature)} fill={fill} coordinator={coordinator} boxes={boxes} /></SlotBoundary>
    </div>
  ))}</>;
}

/**
 * New session: a session in a project, or in any folder the owner picks with Browse… (the whole computer,
 * minus folders that hold logins or keys). A folder inside a project starts an ordinary project session; any other
 * folder starts a folder session, whose project windows stay closed. `initialProject` is the older name of
 * `initialFolder` (what Home's project rows pass).
 *
 * Where: with boxes in Settings › Other boxes, the session can also run on one that
 * is prepared and connected. A box offers only its projects (GET /api/boxes/:id/projects): folder sessions, Browse… and
 * Interview aren't ported to boxes yet. With no boxes in Settings nothing here asks about boxes or looks any different.
 *
 * From a handoff (Home › From handoff, or the Conversation window's "Start the new session"): `handoff` is the file, which
 * Show reads here; `fromSession` is the session that wrote it, when CodeWorks knows it. Its model, mode, effort and
 * Remote Control are filled in, and once the new session has started its open Ask AI questions and Up next jobs move
 * across. Such a session always starts on this server, so Where isn't offered: the handoff file and the old session's lists
 * are here, and a session on another box could take over neither.
 */
export default function NewSessionDialog({ onClose, initialFolder, initialProject, initialPrompt, initialMode, fromLink, handoff, fromSession, fromLabel }: {
  onClose: () => void; initialFolder?: string; initialProject?: string; initialPrompt?: string; initialMode?: string; fromLink?: StartLinkOpen; handoff?: string; fromSession?: SessionView; fromLabel?: string;
}) {
  const projects = useApp((s) => s.projects);
  const loadProjects = useApp((s) => s.loadProjects);
  const [folder, setFolder] = useState(initialFolder ?? initialProject ?? '');
  /** Folders sessions were started in, newest first; null until the server has said. */
  const [recent, setRecent] = useState<RecentFolder[] | null>(null);
  /** The last folder picked with Browse…: it keeps its own option while it isn't listed otherwise. */
  const [picked, setPicked] = useState('');
  const [browsing, setBrowsing] = useState(false);
  const folderRef = useRef<HTMLButtonElement>(null);
  const browseRef = useRef<HTMLButtonElement>(null);
  /** The control that opened the folder browser: the focus goes back to it when the browser closes. */
  const opener = useRef<HTMLElement | null>(null);
  const openBrowser = (from: HTMLElement | null) => { opener.current = from; setBrowsing(true); };
  // When the folder browser closes, its focused button goes with it and the focus would fall to the page behind (where
  // one-key shortcuts act). A layout effect, so the focus is back before Tabster's own restore could pick a page button.
  useLayoutEffect(() => {
    if (!browsing && opener.current) { opener.current.focus(); opener.current = null; }
  }, [browsing]);
  const defaults = useApp.getState().settings;
  // A session carrying on from a handoff starts the way the one before it ran.
  const [carried] = useState(() => (fromSession ? carrySettings(fromSession, defaults) : null));
  // Coordinator: an Opus coordinator the owner talks to, with an Opus main coder in the
  // background. A handoff carries on the way the session before ran; otherwise Settings' default ticks it.
  // ('settings': the old session has no record of either kind, so the Settings default decides, actions.ts coordinatorOf.)
  const carriedCoord = carried ? carried.coordinator === true || (carried.coordinator === 'settings' && coordinatorDefault(defaults)) : coordinatorDefault(defaults);
  const [coordinator, setCoordinator] = useState(carriedCoord);
  /** He ticked or unticked the box himself: choosing another box no longer changes it. */
  const coordTouched = useRef(false);
  const [model, setModel] = useState((carriedCoord ? 'opus' : carried?.model ?? defaults?.defaultModel) ?? 'opus');
  const [mode, setMode] = useState(carried?.permissionMode ?? initialMode ?? defaults?.defaultMode ?? 'auto');
  const [effort, setEffort] = useState(carried?.effort ?? defaults?.defaultEffort ?? 'high');
  const [prompt, setPrompt] = useState(initialPrompt ?? ''); // Home › From handoff fills it in
  const [snapshot, setSnapshot] = useState(!IS_CLEAN); // a system snapshot (snap) is home only
  // The Claude account on this server (Main or claude2): a handoff carries on on the account the session before ran on.
  const accounts = useAccounts();
  const [account, setAccount] = useAccountChoice(accounts, fromSession?.account);
  const [name, setName] = useState('');
  const [remote, setRemote] = useState(() => carried?.remoteControl ?? useApp.getState().settings?.remoteControl === true);
  const [showHandoff, setShowHandoff] = useState(false);
  /** How many of the old session's Ask AI questions are still waiting (they move across); null until known. */
  const [openAsks, setOpenAsks] = useState<number | null>(null);
  const [allowBypass, setAllowBypass] = useState(() => useApp.getState().settings?.allowBypass !== false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  /** The start failed because tmux refused it (stuck shutting down): the Fix tmux button shows under the error. */
  const [tmuxStuck, setTmuxStuck] = useState(false);
  // What features' rows (slot newSession.row) set, by feature id: goes to the start as `parts`, only when something was set.
  const [parts, setParts] = useState<Record<string, unknown>>({});
  const setPart = useCallback((id: string, v: unknown) => setParts((p) => (Object.is(p[id], v) ? p : { ...p, [id]: v })), []);
  const partRows = useSlotEntries('newSession.row');
  /** The start link's banner stays until the person clears it. */
  const [link, setLink] = useState(fromLink ?? null);
  const boxes: NewSessionFill = { model, mode, effort, prompt, name };
  // Rows with an order below 0 sit at the top (after the folder), the rest above Start.
  const topRows = partRows.filter((e) => (e.order ?? 100) < 0);
  const bottomRows = partRows.filter((e) => (e.order ?? 100) >= 0);
  // What a row may fill in (a Role): first values for the boxes below, all still editable. Never Bypass; with Coordinator ticked the
  // model stays Opus. Stable (reads the ticked state through a ref), so a row may call it from an effect.
  const coordinatorRef = useRef(coordinator);
  coordinatorRef.current = coordinator;
  // The boxes as they are now, and what the last fill replaced, so fill(null) can put back the boxes still holding that fill's values.
  const nowRef = useRef({ model, mode, effort, prompt, name });
  nowRef.current = { model, mode, effort, prompt, name };
  const filled = useRef<{ prior: Partial<Record<keyof NewSessionFill, string>>; applied: Partial<Record<keyof NewSessionFill, string>> } | null>(null);
  const setters: Record<keyof NewSessionFill, (v: string) => void> = { model: setModel, mode: setMode, effort: setEffort, prompt: setPrompt, name: setName };
  const fill = useCallback((f: NewSessionFill | null) => {
    const cur = nowRef.current;
    if (f === null) {
      const was = filled.current; filled.current = null;
      if (!was) return;
      for (const k of Object.keys(was.applied) as Array<keyof NewSessionFill>) if (cur[k] === was.applied[k] && was.prior[k] !== undefined) setters[k](was.prior[k]!);
      return;
    }
    const want: NewSessionFill = {};
    if (f.model && MODELS.some((m) => m.id === f.model) && !coordinatorRef.current) want.model = f.model;
    if (f.mode && f.mode !== 'bypassPermissions' && MODES.some((m) => m.id === f.mode)) want.mode = f.mode;
    if (f.effort && EFFORTS.includes(f.effort)) want.effort = f.effort;
    if (typeof f.name === 'string') want.name = f.name.slice(0, 60);
    if (typeof f.prompt === 'string') {
      // A first message the person typed is not replaced without asking (one this fill put there is).
      const mine = filled.current?.applied.prompt;
      if (cur.prompt.trim() && cur.prompt !== mine && !window.confirm('Replace the first message you typed with the one from this role?')) { /* keep it */ } else want.prompt = f.prompt;
    }
    const prior = { ...(filled.current?.prior ?? {}) };
    for (const k of Object.keys(want) as Array<keyof NewSessionFill>) { if (prior[k] === undefined || cur[k] !== filled.current?.applied[k]) prior[k] = cur[k]; setters[k](want[k]!); }
    filled.current = { prior, applied: { ...(filled.current?.applied ?? {}), ...want } };
  }, []);
  /** Boxes in Settings; only when there are some does this dialog ask the server which of them can take a session. */
  const boxesOn = useFeatureOn('remote-boxes'); // Settings › Features › Other boxes
  const hasBoxesSaved = useApp((s) => (s.settings?.boxes?.length ?? 0) > 0);
  const hasBoxes = boxesOn && hasBoxesSaved;
  /** Carrying on from a handoff: this server only (see above), so the boxes aren't even asked for. */
  const handoffHere = !!(handoff || fromSession);
  const offerBoxes = hasBoxes && !handoffHere;
  const [ready, setReady] = useState<BoxBrief[]>([]);
  const [where, setWhere] = useState(HERE);
  /** The chosen box's projects (null while they load), and the project picked there (its path on the box). */
  const [boxProjects, setBoxProjects] = useState<BoxProject[] | null>(null);
  const [boxProject, setBoxProject] = useState('');
  const [boxError, setBoxError] = useState('');

  useEffect(() => { void loadProjects(); }, [loadProjects]);
  useEffect(() => {
    if (!fromSession || fromSession.host) return;
    let live = true;
    api<{ list: Array<{ status: string }> | null }>(`/api/sessions/${encodeURIComponent(fromSession.id)}/ask-claude`)
      .then((r) => { if (live) setOpenAsks((r?.list ?? []).filter((q) => q.status === 'open' || q.status === 'helper').length); })
      .catch(() => undefined);
    return () => { live = false; };
  }, [fromSession?.id, fromSession?.host]);
  useEffect(() => {
    if (!offerBoxes) { setReady([]); return; }
    let live = true;
    Promise.all([api<{ boxes?: BoxBrief[] }>('/api/boxes'), api<{ boxes?: BoxStatusBrief[] }>('/api/boxes/status')])
      .then(([b, st]) => { if (live) setReady(readyBoxes(b?.boxes, st?.boxes)); })
      .catch(() => { if (live) setReady([]); });
    return () => { live = false; };
  }, [offerBoxes]);
  // A box's projects are listed on the box itself (over SSH), each time it is picked.
  useEffect(() => {
    setBoxProjects(null); setBoxProject(''); setBoxError('');
    if (where === HERE) return;
    let live = true;
    api<unknown>(`/api/boxes/${encodeURIComponent(where)}/projects`)
      .then((r) => { if (!live) return; const list = boxProjectsOf(r); setBoxProjects(list); setBoxProject(list[0]?.path ?? ''); })
      .catch((e) => { if (live) { setBoxProjects([]); setBoxError((e as Error).message || "Couldn't list that box's projects."); } });
    return () => { live = false; };
  }, [where]);
  /** The chosen box, or undefined for this server (or a box that dropped off the ready list: then nothing starts). */
  const box = where === HERE ? undefined : ready.find((b) => b.id === where);
  // Another box: Coordinator starts unticked there (its Claude Code may be too old for one, and the default is for this
  // server's sessions); ticking it there is still his choice. Back here, the default again, unless he set the box himself.
  useEffect(() => {
    if (coordTouched.current) return;
    const on = where === HERE ? carriedCoord : false;
    setCoordinator(on);
    if (on) setModel('opus');
  }, [where, carriedCoord]);
  useEffect(() => {
    let live = true;
    api<unknown>('/api/folders/recent').then((r) => { if (live) setRecent(recentOf(r)); }).catch(() => { if (live) setRecent([]); });
    return () => { live = false; };
  }, []);
  // Not opened for a folder: the newest recent folder, else the first project (once the recent list is known).
  useEffect(() => { if (!folder && recent !== null) { const d = defaultFolder(recent, projects); if (d) setFolder(d); } }, [folder, recent, projects]);

  const start = async () => {
    if (where !== HERE && !box) return;
    setBusy(true); setError(''); setTmuxStuck(false);
    try {
      const options = { model, permissionMode: mode, prompt: prompt.trim() || undefined, name: name.trim() || undefined, remoteControl: remote, ...(coordinator ? { coordinator: true } : {}), allowBypass: allowBypass || mode === 'bypassPermissions', effort };
      // On a box the project is its path there, checked on the box by the server; a box without snap takes no snapshot.
      const body = box ? { box: box.id, project: boxProject, snapshot: box.hasSnap === true && snapshot, ...options } : { project: folder, snapshot, ...(accounts.length > 1 ? { account } : {}), ...options };
      // Only what the rows drawn now set: a feature turned off meanwhile sends nothing.
      const drawn = new Set(partRows.map((e) => e.feature));
      const setParts_ = Object.fromEntries(Object.entries(parts).filter(([id, v]) => v !== undefined && drawn.has(id)));
      const r = await api<{ tmux: string; sessionId: string }>('/api/sessions', { body: Object.keys(setParts_).length ? { ...body, parts: setParts_ } : body });
      if (fromSession) await carryOn(fromSession, r.sessionId);
      await openSheet({ sessionId: r.sessionId, tmux: r.tmux, cwd: box ? boxProject : folder });
      onClose();
    } catch (e) { setError((e as Error).message); setTmuxStuck(!box && isTmuxStuck(e)); } finally { setBusy(false); }
  };
  /**
   * The new session runs: Home offers End for the old one, and the old one's open Ask AI questions and its Up next
   * jobs still to go move to it. Any that stayed behind are named in one note, with why (handoff.ts carriedOnNote).
   */
  const carryOn = async (old: SessionView, to: string) => {
    try {
      const note = carriedOnNote(await api<CarriedOn>(`/api/sessions/${encodeURIComponent(old.id)}/handoff/continued`, { body: { to } }));
      if (note) window.alert(note);
    } catch (e) {
      window.alert(`The new session started, but CodeWorks couldn't link it to the old one, so its Ask AI questions and Up next jobs stayed there: ${(e as Error).message}`);
    }
  };
  const selected = projects.find((p) => p.path === folder);
  const opts = folderOptions(projects, recent ?? [], [picked, folder]);
  const kind = folder ? folderKind(projects, folder) : null;
  // A recent folder that can't be used any more says why (the server refuses it anyway).
  const stale = kind?.kind === 'folder' ? recent?.find((r) => r.path === folder && r.pickable === false) : undefined;
  // Other sessions already running where this one would start (a box's sessions only count on that box).
  const mates = useFolderMates(where === HERE ? folder : box ? boxProject : '', where === HERE ? '' : where);

  return (
    <Dialog open onOpenChange={(_, d) => { if (!d.open) onClose(); }}>
      <DialogSurface style={{ maxWidth: 860 }}>
        {/* Capped by the zoomed screen ("dvh" ignores the page zoom): only the content scrolls, the buttons stay on screen. */}
        <DialogBody style={{ maxHeight: 'calc(100dvh / var(--cw-scale, 1) - 48px)' }} data-testid="new-session-body">
          <DialogTitle>Start a new Claude session</DialogTitle>
          <DialogContent style={{ display: 'grid', gap: 18, paddingTop: 8, overflowY: 'auto', minHeight: 0 }}>
            {link && (
              <StartLinkBanner link={link} onClear={() => {
                // Clear it: the message goes (if it is still the link's), the mode goes back to the person's default, and the banner goes.
                setPrompt((p) => (p === link.prompt ? '' : p)); setMode((m) => (m === link.mode ? (defaults?.defaultMode ?? 'auto') : m)); setLink(null);
              }} />
            )}
            {handoff && (
              <div data-testid="ns-from-handoff" style={{ display: 'grid', gap: 6, padding: '8px 10px', borderRadius: 8, borderLeft: '4px solid #7c3aed', background: tokens.colorNeutralBackground2 }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                  <Text style={{ flex: 1, minWidth: 0 }}>Carries on from the handoff <b>{fileName(handoff)}</b></Text>
                  <Button size="small" aria-expanded={showHandoff} data-testid="ns-handoff-show" onClick={() => setShowHandoff((v) => !v)}>{showHandoff ? 'Hide' : 'Show'}</Button>
                </div>
                {fromSession && (
                  <Text size={200} data-testid="ns-from-session" style={{ color: tokens.colorNeutralForeground3 }}>
                    Filled in from {fromLabel ?? fromSession.name ?? fromSession.project}: its model, mode, effort and Remote Control.
                    {openAsks ? ` Its ${openAsks === 1 ? 'open Ask AI question moves' : `${openAsks} open Ask AI questions move`} to the new session when it starts.` : ''}
                  </Text>
                )}
                {hasBoxes && (
                  <Text size={200} data-testid="ns-handoff-here" style={{ color: tokens.colorNeutralForeground3 }}>
                    It starts on {BOX}: the handoff file and the old session's Ask AI questions and Up next jobs are here, and a session on another box couldn't take them over.
                  </Text>
                )}
                {showHandoff && <HandoffText path={handoff} />}
              </div>
            )}
            {ready.length > 0 && (
              <Field label="Where">
                <RadioGroup layout="horizontal" value={where} onChange={(_, d) => setWhere(d.value)} data-testid="ns-where">
                  <Radio value={HERE} label={BOX} />
                  {ready.map((b) => <Radio key={b.id} value={b.id} label={b.label || b.id} />)}
                </RadioGroup>
              </Field>
            )}
            {where !== HERE ? (
              <div style={{ display: 'grid', gap: 6 }}>
                <Field label={`Project on ${box?.label || where}`}>
                  <Dropdown aria-label="Project on the box" data-testid="ns-box-project" disabled={!boxProjects?.length}
                    value={boxProjects?.find((p) => p.path === boxProject)?.name ?? ''} selectedOptions={boxProject ? [boxProject] : []}
                    placeholder={boxProjects === null ? 'Listing its projects…' : 'No projects'} onOptionSelect={(_, d) => { if (d.optionValue) setBoxProject(d.optionValue); }}>
                    {(boxProjects ?? []).map((p) => <Option key={p.path} value={p.path} text={p.name}>{p.name}<Text size={200} style={{ marginLeft: 8, opacity: .6 }}>{p.path}</Text></Option>)}
                  </Dropdown>
                </Field>
                {boxError ? <Text size={200} data-testid="ns-box-error" style={{ color: tokens.colorPaletteRedForeground1 }}>{boxError}</Text>
                  : boxProjects?.length === 0 && <Text size={200} data-testid="ns-box-empty" style={{ color: tokens.colorPaletteRedForeground1 }}>No projects were found in that box's project folders (Settings › Other boxes).</Text>}
                <Text size={200} data-testid="ns-box-only-projects" style={{ color: tokens.colorNeutralForeground3 }}>On another box a session starts in one of its projects: folder sessions, Browse… and Interview me aren't available there yet.</Text>
              </div>
            ) : (
              <div style={{ display: 'grid', gap: 6 }}>
                <div style={{ display: 'grid', gridTemplateColumns: 'minmax(0, 1fr) auto', gap: 8, alignItems: 'end' }}>
                  <Field label="Folder">
                    <Dropdown ref={folderRef} aria-label="Folder" data-testid="ns-folder" value={selected?.name ?? folder} selectedOptions={[folder]} style={{ minWidth: 0, width: '100%' }}
                      placeholder="Pick a project or a folder"
                      onOptionSelect={(_, d) => {
                        // "Browse…" opens the folder browser; the box keeps its folder until one is picked there.
                        if (d.optionValue === BROWSE) { openBrowser(folderRef.current); return; }
                        if (d.optionValue) setFolder(d.optionValue);
                      }}>
                      {projects.length > 0 && (
                        <OptionGroup label="Projects">
                          {projects.map((p) => <Option key={p.path} value={p.path} text={p.name}>{p.name}<Text size={200} style={{ marginLeft: 8, opacity: .6 }}>{p.path}</Text></Option>)}
                        </OptionGroup>
                      )}
                      {opts.recent.length > 0 && (
                        <OptionGroup label="Recent folders">
                          {opts.recent.map((r) => <Option key={r.path} value={r.path} text={r.path}>{r.path}</Option>)}
                        </OptionGroup>
                      )}
                      {opts.others.map((p) => <Option key={p} value={p} text={p}>{p}</Option>)}
                      <Option value={BROWSE} text="Browse…" data-testid="ns-folder-browse-option">Browse…</Option>
                    </Dropdown>
                  </Field>
                  <Button ref={browseRef} icon={<FolderOpen20Regular />} data-testid="ns-browse" onClick={() => openBrowser(browseRef.current)}>Browse…</Button>
                </div>
                <Text size={200} data-testid="ns-folder-kind" style={{ color: tokens.colorNeutralForeground3 }}>{kind ? kindLine(kind) : 'Pick a project, a recent folder, or Browse… for any folder.'}</Text>
                {stale && <Text size={200} data-testid="ns-folder-why" style={{ color: tokens.colorPaletteRedForeground1 }}>{stale.pickWhy || "A session can't be started in this folder any more."}</Text>}
              </div>
            )}
            <FolderMatesNotice mates={mates} />
            {/* Top rows read files on this server, so on another box they aren't offered (a later step). */}
            <FeatureRows rows={box ? [] : topRows} project={box ? null : projectOfCwd(projects, folder)?.path ?? null} folder={(box ? boxProject : folder) || null} parts={parts} setPart={setPart} fill={fill} coordinator={coordinator} boxes={boxes} />
            <Field label="Name (shown on its worksheet tab, optional)">
              <Input value={name} onChange={(_, d) => setName(d.value)} placeholder="e.g. Invoice fix" maxLength={60} />
            </Field>
            <Field label="Model" hint={coordinator ? <span data-testid="ns-model-note">{COORDINATOR_MODEL_NOTE}</span> : undefined}>
              {/* Another model turns Coordinator off rather than being greyed out. */}
              <RadioGroup layout="horizontal" value={model} data-testid="ns-model" onChange={(_, d) => { setModel(d.value); if (d.value !== 'opus') { coordTouched.current = true; setCoordinator(false); } }}>
                {MODELS.map((m) => <Radio key={m.id} value={m.id} label={`${m.label} · ${m.hint}`} />)}
              </RadioGroup>
            </Field>
            {!box && accounts.length > 1 && (
              <Field label="Claude account" hint="Which of your Claude accounts this session uses up. The conversation, rules and memory are the same on both.">
                <RadioGroup layout="horizontal" value={account} onChange={(_, d) => setAccount(d.value as '1' | '2')} data-testid="ns-account">
                  {accounts.map((a) => <Radio key={a.id} value={a.id} disabled={!a.loggedIn} label={a.loggedIn ? a.name : `${a.name} · not signed in`} />)}
                </RadioGroup>
              </Field>
            )}
            <Field label="How much should Claude ask you?" hint={MODES.find((m) => m.id === mode)?.hint}>
              <RadioGroup layout="horizontal" value={mode} onChange={(_, d) => setMode(d.value)}>
                {MODES.map((m) => <Radio key={m.id} value={m.id} label={m.label} />)}
              </RadioGroup>
            </Field>
            <Field label="Effort" hint="How hard Claude thinks before answering. Higher is slower and uses more of your limits.">
              <RadioGroup layout="horizontal" value={effort} onChange={(_, d) => setEffort(d.value)}>
                {EFFORTS.map((e) => <Radio key={e} value={e} label={e === 'xhigh' ? 'Extra high' : e[0].toUpperCase() + e.slice(1)} />)}
              </RadioGroup>
            </Field>
            <Field label="What should Claude work on? (optional)">
              <Textarea rows={4} value={prompt} onChange={(_, d) => setPrompt(d.value)} placeholder="Describe the task…" resize="vertical" />
            </Field>
            {where === HERE ? (IS_CLEAN ? null : ( // a system snapshot here (snap) is home only
              <Checkbox checked={snapshot} onChange={(_, d) => setSnapshot(!!d.checked)}
                label={snapshot ? `Take a snapshot at start (${PROFILE.snapshotSize}; covers system files, not ${PROFILE.snapshotLeavesOut})` : `Skip the snapshot (Claude will ask before touching anything outside ${PROFILE.snapshotLeavesOut})`} />
            )) : box?.hasSnap && (
              <Checkbox checked={snapshot} onChange={(_, d) => setSnapshot(!!d.checked)} data-testid="ns-box-snapshot"
                label={snapshot ? `Take a snapshot on ${box.label || box.id} at start (its snap command)` : `Skip the snapshot on ${box.label || box.id}`} />
            )}
            <Checkbox checked={remote} onChange={(_, d) => setRemote(!!d.checked)} label="Remote Control: also reachable from the Claude app on your phone / claude.ai" />
            <CoordinatorBox checked={coordinator} testId="ns-coordinator" onChange={(on) => { coordTouched.current = true; setCoordinator(on); if (on) setModel('opus'); }} />
            <Checkbox checked={allowBypass || mode === 'bypassPermissions'} disabled={mode === 'bypassPermissions'} onChange={(_, d) => setAllowBypass(!!d.checked)}
              label="Allow Bypass mode: lets you switch this session to Bypass later from the Mode menu (it still starts in the mode above)" />
            <FeatureRows rows={bottomRows} project={box ? null : projectOfCwd(projects, folder)?.path ?? null} folder={(box ? boxProject : folder) || null} parts={parts} setPart={setPart} fill={fill} coordinator={coordinator} boxes={boxes} />
            {error && <MessageBar intent="error" data-testid="ns-error"><MessageBarBody>{error}</MessageBarBody></MessageBar>}
            {error && tmuxStuck && <FixTmux />}
            {/* Inside this dialog, so it opens as a nested dialog (Esc closes only the folder browser). */}
            {browsing && (
              <Suspense fallback={null}>
                <FolderBrowserDialog start={folder || undefined} onClose={() => setBrowsing(false)}
                  onPick={(p) => { setFolder(p); setPicked(p); setBrowsing(false); }} />
              </Suspense>
            )}
          </DialogContent>
          <DialogActions>
            <Button appearance="secondary" onClick={onClose}>Cancel</Button>
            <Button appearance="primary" disabled={(where === HERE ? !folder : !box || !boxProject) || busy} onClick={() => void start()}>{busy ? 'Starting…' : 'Start session'}</Button>
          </DialogActions>
        </DialogBody>
      </DialogSurface>
    </Dialog>
  );
}
