import { useCallback, useEffect, useRef, useState } from 'react';
import {
  Button, Text, Slider, Spinner, MessageBar, MessageBarBody, Tooltip, tokens,
  Dialog, DialogSurface, DialogBody, DialogTitle, DialogContent, DialogActions,
} from '@fluentui/react-components';
import { api } from '../../lib/api';
import { useApp } from '../../store/app';

export interface HistoryVersion { id: string; ts: number; bytes: number; elements: number | null; hash: string }
interface Scene { elements: unknown[]; appState?: Record<string, unknown>; files?: Record<string, unknown> }

interface Props {
  project: string;
  name: string;
  /** Called after a successful restore with the restored scene and its disk hash (the editor reloads from these). */
  onRestore(scene: Scene, hash: string): void;
  /** Save the editor's pending edits before restoring (false: they could not be saved, so don't restore over them). */
  beforeRestore?(): Promise<boolean>;
  onClose(): void;
  /** Optional: change it (e.g. after each save) to re-fetch the version list. External edits re-fetch on their own. */
  refreshKey?: unknown;
}

const MIN = 60_000;

/** '5 min ago', 'today 3:12 PM', 'yesterday 3:12 PM', 'Mon 3:12 PM', 'Oct 3, 3:12 PM', 'Oct 3, 2025, 3:12 PM'. */
export function relativeTime(ts: number, now = Date.now()): string {
  const d = new Date(ts);
  const ago = now - ts;
  if (ago < MIN) return 'just now';
  if (ago < 60 * MIN) return `${Math.floor(ago / MIN)} min ago`;
  const time = d.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
  const day = (x: Date) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
  const days = Math.round((day(new Date(now)) - day(d)) / 86_400_000);
  if (days === 0) return `today ${time}`;
  if (days === 1) return `yesterday ${time}`;
  if (days > 1 && days < 7) return `${d.toLocaleDateString(undefined, { weekday: 'short' })} ${time}`;
  const sameYear = d.getFullYear() === new Date(now).getFullYear();
  return `${d.toLocaleDateString(undefined, { month: 'short', day: 'numeric', ...(sameYear ? {} : { year: 'numeric' }) })}, ${time}`;
}

const sizeOf = (b: number) => (b < 1024 ? `${b} B` : b < 1024 * 1024 ? `${(b / 1024).toFixed(0)} KB` : `${(b / 1024 / 1024).toFixed(1)} MB`);
const countOf = (n: number | null) => (n === null ? 'unreadable' : `${n} element${n === 1 ? '' : 's'}`);
const q = (o: Record<string, string>) => new URLSearchParams(o).toString();

