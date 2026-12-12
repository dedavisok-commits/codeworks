import { useCallback, useEffect, useRef, useState } from 'react';
import {
  Button, Input, Menu, MenuDivider, MenuItem, MenuList, MenuPopover, MenuTrigger, Spinner, Switch, Text, Tooltip, makeStyles,
  mergeClasses, tokens,
} from '@fluentui/react-components';
import {
  Add20Regular, ArrowDownload20Regular, Copy20Regular, Cursor20Regular, Frame20Regular, MoreHorizontal20Regular, Rename20Regular,
  Send20Regular, SlidePlay20Regular, ZoomFit20Regular,
} from '@fluentui/react-icons';
import type { ExcalidrawFrameLikeElement } from '@excalidraw/excalidraw/element/types';
import type { ExcalidrawImperativeAPI } from '@excalidraw/excalidraw/types';
import { api as http } from '../../lib/api';
import { downloadName, frameChildren, frameLabel, frameSignature, framesInOrder, renameFrame, type El } from './sceneOps';
import { applyScene, guardKeys, loadExcalidraw, stopKeys, useSceneSelector, type BoardToolProps } from './StylePanel';
import Presenter from './Presenter';

/**
 * The board's frames (Excalidraw frames, tool key F) as a list in reading order: click to zoom to one, rename,
 * present from it, download it as PNG or SVG (light or dark), copy it as PNG, or hand a PNG of it to Claude.
 */
export interface FramesPanelProps extends BoardToolProps {
  className?: string;
  style?: React.CSSProperties;
}

interface Row { id: string; label: string; name: string | null; items: number; sig: string; selected: boolean }
const sameRows = (a: Row[], b: Row[]) => JSON.stringify(a) === JSON.stringify(b);
const PREVIEWS_KEY = 'cw-board-frame-previews';
const MAX_PREVIEWS = 80;

const useStyles = makeStyles({
  root: {
    display: 'flex', flexDirection: 'column', minHeight: 0, maxHeight: '100%', width: '280px', boxSizing: 'border-box',
    background: tokens.colorNeutralBackground1, color: tokens.colorNeutralForeground1, border: `1px solid ${tokens.colorNeutralStroke2}`,
    borderRadius: tokens.borderRadiusLarge, boxShadow: tokens.shadow16, overflow: 'hidden', fontSize: tokens.fontSizeBase200,
  },
  header: {
    display: 'flex', alignItems: 'center', gap: '6px', padding: '4px 4px 4px 10px', minHeight: '36px', boxSizing: 'border-box',
    background: tokens.colorNeutralBackground2, borderBottom: `1px solid ${tokens.colorNeutralStroke2}`,
  },
  title: { fontWeight: tokens.fontWeightSemibold, fontSize: tokens.fontSizeBase300 },
  count: { color: tokens.colorNeutralForeground2, flex: 1 },
  list: { overflowY: 'auto', padding: '6px', display: 'grid', gap: '4px', alignContent: 'start' },
  row: {
    display: 'flex', alignItems: 'center', gap: '2px', borderRadius: tokens.borderRadiusMedium, border: '1px solid transparent',
    ':hover': { background: tokens.colorNeutralBackground1Hover },
  },
  rowOn: { border: `1px solid ${tokens.colorBrandStroke1}`, background: tokens.colorBrandBackground2, ':hover': { background: tokens.colorBrandBackground2Hover } },
  main: {
    flex: 1, minWidth: 0, display: 'flex', alignItems: 'center', gap: '8px', padding: '6px', border: 'none', background: 'transparent',
    color: 'inherit', font: 'inherit', textAlign: 'left', cursor: 'pointer', borderRadius: tokens.borderRadiusMedium,
    ':focus-visible': { outline: `2px solid ${tokens.colorStrokeFocus2}` },
  },
  num: {
    flexShrink: 0, minWidth: '22px', height: '22px', borderRadius: '999px', display: 'grid', placeItems: 'center', fontSize: '12px',
    fontWeight: tokens.fontWeightSemibold, background: tokens.colorNeutralBackground3, color: tokens.colorNeutralForeground1,
  },
  thumb: {
    flexShrink: 0, width: '72px', height: '48px', borderRadius: '4px', overflow: 'hidden', display: 'grid', placeItems: 'center',
    border: `1px solid ${tokens.colorNeutralStroke2}`, background: tokens.colorNeutralBackground3,
    '& > img': { maxWidth: '100%', maxHeight: '100%', objectFit: 'contain', display: 'block' },
  },
  text: { minWidth: 0, display: 'grid', gap: '1px' },
  name: { fontWeight: tokens.fontWeightSemibold, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' },
  meta: { color: tokens.colorNeutralForeground2, fontSize: '12px' },
  empty: { padding: '14px 12px', display: 'grid', gap: '10px', color: tokens.colorNeutralForeground2, lineHeight: '1.4' },
  footer: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '8px', padding: '4px 10px', borderTop: `1px solid ${tokens.colorNeutralStroke2}` },
  rename: { flex: 1, minWidth: 0, margin: '4px' },
});

