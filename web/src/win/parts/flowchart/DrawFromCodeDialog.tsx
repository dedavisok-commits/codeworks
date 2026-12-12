import { useEffect, useState } from 'react';
import { Button, Dialog, DialogActions, DialogBody, DialogContent, DialogSurface, DialogTitle, Field, Input, Radio, RadioGroup, Spinner, Text, Textarea, makeStyles, tokens } from '@fluentui/react-components';
import type { DiagramKind } from './model/types';
import { DIAGRAM_NAME_RE, type DrawFromCodeInput } from './prompts';
import { freeName, listDiagrams } from './api';

/**
 * "Draw this from the code": asks what Claude should draw, which kind of diagram, and what to call it, then hands the
 * answers to onSend (ClaudeButtons builds the message and puts it in the session's Up next list).
 */

type KindChoice = DiagramKind | 'any';
const KINDS: Array<{ id: KindChoice; title: string; about: string }> = [
  { id: 'any', title: 'Let Claude pick', about: 'Claude chooses the kind that fits what you asked for.' },
  { id: 'flowchart', title: 'Flowchart', about: 'Steps and decisions, joined by arrows: how something works.' },
  { id: 'screenflow', title: 'Screen flow', about: 'The pages or screens of an app and how people get from one to the next.' },
  { id: 'er', title: 'Database layout', about: 'The tables, their columns and how they connect.' },
  { id: 'sequence', title: 'Sequence diagram', about: 'Who talks to whom, in order: a browser, a server, a database.' },
  { id: 'state', title: 'State diagram', about: 'The states something can be in (like an order) and what moves it between them.' },
];

/** A file name for a request: its first few words, lower case, dashes between them ("how a user signs in" -> "how-a-user-signs-in"). */
export function slugFromRequest(text: string): string {
  const words = text.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim().split(' ').filter(Boolean).slice(0, 5);
  const slug = words.join('-').slice(0, 40).replace(/-+$/, '');
  return slug || 'diagram';
}

const useStyles = makeStyles({
  body: { display: 'grid', gap: '12px' },
  cards: { display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(170px, 1fr))', gap: '8px' },
  card: {
    display: 'grid', gap: '2px', textAlign: 'left', padding: '8px 10px', cursor: 'pointer', font: 'inherit', color: 'inherit',
    background: tokens.colorNeutralBackground1, border: `1px solid ${tokens.colorNeutralStroke2}`, borderRadius: '8px',
    ':hover': { background: tokens.colorNeutralBackground1Hover },
  },
  cardOn: { border: `2px solid ${tokens.colorBrandStroke1}`, padding: '7px 9px', background: tokens.colorBrandBackground2 },
  muted: { color: tokens.colorNeutralForeground3 },
});

export interface DrawFromCodeDialogProps {
  project: string;
  /** The diagram open in the editor (offers "Redraw this diagram"), or null when opened from the list. */
  currentName: string | null;
  currentKind: DiagramKind | null;
  onClose(): void;
  /** Sends it; a rejection is shown in the dialog. */
  onSend(input: DrawFromCodeInput): Promise<void>;
}

export default function DrawFromCodeDialog({ project, currentName, currentKind, onClose, onSend }: DrawFromCodeDialogProps) {
  const s = useStyles();
  const [what, setWhat] = useState('');
  const [kind, setKind] = useState<KindChoice>(currentName && currentKind && currentKind !== 'other' ? currentKind : 'any');
  const [mode, setMode] = useState<'redraw' | 'new'>(currentName ? 'redraw' : 'new');
  const [typedName, setTypedName] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');

  // A new diagram never lands on one that exists: Claude is told to write that file.
  const [existing, setExisting] = useState<string[]>([]);
  useEffect(() => { let live = true; listDiagrams(project).then((d) => { if (live) setExisting(d.map((x) => x.name)); }).catch(() => undefined); return () => { live = false; }; }, [project]);
  const redraw = !!currentName && mode === 'redraw';
  const slug = slugFromRequest(what);
  const name = redraw ? currentName : (typedName ?? (slug ? freeName(existing, slug) : slug));
  const taken = !redraw && existing.some((x) => x.toLowerCase() === name.toLowerCase());
  const nameOk = DIAGRAM_NAME_RE.test(name) && !taken;
  const ready = !!what.trim() && nameOk && !busy;

  const send = async () => {
    if (!ready) return;
    setBusy(true); setErr('');
    try { await onSend({ project, name, kind, what: what.trim(), redraw }); onClose(); }
    catch (e) { setErr((e as Error).message); setBusy(false); }
  };

  return (
    <Dialog open onOpenChange={(_, d) => { if (!d.open && !busy) onClose(); }}>
      <DialogSurface aria-label="Draw this from the code" style={{ maxWidth: 640 }}>
        <DialogBody>
          <DialogTitle>Draw this from the code</DialogTitle>
          <DialogContent className={s.body}>
            <Text className={s.muted}>Claude reads your project's real code and draws what it finds. It shows up in this window, and you can keep editing it. When it changes a diagram you already have, what changed is highlighted.</Text>
            <Field label="What should Claude draw?">
              <Textarea value={what} onChange={(_, d) => setWhat(d.value)} rows={3} disabled={busy} autoFocus
                placeholder={'For example: how a user signs in, the database tables, the pages and how they link, or src/payments'} />
            </Field>
            <Field label="What kind of diagram?">
              <div className={s.cards} role="radiogroup" aria-label="Kind of diagram">
                {KINDS.map((k) => (
                  <button key={k.id} type="button" role="radio" aria-checked={kind === k.id} disabled={busy}
                    className={`${s.card} ${kind === k.id ? s.cardOn : ''}`} onClick={() => setKind(k.id)}>
                    <Text weight="semibold">{k.title}</Text>
                    <Text size={200} className={s.muted}>{k.about}</Text>
                  </button>
                ))}
              </div>
            </Field>
            {currentName && (
              <RadioGroup value={mode} onChange={(_, d) => setMode(d.value as 'redraw' | 'new')} aria-label="Redraw or new">
                <Radio value="redraw" label={`Redraw this diagram (${currentName})`} disabled={busy} />
                <Radio value="new" label="Make a new one" disabled={busy} />
              </RadioGroup>
            )}
            {redraw ? (
              <Text size={200} className={s.muted}>Saved as docs/diagrams/{name}.mmd (Claude changes what the code shows differently and keeps the boxes that still apply where they are).</Text>
            ) : (
              <Field label="Name" validationState={nameOk ? 'none' : 'error'}
                validationMessage={nameOk ? undefined : taken ? `There is already a diagram called ${name}.` : 'Use letters, numbers, spaces, - or _, starting with a letter or number (up to 61 characters).'}
                hint={nameOk ? `Saved as docs/diagrams/${name}.mmd` : undefined}>
                <Input value={name} onChange={(_, d) => setTypedName(d.value)} disabled={busy} aria-label="Diagram name"
                  onKeyDown={(e) => { if (e.key === 'Enter' && !e.nativeEvent.isComposing) { e.preventDefault(); void send(); } }} />
              </Field>
            )}
            {err && <Text role="alert" style={{ color: tokens.colorPaletteRedForeground1 }}>Couldn't send: {err}</Text>}
          </DialogContent>
          <DialogActions>
            <Button appearance="secondary" onClick={onClose} disabled={busy}>Cancel</Button>
            <Button appearance="primary" onClick={() => void send()} disabled={!ready}>{busy ? <Spinner size="tiny" /> : 'Send to Claude'}</Button>
          </DialogActions>
        </DialogBody>
      </DialogSurface>
    </Dialog>
  );
}
