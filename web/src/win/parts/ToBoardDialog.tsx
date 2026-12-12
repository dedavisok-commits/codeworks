import { useEffect, useState } from 'react';
import { Button, Dialog, DialogActions, DialogBody, DialogContent, DialogSurface, DialogTitle, Field, Input, MessageBar, MessageBarBody, Radio, RadioGroup, Select, Spinner, Switch, Text, tokens } from '@fluentui/react-components';
import { api } from '../../lib/api';
import { openPanel } from '../../layout/dock';
import type { SessionView } from '../../lib/types';
import { useApp } from '../../store/app';
import { projectOfCwd } from './folderBrowser';

/** What the boards route accepts as a board name. */
export const BOARD_NAME_RE = /^[a-z0-9][a-z0-9 _-]{0,60}$/i;

/** A board name from a page title (or its address): letters, digits, spaces, "-" and "_"; not one already taken. */
export function boardNameFor(title: string, url: string, taken: string[]): string {
  let host = '';
  try { const u = new URL(url); host = `${u.hostname}${u.pathname === '/' ? '' : u.pathname}`; } catch { /* not an address */ }
  let base = (title.trim() || host).replace(/[^a-z0-9 _-]+/gi, ' ').replace(/\s+/g, ' ').trim().replace(/^[^a-z0-9]+/i, '').slice(0, 50).trim();
  if (!base) base = 'page';
  const used = new Set(taken.map((t) => t.toLowerCase()));
  if (!used.has(base.toLowerCase())) return base;
  for (let n = 2; ; n++) if (!used.has(`${base} ${n}`.toLowerCase())) return `${base} ${n}`;
}

/**
 * The Browser window's "To Design board": capture the page as this window shows it (logged in, scrolled, dialogs
 * open; nothing is reloaded) and draw it on a new or existing board of the session's project, where it can be
 * rearranged and sent back to Claude as a change list.
 */
export default function ToBoardDialog({ session, winId, title, url, onClose, onSent }: {
  session: SessionView; winId: string; title: string; url: string; onClose(): void; onSent(board: string): void;
}) {
  const projects = useApp((a) => a.projects);
  // Boards belong to a project: a folder session (its folder isn't in one) has none to send the page to.
  const project = projectOfCwd(projects, session.cwd)?.path ?? null;
  const [boards, setBoards] = useState<string[] | null>(null);
  const [target, setTarget] = useState<'new' | 'existing'>('new');
  const [name, setName] = useState('');
  const [existing, setExisting] = useState('');
  const [whole, setWhole] = useState(true);
  const [shot, setShot] = useState(true);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');

  useEffect(() => {
    if (!project) return;
    let live = true;
    api<{ boards: Array<{ name: string }> }>(`/api/boards?project=${encodeURIComponent(project)}`)
      .then((r) => { if (!live) return; const names = r.boards.map((b) => b.name); setBoards(names); setExisting(names[0] ?? ''); setName(boardNameFor(title, url, names)); })
      .catch(() => { if (live) { setBoards([]); setName(boardNameFor(title, url, [])); } });
    return () => { live = false; };
  }, [project, title, url]);

  const board = target === 'new' ? name.trim() : existing;
  const nameProblem = target === 'new' && name.trim() && !BOARD_NAME_RE.test(name.trim()) ? 'Use letters, digits, spaces, "-" and "_" (up to 61 characters).'
    : target === 'new' && boards?.some((b) => b.toLowerCase() === name.trim().toLowerCase()) ? 'There is already a board with that name: pick it under "An existing board", or change the name.' : '';

  const send = async () => {
    if (!project || !board || nameProblem || busy) return;
    setBusy(true); setErr('');
    try {
      // Capture first: a page that can't be read shouldn't leave an empty new board behind.
      const capture = await api<{ nodes: unknown[] }>('/api/browser/capture', { body: { session: session.id, win: winId, fullPage: whole, screenshot: shot } });
      if (target === 'new') await api('/api/boards/create', { body: { project, name: board, template: 'blank' } });
      openPanel('board', { project, name: board, capture: { capture, includeScreenshot: shot } });
      onSent(board);
      onClose();
    } catch (e) { setErr((e as Error).message); } finally { setBusy(false); }
  };

  if (!project) return (
    <Dialog open onOpenChange={(_, d) => { if (!d.open) onClose(); }}>
      <DialogSurface aria-label="Send this page to a Design board" style={{ maxWidth: 560 }}>
        <DialogBody>
          <DialogTitle>Send this page to a Design board</DialogTitle>
          <DialogContent style={{ display: 'grid', gap: 8 }} data-testid="not-a-project">
            <Text weight="semibold">This folder isn't a project</Text>
            <Text>Design boards belong to a project, and this session's folder, {session.cwd}, isn't in one. Start a session in a project to draw this page on one of its boards.</Text>
          </DialogContent>
          <DialogActions><Button appearance="primary" onClick={onClose}>Close</Button></DialogActions>
        </DialogBody>
      </DialogSurface>
    </Dialog>
  );
  return (
    <Dialog open onOpenChange={(_, d) => { if (!d.open && !busy) onClose(); }}>
      <DialogSurface aria-label="Send this page to a Design board" style={{ maxWidth: 560 }}>
        <DialogBody>
          <DialogTitle>Send this page to a Design board</DialogTitle>
          <DialogContent style={{ display: 'grid', gap: 12 }}>
            <Text>Draws the page exactly as this window shows it (logged in, scrolled, any dialog open) as shapes you can move,
              resize, relabel and delete. Then use "Send changes to Claude" on the board.</Text>
            {boards === null ? <Spinner size="tiny" label="Loading the boards…" /> : (
              <RadioGroup value={target} onChange={(_, d) => setTarget(d.value as 'new' | 'existing')} aria-label="Which board">
                <Radio value="new" label="A new board" />
                {target === 'new' && (
                  <Field validationState={nameProblem ? 'error' : 'none'} validationMessage={nameProblem || undefined} style={{ marginLeft: 28 }}>
                    <Input value={name} onChange={(_, d) => setName(d.value)} aria-label="New board name" disabled={busy}
                      onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); void send(); } }} />
                  </Field>
                )}
                <Radio value="existing" label="An existing board" disabled={!boards.length} />
                {target === 'existing' && (
                  <Select value={existing} onChange={(_, d) => setExisting(d.value)} aria-label="Existing board" disabled={busy} style={{ marginLeft: 28 }}>
                    {boards.map((b) => <option key={b} value={b}>{b}</option>)}
                  </Select>
                )}
              </RadioGroup>
            )}
            <Switch checked={whole} onChange={(_, d) => setWhole(d.checked)} disabled={busy}
              label={whole ? 'Whole page (from the top, up to 8000 px)' : 'Just what is visible in the window'} />
            <Switch checked={shot} onChange={(_, d) => setShot(d.checked)} disabled={busy} label="Faint screenshot underneath, for reference" />
            <Text size={200} style={{ color: tokens.colorNeutralForeground3 }}>Project: {project}</Text>
            {err && <MessageBar intent="error"><MessageBarBody>{err}</MessageBarBody></MessageBar>}
          </DialogContent>
          <DialogActions>
            <Button onClick={onClose} disabled={busy}>Cancel</Button>
            <Button appearance="primary" onClick={() => void send()} disabled={busy || !board || !!nameProblem || boards === null}>
              {busy ? 'Capturing…' : 'Send to board'}
            </Button>
          </DialogActions>
        </DialogBody>
      </DialogSurface>
    </Dialog>
  );
}