function download(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url; a.download = filename; a.rel = 'noopener';
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 30_000);
}

function blobToBase64(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result).replace(/^data:[^,]*,/, ''));
    r.onerror = () => reject(r.error);
    r.readAsDataURL(blob);
  });
}

type Look = 'light' | 'dark';
/** A frame as PNG, exactly as Excalidraw exports it (only the frame's area, contents clipped to it). */
export async function framePng(a: ExcalidrawImperativeAPI, frame: ExcalidrawFrameLikeElement, look: Look, opts: { scale?: number; maxSide?: number } = {}): Promise<Blob> {
  const { exportToBlob } = await loadExcalidraw();
  const st = a.getAppState();
  return exportToBlob({
    elements: a.getSceneElements(), files: a.getFiles(), exportingFrame: frame, mimeType: 'image/png',
    maxWidthOrHeight: opts.maxSide,
    appState: { exportBackground: true, viewBackgroundColor: st.viewBackgroundColor || '#ffffff', exportWithDarkMode: look === 'dark', exportScale: opts.scale ?? 2 },
  });
}

async function frameSvg(a: ExcalidrawImperativeAPI, frame: ExcalidrawFrameLikeElement, look: Look): Promise<Blob> {
  const { exportToSvg } = await loadExcalidraw();
  const svg = await exportToSvg({
    elements: a.getSceneElements(), files: a.getFiles(), exportingFrame: frame,
    appState: { exportBackground: true, viewBackgroundColor: a.getAppState().viewBackgroundColor || '#ffffff', exportWithDarkMode: look === 'dark', exportEmbedScene: false },
  });
  return new Blob([new XMLSerializer().serializeToString(svg)], { type: 'image/svg+xml' });
}

/** Small PNG previews of the frames, re-made only for frames whose contents changed. */
function usePreviews(getApi: () => ExcalidrawImperativeAPI | null, rows: Row[] | null, theme: 'dark' | 'light', enabled: boolean) {
  const [urls, setUrls] = useState<Record<string, { sig: string; url: string }>>({});
  const urlsRef = useRef(urls);
  urlsRef.current = urls;
  const apiRef = useRef(getApi); // the getter may be a new function on every render of the parent
  apiRef.current = getApi;
  useEffect(() => {
    if (!enabled || !rows) return;
    let live = true;
    const t = setTimeout(async () => {
      for (const r of rows.slice(0, MAX_PREVIEWS)) {
        const sig = `${r.sig}|${theme}`;
        if (!live) return;
        if (urlsRef.current[r.id]?.sig === sig) continue;
        const a = apiRef.current();
        const frame = a?.getSceneElements().find((e) => e.id === r.id) as ExcalidrawFrameLikeElement | undefined;
        if (!a || !frame) continue;
        try {
          const blob = await framePng(a, frame, theme, { scale: 1, maxSide: 240 });
          if (!live) return;
          const url = URL.createObjectURL(blob);
          setUrls((u) => { if (u[r.id]) URL.revokeObjectURL(u[r.id].url); return { ...u, [r.id]: { sig, url } }; });
        } catch { /* a preview is optional */ }
      }
    }, 700);
    return () => { live = false; clearTimeout(t); };
  }, [rows, theme, enabled]);
  // Drop previews of frames that are gone, and all of them on unmount.
  useEffect(() => {
    if (!rows) return;
    const ids = new Set(rows.map((r) => r.id));
    setUrls((u) => {
      const gone = Object.keys(u).filter((id) => !ids.has(id));
      if (!gone.length) return u;
      const next = { ...u };
      for (const id of gone) { URL.revokeObjectURL(next[id].url); delete next[id]; }
      return next;
    });
  }, [rows]);
  useEffect(() => () => { for (const v of Object.values(urlsRef.current)) URL.revokeObjectURL(v.url); }, []);
  return urls;
}

