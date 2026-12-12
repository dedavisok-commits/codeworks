import { useEffect, useRef, useState, type ReactNode } from 'react';
import {
  Button, Dialog, DialogActions, DialogBody, DialogContent, DialogSurface, DialogTitle, Field, Input, MessageBar, MessageBarActions,
  MessageBarBody, Select, Textarea, Text, tokens,
} from '@fluentui/react-components';
import { Add16Regular, Dismiss16Regular } from '@fluentui/react-icons';
import { CategoryField, caretToEnd } from './IdeaViewPicks';
import { hasTitle } from './ideaView';
import { COLUMN_LABEL, COLUMNS, LIMITS, type Column, type Milestone, type PlanLink } from './plan';

/**
 * Add feature, and Edit, in the Plan window: a title, a size and details for every card; a board card (Planned, Building,
 * Done) also has a milestone and links to its diagrams, files and sessions. An idea is only a title, details and size
 * ("Plan it to give it a milestone and links": drag it to Planned). The typed text is reported on every change (`onDraft`)
 * so the window can keep it across a reload. `onSave` answers an error to show above the fields, or null when it went through.
 */

export interface FormFields { title: string; details: string; size: string; milestone: string; links: PlanLink[] }
export const EMPTY_FORM: FormFields = { title: '', details: '', size: '', milestone: '', links: [] };

const KIND_LABEL: Record<PlanLink['kind'], string> = { diagram: 'Diagram', file: 'File', session: 'Session' };
const TARGET_HINT: Record<PlanLink['kind'], string> = { diagram: 'docs/diagrams/login.mmd', file: 'web/src/Signup.tsx', session: 'cw-myapp-2' };

/**
 * Escape or a click outside a form is easy to do by accident: when something was typed, ask before throwing it away
 * (the Cancel button is plain). `bar` goes at the top of the form; `closeFromOutside` is what the dialog's own close does.
 */
export function useDiscardGuard(dirty: boolean, onClose: () => void): { bar: ReactNode; closeFromOutside(): void } {
  const [asking, setAsking] = useState(false);
  const bar = asking ? (
    <MessageBar intent="warning" layout="multiline" data-testid="plan-discard">
      <MessageBarBody>Throw away what you typed?</MessageBarBody>
      <MessageBarActions>
        <Button size="small" onClick={onClose} data-testid="plan-discard-yes">Discard</Button>
        <Button size="small" onClick={() => setAsking(false)} data-testid="plan-discard-no">Keep editing</Button>
      </MessageBarActions>
    </MessageBar>
  ) : null;
  return { bar, closeFromOutside: () => { if (dirty) setAsking(true); else onClose(); } };
}

