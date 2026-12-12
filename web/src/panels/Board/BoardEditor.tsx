import '@excalidraw/excalidraw/index.css';
import { forwardRef, useCallback, useEffect, useImperativeHandle, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { Excalidraw, CaptureUpdateAction, exportToBlob, getSceneVersion, restoreElements, serializeAsJSON } from '@excalidraw/excalidraw';
import type { ExcalidrawImperativeAPI, BinaryFiles, AppState } from '@excalidraw/excalidraw/types';
import type { ExcalidrawElement } from '@excalidraw/excalidraw/element/types';
import { api, ApiError } from '../../lib/api';
import { openExternal } from '../../lib/links';
import { useApp } from '../../store/app';

export type SaveStatus = 'loading' | 'saved' | 'saving' | 'dirty' | 'reloaded' | 'conflict' | 'error';

export interface EditorHandle {
  /** Save any pending edits now; resolves when the disk copy is current (or false if a conflict blocks it). */
  flush(): Promise<boolean>;
  /** PNG of the whole board as base64 (no data: prefix). */
  exportPng(theme: 'dark' | 'light'): Promise<string>;
}

interface Scene { elements: ExcalidrawElement[]; appState?: Record<string, unknown>; files?: BinaryFiles }
interface ReadResp { scene: Scene; hash: string }
interface Theirs { scene: Scene; hash: string }

const AUTOSAVE_MS = 800;

/** Version fingerprint of the content that matters: element versions (including deleted ones) and image files. appState is ignored. */
function contentKey(elements: readonly ExcalidrawElement[], files: BinaryFiles): string {
  return `${getSceneVersion(elements)}:${elements.length}:${Object.keys(files ?? {}).length}`;
}

function toBase64(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result).replace(/^data:[^,]*,/, ''));
    r.onerror = () => reject(r.error);
    r.readAsDataURL(blob);
  });
}

/**
 * Excalidraw's Library sidebar has a "Browse libraries" link that opens its library site with a named target and no
 * rel, so that tab keeps a handle on this window (window.opener) and could send it to a look-alike page later. Apache's
 * Cross-Origin-Opener-Policy (same-origin-allow-popups) leaves windows CodeWorks opens itself alone, so the link opens
 * the way other links do instead (Settings › Open links in), which never gives the new window a handle.
 */
function openLibrariesWithoutHandle(e: React.MouseEvent) {
  const a = e.target instanceof Element ? e.target.closest('a.library-menu-browse-button') : null;
  if (!(a instanceof HTMLAnchorElement) || !a.href) return;
  e.preventDefault();
  openExternal(a.href, useApp.getState().settings?.linkTarget ?? 'window');
}

interface Props {
  project: string;
  name: string;
  theme: 'dark' | 'light';
  onStatus(s: SaveStatus, detail?: string): void;
  /** Gets the live Excalidraw API once it exists (the board's side panels and tools use it). */
  /** The editor's API when Excalidraw is ready; (null, its old API) when the editor goes away. */
  onApi?(api: ExcalidrawImperativeAPI | null, gone?: ExcalidrawImperativeAPI | null): void;
  /** Rendered inside Excalidraw (MainMenu, Sidebar, Footer customisations). */
  children?: ReactNode;
  /** Rendered over the canvas, outside the zoom correction (floating panels such as the style panel). */
  overlay?: ReactNode;
}

