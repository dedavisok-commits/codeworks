import { useEffect, useRef, useState } from 'react';
import {
  Button, Dialog, DialogActions, DialogBody, DialogContent, DialogSurface, DialogTitle, Field, Input, MessageBar, MessageBarBody, Spinner, Text,
  makeStyles, mergeClasses, tokens,
} from '@fluentui/react-components';
import { ApiError } from '../../../lib/api';
import type { DiagramKind } from './model/types';
import { DIAGRAM_NAME_RE, KIND_LABEL, createDiagram, diagramPath, fetchTemplates, freeName, type DiagramTemplate } from './api';

/**
 * New diagram: pick a starter (each a small card with a plain line on what it is),
 * name it, Create. The name follows the starter until it is typed over.
 */

const useStyles = makeStyles({
  cards: { display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(190px, 1fr))', gap: '8px', marginBottom: '12px' },
  card: {
    display: 'grid', gap: '3px', alignContent: 'start', padding: '8px 10px', margin: 0, textAlign: 'left', fontFamily: 'inherit', fontSize: tokens.fontSizeBase300, color: 'inherit',
    background: tokens.colorNeutralBackground1, border: `1px solid ${tokens.colorNeutralStroke2}`, borderRadius: '8px', cursor: 'pointer',
    ':hover': { background: tokens.colorNeutralBackground1Hover }, ':focus-visible': { outline: `2px solid ${tokens.colorStrokeFocus2}`, outlineOffset: '1px' },
  },
  cardOn: { border: '2px solid #155e75', padding: '7px 9px', background: tokens.colorNeutralBackground2 },
  kind: { fontSize: tokens.fontSizeBase200, color: '#155e75', fontWeight: tokens.fontWeightSemibold },
  desc: { fontSize: tokens.fontSizeBase200, color: tokens.colorNeutralForeground3 },
});

/** The name a new diagram starts with, by kind. */
const BASE_NAME: Record<DiagramKind, string> = {
  flowchart: 'my flowchart', screenflow: 'my screen flow', er: 'my database layout', sequence: 'my sequence diagram', state: 'my state diagram', other: 'my diagram',
};

export interface NewDiagramDialogProps {
  open: boolean;
  project: string;
  /** The names already taken in this project. */
  existing: string[];
  onClose(): void;
  onCreated(name: string): void;
}

export default function NewDiagramDialog({ open, project, existing, onClose, onCreated }: NewDiagramDialogProps) {
  const s = useStyles();
  const [templates, setTemplates] = useState<DiagramTemplate[] | null>(null);
  const [loadErr, setLoadErr] = useState('');
  const [picked, setPicked] = useState('');
  const [name, setName] = useState('');
  const [typed, setTyped] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const existingRef = useRef(existing);
  existingRef.current = existing;

  // Each time it opens: start clean and load the starters (asked once per page).
  useEffect(() => {
    if (!open) return;
    let live = true;
    setPicked(''); setName(''); setTyped(false); setBusy(false); setErr(''); setLoadErr('');
    fetchTemplates().then((t) => {
      if (!live) return;
      setTemplates(t);
      if (t[0]) { setPicked(t[0].id); setName(freeName(existingRef.current, BASE_NAME[t[0].kind])); }
    }, (e: Error) => { if (live) setLoadErr(e.message || 'Could not load the starters.'); });
    return () => { live = false; };
  }, [open]);

  function pick(t: DiagramTemplate) {
    setPicked(t.id); setErr('');
    if (!typed) setName(freeName(existing, BASE_NAME[t.kind]));
  }

  const trimmed = name.trim();
  const clash = existing.some((n) => n.toLowerCase() === trimmed.toLowerCase());
  const problem = !trimmed ? 'Type a name.'
    : !DIAGRAM_NAME_RE.test(trimmed) ? 'Use letters, numbers, spaces, dashes and underscores, starting with a letter or number (up to 61 characters).'
      : clash ? `There is already a diagram called ${trimmed}.` : '';
  const template = templates?.find((t) => t.id === picked);

  async function create() {
    if (!template || problem || busy) return;
    setBusy(true); setErr('');
    try {
      const made = await createDiagram({ project, name: trimmed, template: template.id });
      onCreated(made.name);
    } catch (e) {
      if (e instanceof ApiError && e.status === 409) { setErr(`There is already a diagram called ${trimmed}`); }
      else setErr((e as Error).message || 'Could not make the diagram.');
      setBusy(false);
    }
  }

  return (
    <Dialog open={open} onOpenChange={(_, d) => { if (!d.open && !busy) onClose(); }}>
      <DialogSurface style={{ maxWidth: 680 }}>
        <DialogBody>
          <DialogTitle>New diagram</DialogTitle>
          <DialogContent>
            <Text block style={{ marginBottom: 8 }}>Pick a starter, then change it however you like. It saves as a plain text file in the project.</Text>
            {templates === null && !loadErr && <Spinner size="small" label="Loading the starters" labelPosition="after" />}
            {loadErr && <MessageBar intent="error" style={{ marginBottom: 8 }}><MessageBarBody>{loadErr}</MessageBarBody></MessageBar>}
            {templates && (
              <div className={s.cards} role="radiogroup" aria-label="Starter">
                {templates.map((t) => (
                  <button
                    key={t.id} type="button" role="radio" aria-checked={t.id === picked} data-testid="template-card"
                    className={mergeClasses(s.card, t.id === picked && s.cardOn)} onClick={() => pick(t)}
                  >
                    <span className={s.kind}>{KIND_LABEL[t.kind]}</span>
                    <Text weight="semibold">{t.name}</Text>
                    <span className={s.desc}>{t.description}</span>
                  </button>
                ))}
              </div>
            )}
            <Field
              label="Name" validationState={problem || err ? 'error' : 'none'} validationMessage={problem || err || undefined}
              hint={problem || err ? undefined : `Saved as ${diagramPath(trimmed || '…')}`}
            >
              <Input
                value={name} onChange={(_, d) => { setName(d.value); setTyped(true); setErr(''); }}
                onKeyDown={(e) => { if (e.key === 'Enter') void create(); }} aria-label="Name"
              />
            </Field>
          </DialogContent>
          <DialogActions>
            <Button appearance="secondary" onClick={onClose} disabled={busy}>Cancel</Button>
            <Button appearance="primary" onClick={() => void create()} disabled={!template || !!problem || busy}>Create</Button>
          </DialogActions>
        </DialogBody>
      </DialogSurface>
    </Dialog>
  );
}