export default function PlanCardDialog({ heading, action, column, pickColumn, initial, base, milestones, ideas, theirs, movedTo, onSave, onClose, onDraft }: {
  heading: string; action: string;
  /** The column the card is in (Edit; follows the card when it is found in another column after a clash) or starts in (Add: picked in the form). */
  column: Column; pickColumn?: boolean;
  /** The text the form starts with, and the text it is compared with to tell something was typed (the form as it was opened). */
  initial: FormFields; base: FormFields; milestones: readonly Milestone[];
  /** The Future ideas list: an idea's Category field offers its categories. */
  ideas: ReadonlyArray<{ title: string }>;
  /** After a clash: the card as it is on disk now (Load theirs puts it in the form), or null when it is gone (Save then adds the text as a new card). */
  theirs?: FormFields | null;
  /** After a clash that found the card in another column: that column's name, for the note. */
  movedTo?: string;
  onSave(col: Column, f: FormFields): Promise<string | null>; onClose(): void; onDraft?(col: Column, f: FormFields): void;
}) {
  const [f, setF] = useState(initial);
  const [picked, setCol] = useState(column);
  const col = pickColumn ? picked : column;
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const guard = useDiscardGuard(JSON.stringify(f) !== JSON.stringify(base), onClose);
  const title = f.title.trim();
  const isIdea = col === 'idea';
  const draft = useRef(onDraft);
  draft.current = onDraft;
  useEffect(() => { draft.current?.(col, f); }, [col, f]);
  // A title that is only a category and a number has no words yet; one that came from the file like that can still be saved as it is.
  const ready = hasTitle(title) || (action === 'Save' && theirs !== null && !!title && title === initial.title.trim());
  const go = async () => {
    if (!ready || busy) return;
    setBusy(true); setErr('');
    try {
      setErr((await onSave(col, {
        title, details: f.details, size: f.size.trim(), milestone: isIdea ? '' : f.milestone,
        links: isIdea ? [] : f.links.map((l) => ({ kind: l.kind, target: l.target.trim() })).filter((l) => l.target),
      })) ?? '');
    } finally { setBusy(false); }
  };
  const enter = (e: React.KeyboardEvent) => { if (e.key === 'Enter') { e.preventDefault(); void go(); } };
  const setLink = (i: number, l: Partial<PlanLink>) => setF({ ...f, links: f.links.map((x, k) => (k === i ? { ...x, ...l } : x)) });
  // A milestone the card has that the board no longer lists stays pickable, so saving doesn't change it by accident.
  const names = milestones.map((m) => m.title);
  if (f.milestone && !names.includes(f.milestone)) names.push(f.milestone);
  return (
    <Dialog open onOpenChange={(_, d) => { if (!d.open && !busy) guard.closeFromOutside(); }}>
      <DialogSurface aria-label={heading} style={{ maxWidth: 680 }}>
        <DialogBody>
          <DialogTitle>{heading}</DialogTitle>
          <DialogContent style={{ display: 'grid', gap: 10 }}>
            {guard.bar}
            {err && (
              <MessageBar intent="error" layout="multiline" data-testid="plan-card-error">
                <MessageBarBody>{err}</MessageBarBody>
              </MessageBar>
            )}
            {theirs !== undefined && (
              <MessageBar intent="warning" layout="multiline" data-testid="plan-card-clash">
                <MessageBarBody>{theirs
                  ? movedTo
                    ? `This card was moved to ${movedTo} on disk while you were editing it (Claude may have edited the board). Save puts your version over it there; Load theirs shows what is there now.`
                    : 'This card changed or moved on disk while you were editing it (Claude may have edited the board). Save puts your version over it; Load theirs shows what is there now.'
                  : "This card was removed, renamed or copied on disk while you were editing it, so the window can't tell which card to change. Your text is still here: Add as new feature puts it on the board."}</MessageBarBody>
                {theirs && <MessageBarActions><Button size="small" onClick={() => setF(theirs)}>Load theirs</Button></MessageBarActions>}
              </MessageBar>
            )}
            {pickColumn && (
              <Field label="Start in" hint="Idea is for later; Planned is what you mean to build.">
                <Select value={col} disabled={busy} aria-label="Column" onChange={(_, d) => {
                  setCol(d.value as Column);
                  // Only an idea has a category: one it started with and no words yet doesn't stay behind.
                  if (d.value !== 'idea' && !hasTitle(f.title)) setF({ ...f, title: '' });
                }}>
                  {COLUMNS.map((c) => <option key={c} value={c}>{COLUMN_LABEL[c]}</option>)}
                </Select>
              </Field>
            )}
            <Field label="Title" required>
              <Input autoFocus value={f.title} maxLength={LIMITS.title} onChange={(_, d) => setF({ ...f, title: d.value })} disabled={busy} aria-label="Feature title" placeholder="What the feature is, in a few words" onFocus={caretToEnd} onKeyDown={enter} />
            </Field>
            {isIdea && <CategoryField title={f.title} onTitle={(t) => setF((cur) => ({ ...cur, title: t }))} ideas={ideas} disabled={busy} />}
            <Field label="Details" hint="What it should do and how you will know it works. Optional.">
              <Textarea value={f.details} onChange={(_, d) => setF({ ...f, details: d.value })} disabled={busy} aria-label="Feature details" resize="vertical" textarea={{ style: { minHeight: 120 } }} />
            </Field>
            <Field label="Size" hint='Optional: about how big it is, e.g. "about 2 hours" or "a day".'>
              <Input value={f.size} maxLength={LIMITS.size} onChange={(_, d) => setF({ ...f, size: d.value })} disabled={busy} aria-label="Feature size" onKeyDown={enter} />
            </Field>
            {isIdea ? (
              <Text size={200} style={{ color: tokens.colorNeutralForeground3 }} data-testid="plan-idea-hint">Plan it to give it a milestone and links: drag it to Planned, or use its menu.</Text>
            ) : (
              <>
                <Field label="Milestone" hint="The goal this feature belongs to (add milestones with the Milestones button).">
                  <Select value={f.milestone} onChange={(_, d) => setF({ ...f, milestone: d.value })} disabled={busy} aria-label="Milestone">
                    <option value="">No milestone</option>
                    {names.map((n) => <option key={n} value={n}>{n}</option>)}
                  </Select>
                </Field>
                <Field label="Links" hint="Diagrams and files are paths inside the project; a session is the name of a Claude session.">
                  <div style={{ display: 'grid', gap: 6 }} data-testid="plan-links-editor">
                    {f.links.map((l, i) => (
                      <div key={i} style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
                        <Select value={l.kind} onChange={(_, d) => setLink(i, { kind: d.value as PlanLink['kind'] })} disabled={busy} aria-label={`Link ${i + 1} kind`} style={{ flex: '0 0 auto' }}>
                          {(['diagram', 'file', 'session'] as const).map((k) => <option key={k} value={k}>{KIND_LABEL[k]}</option>)}
                        </Select>
                        <Input value={l.target} maxLength={LIMITS.link} onChange={(_, d) => setLink(i, { target: d.value })} disabled={busy} aria-label={`Link ${i + 1} path`} placeholder={TARGET_HINT[l.kind]} style={{ flex: '1 1 auto' }} onKeyDown={enter} />
                        <Button size="small" appearance="subtle" icon={<Dismiss16Regular />} disabled={busy} aria-label={`Remove link ${i + 1}`} title="Remove this link" onClick={() => setF({ ...f, links: f.links.filter((_, k) => k !== i) })} />
                      </div>
                    ))}
                    <div>
                      <Button size="small" icon={<Add16Regular />} disabled={busy || f.links.length >= LIMITS.links} onClick={() => setF({ ...f, links: [...f.links, { kind: 'file', target: '' }] })}>Add link</Button>
                    </div>
                  </div>
                </Field>
              </>
            )}
          </DialogContent>
          <DialogActions>
            <Button onClick={onClose} disabled={busy}>Cancel</Button>
            <Button appearance="primary" onClick={() => void go()} disabled={!ready || busy}>{theirs === null ? 'Add as new feature' : action}</Button>
          </DialogActions>
        </DialogBody>
      </DialogSurface>
    </Dialog>
  );
}
