import { useEffect, useState } from 'react';
import {
  Badge, Button, Checkbox, Dialog, DialogActions, DialogBody, DialogContent, DialogSurface, DialogTitle, Field, Input, MessageBar, MessageBarBody,
  Spinner, Text, Textarea, tokens,
} from '@fluentui/react-components';
import { api } from '../../lib/api';
import { GROUP_ORDER, GROUP_TITLE, STATE_WORDS, initialTicks, type Checklist, type CollectItem, type RecipeBrief } from './recipes';

/** Save as recipe (slot home.projectRow): a button on a project's row and the checklist dialog behind it. */
export function SaveRecipeButton({ project }: { project: { path: string; name: string } }) {
  const [open, setOpen] = useState(false);
  return (
    <div>
      <Button size="small" aria-label={`Save ${project.name} as a recipe`} onClick={() => setOpen(true)} title="Keep this project's setup as a starter to pick in New project">Save as recipe</Button>
      {open && <SaveRecipeDialog project={project} onClose={() => setOpen(false)} />}
    </div>
  );
}

function SaveRecipeDialog({ project, onClose }: { project: { path: string; name: string }; onClose: () => void }) {
  const [list, setList] = useState<Checklist | null>(null);
  const [ticks, setTicks] = useState<string[]>([]);
  const [name, setName] = useState(`${project.name} starter`);
  const [description, setDescription] = useState('');
  const [command, setCommand] = useState('');
  const [viewing, setViewing] = useState<{ id: string; text: string } | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [saved, setSaved] = useState<RecipeBrief | null>(null);

  useEffect(() => {
    api<Checklist>(`/api/recipes/collect?project=${encodeURIComponent(project.path)}`)
      .then((c) => { setList(c); setTicks(initialTicks(c)); }).catch((e) => setError((e as Error).message));
  }, [project.path]);

  const view = async (item: CollectItem) => {
    if (viewing?.id === item.id) { setViewing(null); return; }
    try {
      const r = await api<{ text?: string; withheld?: string }>(`/api/recipes/collect/file?project=${encodeURIComponent(project.path)}&id=${encodeURIComponent(item.id)}`);
      setViewing({ id: item.id, text: r.text ?? r.withheld ?? '' });
    } catch (e) { setError((e as Error).message); }
  };
  const save = async () => {
    setBusy(true); setError('');
    try { setSaved(await api<RecipeBrief>('/api/recipes', { body: { project: project.path, name: name.trim(), description, include: ticks, testCommand: command } })); } catch (e) { setError((e as Error).message); } finally { setBusy(false); }
  };

  return (
    <Dialog open onOpenChange={(_, d) => { if (!d.open) onClose(); }}>
      <DialogSurface style={{ maxWidth: 820, width: 'calc(92vw / var(--cw-scale, 1))' }}>
        <DialogBody style={{ maxHeight: 'calc(100dvh / var(--cw-scale, 1) - 48px)' }}>
          <DialogTitle>Save {project.name} as a recipe</DialogTitle>
          <DialogContent style={{ display: 'grid', gap: 12, overflowY: 'auto', minHeight: 0 }}>
            {error && <MessageBar intent="error"><MessageBarBody>{error}</MessageBarBody></MessageBar>}
            {saved ? (
              <MessageBar intent={saved.state === 'good' ? 'success' : 'warning'} data-testid="recipe-saved"><MessageBarBody>
                Saved "{saved.name}" with {saved.paths.length} file{saved.paths.length === 1 ? '' : 's'}. {STATE_WORDS[saved.state].badge}{saved.reasons.length ? `: ${saved.reasons.join('; ')}` : ''}. Pick it under Start from in New project.
              </MessageBarBody></MessageBar>
            ) : !list ? (error ? null : <Spinner size="tiny" label="Looking at the project…" />) : <>
              <Text size={200} style={{ color: tokens.colorNeutralForeground3 }}>Tick what the recipe keeps. Nothing is copied until you press Save; read any item with View. Items marked left out can't be kept (keys, passwords, databases, other people's notes).</Text>
              {GROUP_ORDER.map((g) => {
                const items = list.items.filter((i) => i.group === g);
                if (!items.length) return null;
                return (
                  <div key={g} style={{ display: 'grid', gap: 2 }} role="group" aria-label={GROUP_TITLE[g]}>
                    <Text weight="semibold">{GROUP_TITLE[g]}</Text>
                    {items.map((i) => (
                      <div key={i.id} style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                        <Checkbox checked={ticks.includes(i.id)} disabled={i.locked || !!saved} onChange={(_, d) => setTicks((t) => (d.checked ? [...t, i.id] : t.filter((x) => x !== i.id)))}
                          label={<span style={{ overflowWrap: 'anywhere' }}>{i.label}</span>} />
                        {i.locked && <Badge size="small" appearance="tint" color="danger" title={i.why}>left out: {i.why}</Badge>}
                        {!i.locked && <Button size="small" appearance="subtle" aria-label={`View ${i.label}`} onClick={() => void view(i)}>{viewing?.id === i.id ? 'Hide' : 'View'}</Button>}
                      </div>
                    ))}
                    {viewing && items.some((i) => i.id === viewing.id) && <pre style={{ margin: 0, padding: 8, borderRadius: 6, background: tokens.colorNeutralBackground3, whiteSpace: 'pre-wrap', maxHeight: 220, overflow: 'auto', fontSize: 12, fontFamily: tokens.fontFamilyMonospace }} data-testid="recipe-view">{viewing.text}</pre>}
                  </div>
                );
              })}
              {list.truncated && <Text size={200} style={{ color: tokens.colorPaletteMarigoldForeground1 }}>{list.truncated}</Text>}
              <Field label="Name" required><Input aria-label="Recipe name" value={name} onChange={(_, d) => setName(d.value)} maxLength={80} /></Field>
              <Field label="What it is for (optional)"><Textarea aria-label="Recipe description" rows={2} value={description} onChange={(_, d) => setDescription(d.value)} maxLength={500} /></Field>
              <Field label="A test command (optional)" hint="One line that tests the project. It runs only when you press Run on the recipe, after showing it in full, in a sandbox with a copy of the files, no network and no node_modules, so use something that works offline, for example: test -f CLAUDE.md && grep -q Hello src/index.html">
                <Input aria-label="Recipe test command" value={command} onChange={(_, d) => setCommand(d.value)} maxLength={500} />
              </Field>
            </>}
          </DialogContent>
          <DialogActions>
            <Button appearance="secondary" onClick={onClose}>{saved ? 'Close' : 'Cancel'}</Button>
            {!saved && <Button appearance="primary" disabled={busy || !list || !name.trim() || !ticks.length} onClick={() => void save()}>{busy ? 'Saving…' : 'Save'}</Button>}
          </DialogActions>
        </DialogBody>
      </DialogSurface>
    </Dialog>
  );
}
