import { Component, useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Badge, Button, Spinner, Tab, TabList, Text, Tooltip, makeStyles, mergeClasses, tokens } from '@fluentui/react-components';
import { ArrowLeft16Regular, ArrowUndo16Regular, ArrowRedo16Regular, Checkmark16Regular, Dismiss12Regular } from '@fluentui/react-icons';
import { Panel, PanelGroup, PanelResizeHandle } from 'react-resizable-panels';
import type { SessionView } from '../../../lib/types';
import { useApp } from '../../../store/app';
import { CopyButton } from '../../views';
import { useDiagramRequest, nameOfDiagramPath } from '../../diagramRequests';
import { listDiagrams, renameDiagram, deleteDiagram, KIND_LABEL, type DiagramSummary } from './api';
import { forgetDiagramState, loadWinState, moveDiagramState, saveWinState } from './persist';
import { useDiagramDoc } from './useDiagramDoc';
import { summary } from './highlights';
import { CANVAS_KINDS, type Diagram } from './model/types';
import { CANVAS_MAX_ARROWS, CANVAS_MAX_BOXES } from './shapes';
import DiagramList from './DiagramList';
import NewDiagramDialog from './NewDiagramDialog';
import Canvas from './Canvas';
import MermaidPicture from './MermaidPicture';
import { ClaudeButtons } from './ClaudeButtons';

/**
 * The Flowchart window: the project's diagrams, saved as Mermaid text files in
 * docs/diagrams/, edited by drag and drop on a canvas (or as text), with a live picture, and two buttons that hand the
 * work to the project's Claude session (draw a diagram from the code; change the code to match a diagram). When a file
 * changes on disk (Claude edited it), the window loads it and marks what changed until Seen.
 *
 * Its state (which diagram is open, which pane) is kept in the browser under the window's id, and every unsaved edit is
 * kept there too (useDiagramDoc.ts), so a restart or reload of CodeWorks loses nothing.
 */

type Pane = 'picture' | 'text';