const BoardEditor = forwardRef<EditorHandle, Props>(function BoardEditor({ project, name, theme, onStatus, onApi, children, overlay }, ref) {
  const [initial, setInitial] = useState<ReadResp | null>(null);
  const [loadError, setLoadError] = useState('');
  const [theirs, setTheirs] = useState<Theirs | null>(null);
  const apiRef = useRef<ExcalidrawImperativeAPI | null>(null);
  const lastHash = useRef('');            // hash of the disk version we last saved or loaded
  const baseline = useRef<string | null>(null); // contentKey of the last saved/loaded content
  const latestKey = useRef('');
  const dirty = useRef(false);
  const saving = useRef(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const conflict = useRef(false);
  const statusRef = useRef(onStatus);
  statusRef.current = onStatus;

  const fileKey = `${project}:docs/design/${name}.excalidraw`;
  const version = useApp((s) => s.fileVersions[fileKey] ?? 0);
  const seenVersion = useRef(version);

  // Initial load.
  useEffect(() => {
    let live = true;
    statusRef.current('loading');
    api<ReadResp>(`/api/boards/read?project=${encodeURIComponent(project)}&name=${encodeURIComponent(name)}`)
      .then((r) => { if (!live) return; lastHash.current = r.hash; setInitial(r); statusRef.current('saved'); })
      .catch((e: Error) => { if (live) { setLoadError(e.message); statusRef.current('error', e.message); } });
    return () => { live = false; };
  }, [project, name]);

  // The latest scene as Excalidraw last reported it. Saves use THIS, not the live API: when the editor is closed
  // (board switch, worksheet switch, docking) Excalidraw empties its scene before our "save on leave" runs, and
  // reading it then saved an empty board.
  const lastScene = useRef<{ elements: readonly ExcalidrawElement[]; appState: AppState; files: BinaryFiles } | null>(null);
  const mounted = useRef(true);
  const snapshot = useCallback(() => {
    const a = apiRef.current;
    const cur = lastScene.current ?? (a ? { elements: a.getSceneElementsIncludingDeleted(), appState: a.getAppState(), files: a.getFiles() } : null);
    if (!cur) return null;
    // serializeAsJSON drops deleted elements, unused files and transient appState: the standard .excalidraw format.
    return { scene: JSON.parse(serializeAsJSON(cur.elements, cur.appState, cur.files, 'local')) as Scene, key: contentKey(cur.elements, cur.files) };
  }, []);

  const save = useCallback(async (): Promise<boolean> => {
    if ((!apiRef.current && !lastScene.current) || conflict.current) return !conflict.current;
    if (saving.current) return false;
    if (timer.current) { clearTimeout(timer.current); timer.current = null; }
    if (!dirty.current) return true;
    const snap = snapshot();
    if (!snap) return false;
    const { scene, key } = snap;
    saving.current = true;
    statusRef.current('saving');
    try {
      const r = await api<{ hash: string }>('/api/boards/write', { method: 'PUT', body: { project, name, scene, baseHash: lastHash.current } });
      lastHash.current = r.hash;
      baseline.current = key;
      if (latestKey.current === key) { dirty.current = false; statusRef.current('saved'); }
      else { dirty.current = true; statusRef.current('dirty'); if (mounted.current) timer.current = setTimeout(() => void save(), AUTOSAVE_MS); }
      return true;
    } catch (e) {
      if (e instanceof ApiError && e.status === 409) {
        // The error body is only a message; fetch the current disk version to offer "load theirs".
        const cur = await api<ReadResp>(`/api/boards/read?project=${encodeURIComponent(project)}&name=${encodeURIComponent(name)}`).catch(() => null);
        conflict.current = true;
        setTheirs(cur ? { scene: cur.scene, hash: cur.hash } : { scene: { elements: [] }, hash: '' });
        statusRef.current('conflict');
        return false;
      }
      statusRef.current('error', (e as Error).message);
      if (mounted.current) timer.current = setTimeout(() => void save(), 5000); // no retries from a closed editor
      return false;
    } finally { saving.current = false; }
  }, [project, name, snapshot]);

  const onChange = useCallback((elements: readonly ExcalidrawElement[], appState: AppState, files: BinaryFiles) => {
    lastScene.current = { elements, appState, files };
    const key = contentKey(elements, files);
    latestKey.current = key;
    if (baseline.current === null) { baseline.current = key; return; } // first callback after load: nothing edited yet
    if (key === baseline.current) {
      if (dirty.current && !conflict.current) { dirty.current = false; if (timer.current) clearTimeout(timer.current); statusRef.current('saved'); }
      return;
    }
    dirty.current = true;
    if (conflict.current) return;
    statusRef.current('dirty');
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => void save(), AUTOSAVE_MS);
  }, [save]);

  const applyScene = useCallback((scene: Scene, hash: string) => {
    const a = apiRef.current;
    if (!a) return;
    if (scene.files && Object.keys(scene.files).length) a.addFiles(Object.values(scene.files));
    const elements = restoreElements(scene.elements, null, { refreshDimensions: false, repairBindings: true });
    // No appState: the viewport (scroll/zoom) is preserved. NEVER keeps the disk reload out of the undo history.
    a.updateScene({ elements, captureUpdate: CaptureUpdateAction.NEVER });
    lastHash.current = hash;
    const key = contentKey(a.getSceneElementsIncludingDeleted(), a.getFiles());
    baseline.current = key; latestKey.current = key;
    dirty.current = false; conflict.current = false;
    if (timer.current) { clearTimeout(timer.current); timer.current = null; }
    setTheirs(null);
  }, []);

  // Live reload when the watcher says the file changed on disk.
  useEffect(() => {
    if (version === seenVersion.current) return;
    seenVersion.current = version;
    let live = true;
    api<ReadResp>(`/api/boards/read?project=${encodeURIComponent(project)}&name=${encodeURIComponent(name)}`).then((r) => {
      if (!live || r.hash === lastHash.current) return; // our own save, or already loaded
      if (dirty.current || saving.current || conflict.current) {
        conflict.current = true; setTheirs({ scene: r.scene, hash: r.hash }); statusRef.current('conflict');
        return;
      }
      applyScene(r.scene, r.hash);
      statusRef.current('reloaded');
    }).catch(() => undefined);
    return () => { live = false; };
  }, [version, project, name, applyScene]);

  // Leaving this board (switching board/project, closing the panel) must not drop the last edits: flush them.
  const saveRef = useRef(save);
  saveRef.current = save;
  // Excalidraw turns pointer positions into scene positions with the canvas offsets it measured last, and it only
  // re-measures when its own size changes. The canvas can move without resizing (a floating window dragged, the
  // toolbar above it wrapping onto another row), so check its place as the pointer moves over it (always before a
  // click) and have Excalidraw re-measure when it moved.
  const lastRect = useRef('');
  const syncOffsets = useCallback(() => {
    const r = outer.current?.getBoundingClientRect();
    if (!r) return;
    const key = `${Math.round(r.left)},${Math.round(r.top)},${Math.round(r.width)},${Math.round(r.height)}`;
    if (key === lastRect.current) return;
    lastRect.current = key;
    apiRef.current?.refresh();
  }, []);

  // A layout-effect cleanup runs before Excalidraw's own unmount; the save uses lastScene either way.
  const onApiRef = useRef(onApi);
  onApiRef.current = onApi;
  useLayoutEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      onApiRef.current?.(null, apiRef.current); // this editor is gone: tools and the drawing inbox must not use its API
      if (timer.current) { clearTimeout(timer.current); timer.current = null; }
      if (dirty.current && !conflict.current && !saving.current) void saveRef.current();
    };
  }, []);

  // Warn before closing the tab with unsaved edits, and try to flush.
  useEffect(() => {
    const h = (e: BeforeUnloadEvent) => { if (dirty.current) { void save(); e.preventDefault(); } };
    window.addEventListener('beforeunload', h);
    return () => window.removeEventListener('beforeunload', h);
  }, [save]);

  useImperativeHandle(ref, () => ({
    async flush() {
      for (let i = 0; i < 20 && saving.current; i++) await new Promise((r) => setTimeout(r, 100));
      return await save();
    },
    async exportPng(t) {
      const a = apiRef.current;
      if (!a) throw new Error('Board is not ready');
      const elements = a.getSceneElements();
      if (!elements.length) throw new Error('The board is empty');
      const blob = await exportToBlob({
        elements, files: a.getFiles(), mimeType: 'image/png',
        appState: { exportBackground: true, exportWithDarkMode: t === 'dark', viewBackgroundColor: '#ffffff', exportScale: 2 },
        exportPadding: 24,
      });
      return await toBase64(blob);
    },
  }), [save]);

  const keepMine = async () => {
    const cur = await api<ReadResp>(`/api/boards/read?project=${encodeURIComponent(project)}&name=${encodeURIComponent(name)}`).catch(() => null);
    if (cur) lastHash.current = cur.hash;
    conflict.current = false; dirty.current = true; setTheirs(null);
    await save();
  };
  const loadTheirs = () => { if (theirs) { applyScene(theirs.scene, theirs.hash); statusRef.current('reloaded'); } };

  // CodeWorks zooms the page (bigger text on a very wide screen) and each window has its own text size; Excalidraw does not
  // account for CSS zoom, so clicks landed ~20% off. Measure the zoom around the board and cancel it for Excalidraw only.
  const outer = useRef<HTMLDivElement>(null);
  const [z, setZ] = useState(1);
  useLayoutEffect(() => {
    const el = outer.current;
    if (!el) return;
    const measure = () => {
      if (!el.offsetWidth) return;
      const nz = Math.round((el.getBoundingClientRect().width / el.offsetWidth) * 1000) / 1000;
      setZ((cur) => (Math.abs(nz - cur) > 0.005 ? nz : cur));
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [initial]);
  useEffect(() => { apiRef.current?.refresh(); }, [z]);

  if (loadError) return <div className="empty"><h3>Could not open this board</h3><p>{loadError}</p></div>;
  if (!initial) return <div className="empty">Loading board…</div>;

  const initialData = {
    elements: initial.scene.elements ?? [],
    appState: { ...(initial.scene.appState ?? {}), collaborators: new Map() },
    files: initial.scene.files ?? {},
    scrollToContent: true,
  };

  return (
    <div className="board-canvas" ref={outer} onPointerEnter={syncOffsets} onPointerMoveCapture={syncOffsets}>
      {/* Chrome resolves percentages inside a zoomed element in its own (zoomed) units, so 100% already fills the box. */}
      <div className="board-unzoom" data-testid="board-unzoom" style={{ zoom: 1 / z, width: '100%', height: '100%' }} onClickCapture={openLibrariesWithoutHandle}>
      {theirs ? (
        <div className="board-banner" role="alert">
          <span>Changed on disk. Someone (probably Claude) edited this board while you had unsaved changes.</span>
          <button className="btn sm" onClick={() => void keepMine()}>Keep mine</button>
          <button className="btn sm" onClick={loadTheirs} disabled={!theirs.hash}>Load theirs</button>
        </div>
      ) : null}
      <Excalidraw
        initialData={initialData}
        theme={theme}
        onChange={onChange}
        excalidrawAPI={(a) => {
          apiRef.current = a;
          onApi?.(a);
          if (localStorage.getItem('cw-e2e') === '1') (window as unknown as Record<string, unknown>).__cwExcalidrawAPI = a; // e2e hook only
        }}
        UIOptions={{ canvasActions: { saveToActiveFile: false, loadScene: false, export: false, saveAsImage: true } }}
      >{children}</Excalidraw>
      </div>
      {overlay}
    </div>
  );
});

export default BoardEditor;