/** Side panel: a board's saved versions, a timeline slider to scrub through them, a live preview, and restore. */
export default function BoardHistory({ project, name, onRestore, beforeRestore, onClose, refreshKey }: Props) {
  const theme = useApp((s) => s.settings?.theme ?? 'dark');
  const fileVersion = useApp((s) => s.fileVersions[`${project}:docs/design/${name}.excalidraw`] ?? 0);
  const [versions, setVersions] = useState<HistoryVersion[] | null>(null);
  const [sel, setSel] = useState(0); // index into versions (0 = newest)
  const [err, setErr] = useState('');
  const [previewErr, setPreviewErr] = useState('');
  const [previewBusy, setPreviewBusy] = useState(false);
  const [confirm, setConfirm] = useState(false);
  const [restoring, setRestoring] = useState(false);
  const [reload, setReload] = useState(0);
  const previewRef = useRef<HTMLDivElement>(null);
  const scenes = useRef(new Map<string, Scene>()); // version id -> scene (versions never change once stored)
  const selectedId = useRef<string | null>(null);

  // Another board: forget the previous one's versions and cached scenes (runs before the fetch below).
  useEffect(() => { scenes.current.clear(); selectedId.current = null; setVersions(null); setSel(0); }, [project, name]);

  // Version list: on open, after external edits, on refreshKey, on the Refresh button. Keeps the selected version.
  useEffect(() => {
    let live = true;
    api<{ versions: HistoryVersion[] }>(`/api/boards/history?${q({ project, name })}`)
      .then((r) => {
        if (!live) return;
        setErr('');
        setVersions(r.versions);
        const keep = r.versions.findIndex((v) => v.id === selectedId.current);
        setSel(keep >= 0 ? keep : 0);
      })
      .catch((e: Error) => { if (live) setErr(e.message); });
    return () => { live = false; };
  }, [project, name, fileVersion, refreshKey, reload]);

  const current = versions?.[sel] ?? null;
  selectedId.current = current?.id ?? null;

  const loadScene = useCallback(async (id: string): Promise<Scene> => {
    const hit = scenes.current.get(id);
    if (hit) return hit;
    const r = await api<{ scene: Scene; hash: string }>(`/api/boards/history/version?${q({ project, name, id })}`);
    scenes.current.set(id, r.scene);
    return r.scene;
  }, [project, name]);

  // Live preview of the selected version, debounced so dragging the slider only renders where it stops.
  useEffect(() => {
    const box = previewRef.current;
    if (!current || !box) return;
    let live = true;
    setPreviewBusy(true);
    const t = setTimeout(() => {
      void (async () => {
        try {
          const [scene, ex] = await Promise.all([loadScene(current.id), import('@excalidraw/excalidraw')]);
          type Els = Parameters<typeof ex.exportToSvg>[0]['elements'];
          const elements = ex.restoreElements(scene.elements as Els, null).filter((e) => !e.isDeleted);
          const svg = await ex.exportToSvg({
            elements,
            appState: { ...(scene.appState ?? {}), exportBackground: true, exportWithDarkMode: theme === 'dark', exportPadding: 16 },
            files: (scene.files ?? null) as Parameters<typeof ex.exportToSvg>[0]['files'],
          });
          if (!live) return;
          svg.removeAttribute('width');
          svg.removeAttribute('height');
          svg.style.width = '100%';
          svg.style.height = '100%';
          box.replaceChildren(svg);
          setPreviewErr('');
        } catch (e) {
          if (live) { box.replaceChildren(); setPreviewErr((e as Error).message || 'Preview failed'); }
        } finally {
          if (live) setPreviewBusy(false);
        }
      })();
    }, 150);
    return () => { live = false; clearTimeout(t); };
  }, [current, theme, loadScene]);

  const restore = async () => {
    if (!current) return;
    setRestoring(true);
    try {
      // The last edits (autosave runs ~1 s after drawing stops) must be on disk first: the restore keeps what is on disk
      // in history, and reloading the editor would otherwise drop them.
      if (beforeRestore && !(await beforeRestore())) {
        setConfirm(false);
        setErr('Your latest edits could not be saved yet (or the board changed on disk), so nothing was restored. Resolve that first, then restore.');
        return;
      }
      const r = await api<{ hash: string; scene: Scene }>('/api/boards/restore', { body: { project, name, id: current.id } });
      setConfirm(false);
      onRestore(r.scene, r.hash);
      selectedId.current = null; // the restored content is now current; the list gains the version it replaced
      setReload((n) => n + 1);
    } catch (e) {
      setConfirm(false);
      setErr((e as Error).message);
    } finally {
      setRestoring(false);
    }
  };

  const n = versions?.length ?? 0;
  const border = `1px solid ${tokens.colorNeutralStroke2}`;

  return (
    <aside aria-label={`Version history of ${name}`} style={{
      display: 'flex', flexDirection: 'column', width: 320, maxWidth: '100%', height: '100%', minHeight: 0, overflowY: 'auto',
      background: tokens.colorNeutralBackground2, color: tokens.colorNeutralForeground1, borderLeft: border,
    }}>
      <header style={{ display: 'flex', alignItems: 'center', gap: 4, padding: '8px 8px 8px 12px', borderBottom: border }}>
        <Text weight="semibold" style={{ flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>History: {name}</Text>
        <Tooltip content="Refresh the list" relationship="label"><Button appearance="subtle" size="small" onClick={() => setReload((x) => x + 1)}>↻</Button></Tooltip>
        <Tooltip content="Close history" relationship="label"><Button appearance="subtle" size="small" onClick={onClose}>✕</Button></Tooltip>
      </header>

      {err && <MessageBar intent="error" style={{ margin: 8 }}><MessageBarBody>{err}</MessageBarBody></MessageBar>}
      {!versions && !err && <Spinner size="small" label="Loading versions…" style={{ padding: 16 }} />}
      {versions && n === 0 && (
        <Text style={{ padding: 12, color: tokens.colorNeutralForeground3 }}>
          No saved versions yet. A version is kept each time this board is saved over, renamed, restored or deleted.
        </Text>
      )}

      {current && (
        <div style={{ display: 'grid', gap: 8, padding: 12, borderBottom: border }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8 }}>
            <Text size={200} style={{ color: tokens.colorNeutralForeground3 }}>Oldest</Text>
            <Text size={200} style={{ color: tokens.colorNeutralForeground3 }}>Newest</Text>
          </div>
          {/* Timeline: left is oldest, right is newest; the list below is newest first. */}
          <Slider
            aria-label="Timeline"
            aria-valuetext={relativeTime(current.ts)}
            min={0} max={Math.max(n - 1, 1)} step={1} disabled={n < 2}
            value={n - 1 - sel}
            onChange={(_, d) => setSel(n - 1 - d.value)}
            style={{ width: '100%' }}
          />
          <div>
            <Text weight="semibold" title={new Date(current.ts).toLocaleString()}>{relativeTime(current.ts)}</Text>
            <Text size={200} style={{ color: tokens.colorNeutralForeground3, display: 'block' }}>
              {countOf(current.elements)} · {sizeOf(current.bytes)} · version {n - sel} of {n}
            </Text>
          </div>
          <div style={{
            position: 'relative', height: 'clamp(90px, calc(22dvh / var(--cw-scale, 1)), 200px)', flexShrink: 1, borderRadius: tokens.borderRadiusMedium, border, overflow: 'hidden',
            background: tokens.colorNeutralBackground3,
          }}>
            <div ref={previewRef} aria-label="Preview of the selected version" role="img" style={{ width: '100%', height: '100%' }} />
            {previewBusy && <Spinner size="tiny" style={{ position: 'absolute', top: 8, right: 8 }} />}
            {previewErr && <Text size={200} style={{ position: 'absolute', inset: 0, display: 'grid', placeItems: 'center', padding: 8, color: tokens.colorPaletteRedForeground1 }}>Can't preview: {previewErr}</Text>}
          </div>
          <Button appearance="primary" disabled={restoring} onClick={() => setConfirm(true)}>Restore this version</Button>
        </div>
      )}

      {versions && n > 0 && (
        <div role="listbox" aria-label="Versions" style={{ flex: '1 0 160px', minHeight: 160, overflowY: 'auto', padding: 4 }}>
          {versions.map((v, i) => {
            const on = i === sel;
            return (
              <button
                key={v.id} role="option" aria-selected={on} onClick={() => setSel(i)}
                title={new Date(v.ts).toLocaleString()}
                style={{
                  display: 'flex', width: '100%', justifyContent: 'space-between', gap: 8, padding: '6px 8px', margin: '1px 0',
                  border: 'none', borderRadius: tokens.borderRadiusMedium, cursor: 'pointer', textAlign: 'left', font: 'inherit',
                  color: on ? tokens.colorNeutralForeground1Selected : tokens.colorNeutralForeground1,
                  background: on ? tokens.colorSubtleBackgroundSelected : 'transparent',
                  outlineOffset: -2,
                }}
              >
                <Text size={300}>{relativeTime(v.ts)}</Text>
                <Text size={200} style={{ color: tokens.colorNeutralForeground3 }}>{countOf(v.elements)}</Text>
              </button>
            );
          })}
        </div>
      )}

      <Dialog open={confirm} onOpenChange={(_, d) => !restoring && setConfirm(d.open)}>
        <DialogSurface>
          <DialogBody>
            <DialogTitle>Restore this version?</DialogTitle>
            <DialogContent>
              {current && <>The board “{name}” will be replaced with the version from {relativeTime(current.ts)} ({countOf(current.elements)}).
                What is on the board now is kept in history first, so you can switch back.</>}
            </DialogContent>
            <DialogActions>
              <Button appearance="secondary" disabled={restoring} onClick={() => setConfirm(false)}>Cancel</Button>
              <Button appearance="primary" disabled={restoring} onClick={() => void restore()}>{restoring ? 'Restoring…' : 'Restore'}</Button>
            </DialogActions>
          </DialogBody>
        </DialogSurface>
      </Dialog>
    </aside>
  );
}
