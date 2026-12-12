import { useState, type ReactNode } from 'react';
import {
  Button, Dialog, DialogActions, DialogBody, DialogContent, DialogSurface, DialogTitle, Field, Input, Menu, MenuItem, MenuList,
  MenuPopover, MenuTrigger, MessageBar, MessageBarBody, Spinner, Text, makeStyles, tokens,
} from '@fluentui/react-components';
import {
  ArrowRepeatAll20Regular, ArrowsBidirectional20Regular, Database20Regular, Delete20Regular, Diagram20Regular, Flowchart20Regular,
  MoreHorizontal20Regular, PhoneLaptop20Regular, Rename20Regular, Add20Regular,
} from '@fluentui/react-icons';
import type { DiagramKind } from './model/types';
import { DIAGRAM_NAME_RE, KIND_HELP, KIND_LABEL, type DiagramSummary } from './api';
import { ago } from '../actions';
import { useClock } from '../statusLine';

/**
 * The Flowchart window's list of a project's diagrams: each with its kind
 * icon, name, kind in words and when it changed, a row menu (Rename, Delete), New diagram, and an empty state that tells a
 * first-time user what the window is for. The parent owns the data and the actual calls.
 */

const useStyles = makeStyles({
  root: { display: 'flex', flexDirection: 'column', gap: '10px', height: '100%', minHeight: 0, padding: '10px 12px', overflowY: 'auto', background: tokens.colorNeutralBackground1 },
  head: { display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: '8px' },
  title: { flex: '1 1 auto', fontWeight: tokens.fontWeightSemibold, fontSize: tokens.fontSizeBase400 },
  list: { display: 'flex', flexDirection: 'column', gap: '3px' },
  row: { display: 'flex', alignItems: 'center', gap: '4px', borderRadius: '6px', border: '1px solid transparent', ':hover': { background: tokens.colorSubtleBackgroundHover } },
  open: {
    display: 'flex', alignItems: 'center', gap: '10px', flex: '1 1 auto', minWidth: 0, padding: '6px 8px', margin: 0, border: 0, borderRadius: '6px', background: 'transparent', color: 'inherit',
    textAlign: 'left', fontFamily: 'inherit', fontSize: tokens.fontSizeBase300, cursor: 'pointer', ':focus-visible': { outline: `2px solid ${tokens.colorStrokeFocus2}`, outlineOffset: '-2px' },
  },
  icon: { flex: '0 0 auto', display: 'inline-flex', color: '#155e75' },
  text: { display: 'grid', gap: '1px', minWidth: 0 },
  name: { fontWeight: tokens.fontWeightSemibold, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' },
  meta: { fontSize: tokens.fontSizeBase200, color: tokens.colorNeutralForeground3, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' },
  empty: { display: 'grid', gap: '10px', maxWidth: '620px', padding: '6px 2px' },
  kinds: { display: 'grid', gap: '6px', margin: 0, padding: 0, listStyle: 'none' },
  kindRow: { display: 'flex', alignItems: 'flex-start', gap: '10px' },
  muted: { color: tokens.colorNeutralForeground3 },
});

/** The icon for each kind of diagram. */
export const KIND_ICON: Record<DiagramKind, ReactNode> = {
  flowchart: <Flowchart20Regular />,
  screenflow: <PhoneLaptop20Regular />,
  er: <Database20Regular />,
  sequence: <ArrowsBidirectional20Regular />,
  state: <ArrowRepeatAll20Regular />,
  other: <Diagram20Regular />,
};

/** The five kinds the window draws and edits, in the order the empty state lists them. */
const SHOWN_KINDS: DiagramKind[] = ['flowchart', 'screenflow', 'er', 'sequence', 'state'];

export interface DiagramListProps {
  project: string;
  /** null while the list is loading. */
  diagrams: DiagramSummary[] | null;
  error?: string;
  onOpen(name: string): void;
  onNew(): void;
  /** The "Draw this from the code" button, supplied by the parent (it needs the session). */
  drawButton?: ReactNode;
  onRename(name: string, to: string): Promise<void>;
  onDelete(name: string): Promise<void>;
}

export default function DiagramList({ diagrams, error, onOpen, onNew, drawButton, onRename, onDelete }: DiagramListProps) {
  const s = useStyles();
  const now = useClock(30_000);
  const [renaming, setRenaming] = useState<string | null>(null);
  const [deleting, setDeleting] = useState<string | null>(null);

  return (
    <div className={s.root} data-testid="diagram-list">
      <div className={s.head}>
        <Text className={s.title}>Diagrams in this project</Text>
        <Button appearance="primary" icon={<Add20Regular />} onClick={onNew}>New diagram</Button>
        {drawButton}
      </div>
      {error && <MessageBar intent="error"><MessageBarBody>{error}</MessageBarBody></MessageBar>}
      {diagrams === null && !error && <Spinner size="small" label="Looking for diagrams" labelPosition="after" />}
      {diagrams !== null && diagrams.length === 0 && (
        <div className={s.empty} data-testid="diagram-empty">
          <Text>A diagram is a picture of how something works: the steps of a job, the screens of an app, the tables of a database.</Text>
          <Text>Each one is saved in this project as a plain text file (in docs/diagrams) that Claude can read and write, and that you can draw and change here by dragging boxes and arrows.</Text>
          <ul className={s.kinds}>
            {SHOWN_KINDS.map((k) => (
              <li key={k} className={s.kindRow}>
                <span className={s.icon}>{KIND_ICON[k]}</span>
                <span className={s.text}>
                  <Text weight="semibold">{KIND_LABEL[k]}</Text>
                  <Text size={200} className={s.muted}>{KIND_HELP[k]}</Text>
                </span>
              </li>
            ))}
          </ul>
          <Text>Two ways to start: press New diagram to pick a starter and change it, or press Draw this from the code and Claude draws one from what is really in the project.</Text>
        </div>
      )}
      {diagrams !== null && diagrams.length > 0 && (
        <div className={s.list} role="list" data-testid="diagram-rows">
          {diagrams.map((d) => (
            <div key={d.name} className={s.row} role="listitem" data-testid="diagram-row">
              <button type="button" className={s.open} onClick={() => onOpen(d.name)} aria-label={`Open ${d.name}`}>
                <span className={s.icon}>{KIND_ICON[d.kind]}</span>
                <span className={s.text}>
                  <span className={s.name}>{d.name}</span>
                  <span className={s.meta}>{KIND_LABEL[d.kind]} · changed {ago(d.mtime, now)}</span>
                </span>
              </button>
              <Menu>
                <MenuTrigger disableButtonEnhancement>
                  <Button appearance="subtle" size="small" icon={<MoreHorizontal20Regular />} aria-label={`More for ${d.name}`} />
                </MenuTrigger>
                <MenuPopover>
                  <MenuList>
                    <MenuItem icon={<Rename20Regular />} onClick={() => setRenaming(d.name)}>Rename</MenuItem>
                    <MenuItem icon={<Delete20Regular />} onClick={() => setDeleting(d.name)}>Delete</MenuItem>
                  </MenuList>
                </MenuPopover>
              </Menu>
            </div>
          ))}
        </div>
      )}
      <RenameDialog
        name={renaming}
        existing={(diagrams ?? []).map((d) => d.name)}
        onClose={() => setRenaming(null)}
        onRename={onRename}
      />
      <DeleteDialog name={deleting} onClose={() => setDeleting(null)} onDelete={onDelete} />
    </div>
  );
}

function RenameDialog({ name, existing, onClose, onRename }: { name: string | null; existing: string[]; onClose(): void; onRename(name: string, to: string): Promise<void> }) {
  const [to, setTo] = useState('');
  const [seen, setSeen] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  // A new dialog starts from the diagram's current name.
  if (name !== seen) { setSeen(name); setTo(name ?? ''); setErr(''); setBusy(false); }

  const trimmed = to.trim();
  const problem = !trimmed ? 'Type a name.'
    : !DIAGRAM_NAME_RE.test(trimmed) ? 'Use letters, numbers, spaces, dashes and underscores, starting with a letter or number (up to 61 characters).'
      : trimmed.toLowerCase() !== (name ?? '').toLowerCase() && existing.some((n) => n.toLowerCase() === trimmed.toLowerCase()) ? `There is already a diagram called ${trimmed}.`
        : '';
  const unchanged = trimmed === name;

  async function go() {
    if (!name || problem || unchanged || busy) return;
    setBusy(true); setErr('');
    try { await onRename(name, trimmed); onClose(); } catch (e) { setErr((e as Error).message || 'Could not rename it.'); setBusy(false); }
  }

  return (
    <Dialog open={name !== null} onOpenChange={(_, d) => { if (!d.open && !busy) onClose(); }}>
      <DialogSurface>
        <DialogBody>
          <DialogTitle>Rename diagram</DialogTitle>
          <DialogContent>
            <Field label="New name" validationState={problem || err ? 'error' : 'none'} validationMessage={problem || err || undefined} hint={problem ? undefined : `Saved as docs/diagrams/${trimmed || '…'}.mmd`}>
              <Input value={to} onChange={(_, d) => setTo(d.value)} onKeyDown={(e) => { if (e.key === 'Enter') void go(); }} autoFocus />
            </Field>
          </DialogContent>
          <DialogActions>
            <Button appearance="secondary" onClick={onClose} disabled={busy}>Cancel</Button>
            <Button appearance="primary" onClick={() => void go()} disabled={!!problem || unchanged || busy}>Rename</Button>
          </DialogActions>
        </DialogBody>
      </DialogSurface>
    </Dialog>
  );
}

function DeleteDialog({ name, onClose, onDelete }: { name: string | null; onClose(): void; onDelete(name: string): Promise<void> }) {
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const [seen, setSeen] = useState<string | null>(null);
  if (name !== seen) { setSeen(name); setErr(''); setBusy(false); }

  async function go() {
    if (!name || busy) return;
    setBusy(true); setErr('');
    try { await onDelete(name); onClose(); } catch (e) { setErr((e as Error).message || 'Could not delete it.'); setBusy(false); }
  }

  return (
    <Dialog open={name !== null} onOpenChange={(_, d) => { if (!d.open && !busy) onClose(); }}>
      <DialogSurface>
        <DialogBody>
          <DialogTitle>Delete “{name}”?</DialogTitle>
          <DialogContent>
            <Text>The diagram goes out of the list, but its file is kept in .codeworks/diagram-trash in this project, so it is not lost.</Text>
            {err && <MessageBar intent="error"><MessageBarBody>{err}</MessageBarBody></MessageBar>}
          </DialogContent>
          <DialogActions>
            <Button appearance="secondary" onClick={onClose} disabled={busy}>Cancel</Button>
            <Button appearance="primary" onClick={() => void go()} disabled={busy}>Delete diagram</Button>
          </DialogActions>
        </DialogBody>
      </DialogSurface>
    </Dialog>
  );
}