export default function FramesPanel(props: FramesPanelProps) {
  const { getApi, project, name, theme, tmux, notify, className, style } = props;
  const s = useStyles();
  const rows = useSceneSelector(getApi, (a) => {
    const els = a.getSceneElements();
    const sel = a.getAppState().selectedElementIds;
    return framesInOrder(els).map((f, i): Row => ({
      id: f.id, label: frameLabel(f, i), name: f.name, items: frameChildren(els, f.id).length, sig: frameSignature(els, f), selected: !!sel[f.id],
    }));
  }, sameRows, 250);
  const [previews, setPreviews] = useState(() => { try { return localStorage.getItem(PREVIEWS_KEY) !== '0'; } catch { return true; } });
  const thumbs = usePreviews(getApi, rows, theme, previews);
  const [renaming, setRenaming] = useState<{ id: string; value: string } | null>(null);
  const renameCancelled = useRef(false);
  const [presenting, setPresenting] = useState<{ start: string | null } | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  const frameOf = useCallback((id: string) => {
    const a = getApi();
    const f = a?.getSceneElements().find((e) => e.id === id) as ExcalidrawFrameLikeElement | undefined;
    return a && f ? { a, f } : null;
  }, [getApi]);

  const zoomTo = (id: string) => { const x = frameOf(id); x?.a.scrollToContent(x.f, { fitToContent: true, animate: true, duration: 350 }); };
  const selectFrame = (id: string) => { const x = frameOf(id); if (x) applyScene(x.a, { appState: { selectedElementIds: { [id]: true }, selectedGroupIds: {} } }, 'EVENTUALLY'); };
  const addFrame = () => {
    const a = getApi();
    if (!a) return;
    a.setActiveTool({ type: 'frame' });
    notify('Drag on the board to draw a frame. Everything inside it becomes part of the frame.', 'info');
  };
  const commitRename = () => {
    if (!renaming || renameCancelled.current) { renameCancelled.current = false; setRenaming(null); return; }
    const a = getApi();
    if (a) {
      const els = a.getSceneElementsIncludingDeleted() as El[];
      const next = renameFrame(els, renaming.id, renaming.value);
      if (next.some((e, i) => e !== els[i])) applyScene(a, { elements: next });
    }
    setRenaming(null);
  };
  const withFrame = async (id: string, what: string, fn: (a: ExcalidrawImperativeAPI, f: ExcalidrawFrameLikeElement, label: string) => Promise<void>) => {
    const x = frameOf(id);
    const row = rows?.find((r) => r.id === id);
    if (!x || !row) { notify('That frame is gone.', 'error'); return; }
    setBusy(id);
    try { await fn(x.a, x.f, row.label); } catch (e) { notify(`${what} failed: ${(e as Error).message}`, 'error'); } finally { setBusy(null); }
  };
  const exportPng = (id: string, look: Look) => withFrame(id, 'Export', async (a, f, label) => download(await framePng(a, f, look), downloadName(name, `${label}${look === 'dark' ? ' (dark)' : ''}`, 'png')));
  const exportSvg = (id: string, look: Look) => withFrame(id, 'Export', async (a, f, label) => download(await frameSvg(a, f, look), downloadName(name, `${label}${look === 'dark' ? ' (dark)' : ''}`, 'svg')));
  const copyPng = (id: string) => withFrame(id, 'Copy', async (a, f) => {
    if (!navigator.clipboard?.write || typeof ClipboardItem === 'undefined') throw new Error('this browser cannot copy images here (it needs HTTPS)');
    await navigator.clipboard.write([new ClipboardItem({ 'image/png': framePng(a, f, 'light') })]);
    notify('Frame copied as PNG', 'success');
  });
  const sendToClaude = (id: string) => withFrame(id, 'Send to Claude', async (a, f, label) => {
    if (!tmux) throw new Error('no Claude session is open for this project');
    const png = await blobToBase64(await framePng(a, f, 'light'));
    const r = await http<{ path: string }>('/api/boards/uploads', { body: { project, name, frame: label, png } });
    const path = /\s/.test(r.path) ? `"${r.path}"` : r.path;
    const frameName = label.replace(/[\u0000-\u001f\u007f]+/g, ' ').trim(); // names written by hand into the file can hold anything
    await http(`/api/sessions/${encodeURIComponent(tmux)}/input`, { body: { text: `Look at ${path} (the "${frameName}" frame of docs/design/${name}.excalidraw) and `, submit: false } });
    notify(`A PNG of "${label}" is in Claude's message line; finish the sentence and press Enter.`, 'success');
  });

  return (
    <div className={mergeClasses(s.root, className)} style={style} data-testid="board-frames-panel" onKeyDown={guardKeys}>
      <div className={s.header}>
        <Frame20Regular aria-hidden="true" />
        <span className={s.title}>Frames</span>
        <span className={s.count}>{rows ? rows.length : ''}</span>
        <Tooltip content="Add a frame (F), then drag on the board" relationship="label" withArrow>
          <Button size="small" appearance="subtle" icon={<Add20Regular />} onClick={addFrame} disabled={!rows} />
        </Tooltip>
        <Tooltip content={rows?.length ? 'Present the frames as slides' : 'Present the whole board'} relationship="label" withArrow>
          <Button size="small" appearance="primary" icon={<SlidePlay20Regular />} onClick={() => setPresenting({ start: null })} disabled={!rows}>Present</Button>
        </Tooltip>
      </div>

      {!rows ? (
        <div className={s.empty}><Spinner size="tiny" label="Waiting for the board…" /></div>
      ) : !rows.length ? (
        <div className={s.empty}>
          <Text>No frames yet.</Text>
          <Text>A frame is a slide or an artboard: press <strong>F</strong> (or Add frame) and drag on the board. Frames can be presented, downloaded one by one, and handed to Claude.</Text>
          <Button size="small" icon={<Add20Regular />} onClick={addFrame}>Add frame</Button>
        </div>
      ) : (
        <div className={s.list} role="list" aria-label="Frames">
          {rows.map((r, i) => (
            <div key={r.id} role="listitem" className={mergeClasses(s.row, r.selected && s.rowOn)} data-frame-id={r.id}>
              {renaming?.id === r.id ? (
                <Input className={s.rename} size="small" autoFocus aria-label="Frame name" value={renaming.value} placeholder={`Frame ${i + 1}`}
                  onChange={(_, d) => setRenaming({ id: r.id, value: d.value })} onBlur={commitRename}
                  onKeyDown={(e) => { stopKeys(e); if (e.key === 'Enter') commitRename(); if (e.key === 'Escape') { e.stopPropagation(); renameCancelled.current = true; setRenaming(null); } }} />
              ) : (
                <button type="button" className={s.main} onClick={() => zoomTo(r.id)} onDoubleClick={() => { renameCancelled.current = false; setRenaming({ id: r.id, value: r.name ?? '' }); }}
                  title="Click: zoom to this frame. Double-click: rename.">
                  <span className={s.num}>{i + 1}</span>
                  {previews && (
                    <span className={s.thumb} aria-hidden="true">
                      {thumbs[r.id] ? <img src={thumbs[r.id].url} alt="" /> : i < MAX_PREVIEWS ? <Spinner size="extra-tiny" /> : null}
                    </span>
                  )}
                  <span className={s.text}>
                    <span className={s.name}>{r.label}</span>
                    <span className={s.meta}>{r.items === 1 ? '1 item' : `${r.items} items`}{busy === r.id ? ' · working…' : ''}</span>
                  </span>
                </button>
              )}
              <Menu positioning="below-end">
                <MenuTrigger disableButtonEnhancement>
                  <Tooltip content={`More for ${r.label}`} relationship="label" withArrow>
                    <Button size="small" appearance="subtle" icon={<MoreHorizontal20Regular />} />
                  </Tooltip>
                </MenuTrigger>
                <MenuPopover>
                  <MenuList>
                    <MenuItem icon={<ZoomFit20Regular />} onClick={() => zoomTo(r.id)}>Zoom to frame</MenuItem>
                    <MenuItem icon={<Cursor20Regular />} onClick={() => selectFrame(r.id)}>Select frame</MenuItem>
                    <MenuItem icon={<Rename20Regular />} onClick={() => { renameCancelled.current = false; setRenaming({ id: r.id, value: r.name ?? '' }); }}>Rename…</MenuItem>
                    <MenuItem icon={<SlidePlay20Regular />} onClick={() => setPresenting({ start: r.id })}>Present from here</MenuItem>
                    <MenuDivider />
                    <MenuItem icon={<ArrowDownload20Regular />} onClick={() => void exportPng(r.id, 'light')}>Download PNG</MenuItem>
                    <MenuItem icon={<ArrowDownload20Regular />} onClick={() => void exportPng(r.id, 'dark')}>Download PNG (dark)</MenuItem>
                    <MenuItem icon={<ArrowDownload20Regular />} onClick={() => void exportSvg(r.id, 'light')}>Download SVG</MenuItem>
                    <MenuItem icon={<ArrowDownload20Regular />} onClick={() => void exportSvg(r.id, 'dark')}>Download SVG (dark)</MenuItem>
                    <MenuItem icon={<Copy20Regular />} onClick={() => void copyPng(r.id)}>Copy as PNG</MenuItem>
                    {tmux && <MenuDivider />}
                    {tmux && <MenuItem icon={<Send20Regular />} onClick={() => void sendToClaude(r.id)}>Send to Claude…</MenuItem>}
                  </MenuList>
                </MenuPopover>
              </Menu>
            </div>
          ))}
        </div>
      )}
      {!!rows?.length && (
        <div className={s.footer}>
          <Switch label="Previews" checked={previews} onChange={(_, d) => { setPreviews(d.checked); try { localStorage.setItem(PREVIEWS_KEY, d.checked ? '1' : '0'); } catch { /* blocked */ } }} />
          <Text className={s.meta}>Reading order: rows, left to right</Text>
        </div>
      )}
      {presenting && <Presenter getApi={getApi} project={project} name={name} theme={theme} tmux={tmux} notify={notify} startFrameId={presenting.start} onClose={() => setPresenting(null)} />}
    </div>
  );
}