const useStyles = makeStyles({
  root: { height: '100%', minHeight: 0, display: 'flex', flexDirection: 'column', background: tokens.colorNeutralBackground1, outline: 'none' },
  bar: { display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '6px', padding: '6px 10px', borderBottom: `1px solid ${tokens.colorNeutralStroke2}`, minWidth: 0 },
  name: { fontWeight: tokens.fontWeightSemibold, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', minWidth: 0, maxWidth: '260px' },
  grow: { flex: '1 1 auto' },
  status: { fontSize: tokens.fontSizeBase200, color: tokens.colorNeutralForeground3, whiteSpace: 'nowrap' },
  statusErr: { color: tokens.colorPaletteRedForeground1, whiteSpace: 'normal' },
  note: { display: 'flex', alignItems: 'center', gap: '8px', padding: '6px 10px', borderBottom: `1px solid ${tokens.colorNeutralStroke2}`, fontSize: tokens.fontSizeBase300 },
  noteInfo: { background: tokens.colorPaletteBlueBackground2 },
  noteWarn: { background: tokens.colorPaletteYellowBackground2 },
  noteErr: { background: tokens.colorPaletteRedBackground2 },
  changed: { display: 'flex', alignItems: 'center', gap: '8px', padding: '6px 10px', borderBottom: `1px solid ${tokens.colorNeutralStroke2}`, background: tokens.colorPaletteGreenBackground2 },
  body: { flex: '1 1 0', minHeight: 0 },
  split: { width: '6px', display: 'flex', justifyContent: 'center', cursor: 'col-resize', borderLeft: `1px solid ${tokens.colorNeutralStroke2}`, ':hover > div': { background: '#2563eb' } },
  grip: { width: '4px', height: '100%', background: 'transparent', borderRadius: '3px', transition: 'background .15s' },
  pane: { height: '100%', minHeight: 0, display: 'flex', flexDirection: 'column', minWidth: 0 },
  paneBody: { flex: '1 1 0', minHeight: 0, overflow: 'auto', position: 'relative' },
  text: {
    width: '100%', height: '100%', boxSizing: 'border-box', resize: 'none', border: 0, outline: 'none', padding: '10px 12px', margin: 0,
    fontFamily: tokens.fontFamilyMonospace, fontSize: tokens.fontSizeBase300, lineHeight: 1.5, background: tokens.colorNeutralBackground1, color: tokens.colorNeutralForeground1, tabSize: 4,
  },
  readOnly: { display: 'grid', gap: '6px', padding: '10px 12px', borderBottom: `1px solid ${tokens.colorNeutralStroke2}`, background: tokens.colorNeutralBackground2 },
  center: { display: 'grid', placeContent: 'center', justifyItems: 'center', gap: '8px', height: '100%', padding: '16px', textAlign: 'center' },
  sent: { fontSize: tokens.fontSizeBase200 },
});

/** The diagram list, reloaded on each change the file watcher reports for this project's docs/diagrams. */
function useDiagramList(project: string) {
  const [diagrams, setDiagrams] = useState<DiagramSummary[] | null>(null);
  const [error, setError] = useState<string | undefined>();
  const prefix = `${project}:docs/diagrams/`;
  const stamp = useApp((a) => Object.entries(a.fileVersions).reduce((n, [k, v]) => (k.startsWith(prefix) ? n + v : n), 0));
  const [ask, setAsk] = useState(0);
  useEffect(() => {
    let live = true;
    listDiagrams(project).then((d) => { if (live) { setDiagrams(d); setError(undefined); } }).catch((e: Error) => { if (live) setError(e.message); });
    return () => { live = false; };
  }, [project, stamp, ask]);
  return { diagrams, error, reload: () => setAsk((n) => n + 1) };
}

/** One diagram that can't be shown costs this window its diagram, never the Sessions tab, and Back still works. */
class EditorBoundary extends Component<{ name: string; onBack(): void; children: ReactNode }, { error: Error | null }> {
  state: { error: Error | null } = { error: null };
  static getDerivedStateFromError(error: Error) { return { error }; }
  componentDidCatch(error: Error) { console.error('[Flowchart]', error); }
  render() {
    if (!this.state.error) return this.props.children;
    return (
      <div role="alert" data-testid="flowchart-crashed" style={{ display: 'grid', placeContent: 'center', justifyItems: 'center', gap: 8, height: '100%', padding: 16, textAlign: 'center' }}>
        <Text weight="semibold">{`"${this.props.name}" can't be shown here`}</Text>
        <Text>{this.state.error.message}</Text>
        <Text>The file is safe on disk. You can change it in any text editor, or ask Claude to look at it.</Text>
        <Button onClick={this.props.onBack}>All diagrams</Button>
      </div>
    );
  }
}

export default function Flowchart({ session, project, winId, scale = 1 }: { session: SessionView; project: string; winId: string; scale?: number }) {
  const s = useStyles();
  const [state, setState] = useState(() => {
    const kept = loadWinState(winId);
    return kept && kept.project === project ? { open: kept.open ?? null, pane: (kept.pane === 'text' ? 'text' : 'picture') as Pane } : { open: null as string | null, pane: 'picture' as Pane };
  });
  useEffect(() => { saveWinState(winId, { project, open: state.open, pane: state.pane }); }, [winId, project, state]);
  const open = (name: string | null) => setState((x) => ({ ...x, open: name }));
  const list = useDiagramList(project);
  const [creating, setCreating] = useState(false);
  const [sent, setSent] = useState<string | null>(null);

  // Another window asked to open a diagram of this project by its path (the Plan window).
  const req = useDiagramRequest((r) => r.req);
  useEffect(() => {
    if (!req || req.project !== project) return;
    const store = useDiagramRequest.getState();
    if (req.seq <= store.handled) return;
    store.done(req.seq);
    const name = nameOfDiagramPath(req.path);
    if (name) open(name);
  }, [req, project]);

  return (
    <>
      {state.open ? (
        <EditorBoundary key={state.open} name={state.open} onBack={() => { open(null); list.reload(); }}>
          <DiagramEditor session={session} project={project} name={state.open} pane={state.pane} scale={scale}
            setPane={(pane) => setState((x) => ({ ...x, pane }))} onBack={() => { open(null); list.reload(); }} onOpen={open} />
        </EditorBoundary>
      ) : renderList()}
      {/* Beside the list, not in it: a dialog taken away while open would leave the whole page hidden from screen readers. */}
      <NewDiagramDialog open={creating} project={project} existing={(list.diagrams ?? []).map((d) => d.name)} onClose={() => setCreating(false)}
        onCreated={(name) => { setCreating(false); list.reload(); open(name); }} />
    </>
  );

  function renderList() {
    return (
    <div className={s.root} data-testid="flowchart-window">
      {sent ? <div className={mergeClasses(s.note, s.noteInfo)}><Text className={s.sent}>{sent}</Text><span className={s.grow} />
        <Button size="small" appearance="subtle" icon={<Dismiss12Regular />} aria-label="Close this note" onClick={() => setSent(null)} /></div> : null}
      <DiagramList project={project} diagrams={list.diagrams} error={list.error} onOpen={open} onNew={() => setCreating(true)}
        drawButton={<ClaudeButtons session={session} project={project} name={null} kind={null} flush={async () => true} onSent={setSent} />}
        onRename={async (name, to) => { await renameDiagram({ project, name, to }); moveDiagramState(project, name, to); list.reload(); }}
        onDelete={async (name) => { await deleteDiagram(project, name); forgetDiagramState(project, name); list.reload(); }} />
    </div>
    );
  }
}

/** How long a half-typed line may leave the canvas as it was before it gives way to the text and picture. */
const TEXT_SETTLE_MS = 1500;

function DiagramEditor({ session, project, name, pane, scale, setPane, onBack, onOpen }: {
  session: SessionView; project: string; name: string; pane: Pane; scale: number; setPane(p: Pane): void; onBack(): void; onOpen(name: string): void;
}) {
  const s = useStyles();
  const d = useDiagramDoc(project, name);
  const [sent, setSent] = useState<string | null>(null);
  const rootRef = useRef<HTMLDivElement>(null);
  const diagram = d.diagram;
  const tooBig = !!diagram && (diagram.nodes.length > CANVAS_MAX_BOXES || diagram.edges.length > CANVAS_MAX_ARROWS);
  const canEdit = !!diagram && diagram.editable && CANVAS_KINDS.includes(diagram.kind) && !tooBig;
  // A line broken while typing heals a moment later: the canvas stays (read only, as it last was) instead of flipping away and back.
  const lastGood = useRef<Diagram | null>(null);
  if (canEdit) lastGood.current = diagram;
  const [gaveUp, setGaveUp] = useState(false);
  useEffect(() => {
    if (canEdit) { setGaveUp(false); return; }
    const t = setTimeout(() => setGaveUp(true), TEXT_SETTLE_MS);
    return () => clearTimeout(t);
  }, [canEdit, d.doc?.text]);
  const held = !canEdit && !gaveUp ? lastGood.current : null;
  const shown = canEdit ? diagram : held;
  const onCanvas = !!shown;
  const path = `docs/diagrams/${name}.mmd`;

  // Undo and redo from the keyboard anywhere in the window except a text field (the Text tab has its own undo).
  const onKey = useCallback((e: React.KeyboardEvent) => {
    const t = e.target as HTMLElement;
    if (t.closest('textarea, input, [contenteditable="true"]')) return;
    const mod = e.ctrlKey || e.metaKey;
    if (!mod) return;
    const k = e.key.toLowerCase();
    if (k === 'z' && !e.shiftKey) { e.preventDefault(); d.undo(); }
    else if ((k === 'z' && e.shiftKey) || k === 'y') { e.preventDefault(); d.redo(); }
  }, [d]);

  const status = useMemo(() => {
    switch (d.save.kind) {
      case 'loading': return 'Opening…';
      case 'saving': return 'Saving…';
      case 'unsaved': return 'Not saved yet';
      case 'saved': return 'Saved';
      case 'error': return `Not saved: ${d.save.message}`;
    }
  }, [d.save]);

  if (d.loadError) {
    return (
      <div className={s.root} data-testid="flowchart-window">
        <div className={s.bar}><Button size="small" appearance="subtle" icon={<ArrowLeft16Regular />} onClick={onBack}>All diagrams</Button></div>
        <div className={s.center}><Text weight="semibold">{`Couldn't open "${name}"`}</Text><Text>{d.loadError}</Text></div>
      </div>
    );
  }
  if (!d.doc || !diagram) return <div className={s.center} data-testid="flowchart-window"><Spinner size="tiny" label="Opening the diagram…" /></div>;

  const picture = <MermaidPicture text={d.doc.text} />;
  const textArea = (
    <textarea className={s.text} value={d.doc.text} spellCheck={false} aria-label="The diagram as Mermaid text" data-testid="flowchart-text"
      onChange={(e) => d.type(e.target.value)} />
  );

  return (
    <div className={s.root} ref={rootRef} tabIndex={-1} onKeyDown={onKey} data-testid="flowchart-window">
      <div className={s.bar}>
        <Tooltip content="Back to the list of this project's diagrams" relationship="description">
          <Button size="small" appearance="subtle" icon={<ArrowLeft16Regular />} onClick={onBack}>All diagrams</Button>
        </Tooltip>
        <Text className={s.name} title={path}>{name}</Text>
        <Badge appearance="tint" size="small">{KIND_LABEL[diagram.kind]}</Badge>
        <Tooltip content="Undo (Ctrl+Z)" relationship="label">
          <Button size="small" appearance="subtle" icon={<ArrowUndo16Regular />} disabled={!d.canUndo} onClick={d.undo} data-testid="flowchart-undo" />
        </Tooltip>
        <Tooltip content="Redo (Ctrl+Shift+Z)" relationship="label">
          <Button size="small" appearance="subtle" icon={<ArrowRedo16Regular />} disabled={!d.canRedo} onClick={d.redo} data-testid="flowchart-redo" />
        </Tooltip>
        <CopyButton text={path} label="Copy reference" title={`Copy this diagram's path in the project (${path}), to mention it to Claude or in a plan`} />
        <ClaudeButtons session={session} project={project} name={name} kind={diagram.kind} flush={d.flush} onSent={setSent} />
        <span className={s.grow} />
        <Text className={mergeClasses(s.status, d.save.kind === 'error' && s.statusErr)} data-testid="flowchart-status">{status}</Text>
      </div>
      {d.highlights ? (
        <div className={s.changed} data-testid="flowchart-changed">
          <Text>{`Changed outside this window (Claude, or another editor): ${summary(d.highlights)}. The changes are marked: green is new, amber changed, faded red removed.`}</Text>
          <span className={s.grow} />
          <Button size="small" appearance="primary" icon={<Checkmark16Regular />} onClick={d.seen} data-testid="flowchart-seen">Seen</Button>
        </div>
      ) : null}
      {d.note ? (
        <div className={mergeClasses(s.note, d.note.tone === 'info' ? s.noteInfo : d.note.tone === 'warning' ? s.noteWarn : s.noteErr)} data-testid="flowchart-note">
          <Text>{d.note.text}</Text>
          {d.note.openName ? <Button size="small" onClick={() => onOpen(d.note!.openName!)}>Open it</Button> : null}
          <span className={s.grow} />
          <Button size="small" appearance="subtle" icon={<Dismiss12Regular />} aria-label="Close this note" onClick={d.clearNote} />
        </div>
      ) : null}
      {sent ? (
        <div className={mergeClasses(s.note, s.noteInfo)} data-testid="flowchart-sent">
          <Text>{sent}</Text><span className={s.grow} />
          <Button size="small" appearance="subtle" icon={<Dismiss12Regular />} aria-label="Close this note" onClick={() => setSent(null)} />
        </div>
      ) : null}
      <div className={s.body}>
        <PanelGroup direction="horizontal" autoSaveId="cw-flowchart-split">
          <Panel defaultSize={62} minSize={25}>
            {onCanvas ? (
              <Canvas diagram={shown!} layout={d.doc.layout} highlights={d.highlights} onEdit={d.edit} onMove={d.move} readOnly={!canEdit} scale={scale} />
            ) : (
              <div className={s.pane}>
                <div className={s.readOnly} data-testid="flowchart-readonly">
                  <Text weight="semibold">{diagram.kind === 'sequence' || diagram.kind === 'other' ? 'Edited as text' : "This file can't be edited by drag and drop"}</Text>
                  <Text>{`${(diagram.why ?? (tooBig ? `This diagram has ${diagram.nodes.length} boxes and ${diagram.edges.length} arrows, more than the canvas can move around smoothly` : 'The drag-and-drop editor does not understand this file')).replace(/[.!?]?\s*$/, '.')} You can still change it in the Text tab; the picture follows as you type.`}</Text>
                </div>
                <div className={s.paneBody}>{picture}</div>
              </div>
            )}
          </Panel>
          <PanelResizeHandle className={s.split}><div className={s.grip} /></PanelResizeHandle>
          <Panel defaultSize={38} minSize={18}>
            <div className={s.pane}>
              {onCanvas ? (
                <TabList size="small" selectedValue={pane} onTabSelect={(_, v) => setPane(v.value as Pane)}>
                  <Tab value="picture">Picture</Tab>
                  <Tab value="text">Text</Tab>
                </TabList>
              ) : <TabList size="small" selectedValue="text"><Tab value="text">Text</Tab></TabList>}
              {/* The Picture stays drawn behind the Text tab: its sealed frame takes a moment to start, and it keeps its Fit or 100%. */}
              <div className={s.paneBody}>
                {onCanvas && <div style={pane === 'picture' ? { height: '100%' } : { position: 'absolute', inset: 0, visibility: 'hidden' }}>{picture}</div>}
                {(!onCanvas || pane === 'text') && textArea}
              </div>
            </div>
          </Panel>
        </PanelGroup>
      </div>
    </div>
  );
}
