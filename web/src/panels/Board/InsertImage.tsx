import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Badge, Button, Input, Popover, PopoverSurface, PopoverTrigger, Spinner, Text, Tooltip, makeStyles, mergeClasses, tokens,
} from '@fluentui/react-components';
import { ArrowClockwise20Regular, Desktop20Regular, ImageAdd20Regular, Search20Regular } from '@fluentui/react-icons';
import type { BinaryFileData, ExcalidrawImperativeAPI } from '@excalidraw/excalidraw/types';
import type { FileId } from '@excalidraw/excalidraw/element/types';
import { api as http } from '../../lib/api';
import { ago } from '../../win/parts/actions';
import { downscaleSize, fitWithin, formatBytes, frameContaining, insertElement, randomId, viewportCenter, type El } from './sceneOps';
import { applyScene, guardKeys, loadExcalidraw, type BoardToolProps } from './StylePanel';

/**
 * Insert an image the owner already sent to this server (phone shots, Browser-window screenshots, files dropped on
 * CodeWorks: <project>/.codeworks/uploads/), newest first, or one from this computer. It lands in the middle of the
 * visible board, at most 900 px wide (aspect kept), selected, inside a frame if it lands wholly in one. Big images are
 * scaled down (longest side 1920 px) before they go into the board file, which is capped at 20 MB.
 * Dropping or pasting an image straight onto the board is Excalidraw's own feature and keeps working alongside this.
 */
export interface InsertImageProps extends BoardToolProps {
  /** 'button' (default): a toolbar button with the picker in a popover. 'panel': just the picker, e.g. in a sidebar. */
  variant?: 'button' | 'panel';
  className?: string;
}

export interface Upload { name: string; bytes: number; mtime: number; mime: string }
const ACCEPT = 'image/png,image/jpeg,image/gif,image/webp';
const BIG_DATAURL = 6 * 1024 * 1024;

const useStyles = makeStyles({
  picker: { width: '560px', maxWidth: 'calc(100vw / var(--cw-scale, 1) - 48px)', display: 'grid', gap: '10px' },
  panel: {
    display: 'grid', gap: '10px', padding: '10px', boxSizing: 'border-box', background: tokens.colorNeutralBackground1,
    color: tokens.colorNeutralForeground1, border: `1px solid ${tokens.colorNeutralStroke2}`, borderRadius: tokens.borderRadiusLarge,
  },
  top: { display: 'flex', gap: '6px', alignItems: 'center' },
  grid: {
    display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(124px, 1fr))', gap: '8px', maxHeight: '440px', overflowY: 'auto',
    alignContent: 'start', padding: '2px',
  },
  card: {
    display: 'grid', gap: '4px', padding: '6px', borderRadius: tokens.borderRadiusMedium, border: `1px solid ${tokens.colorNeutralStroke2}`,
    background: tokens.colorNeutralBackground2, color: tokens.colorNeutralForeground1, cursor: 'pointer', textAlign: 'left', font: 'inherit',
    ':hover': { background: tokens.colorNeutralBackground2Hover, border: `1px solid ${tokens.colorBrandStroke1}` },
    ':focus-visible': { outline: `2px solid ${tokens.colorStrokeFocus2}` },
    ':disabled': { cursor: 'progress', opacity: 0.7 },
  },
  thumb: {
    height: '84px', borderRadius: '4px', overflow: 'hidden', display: 'grid', placeItems: 'center', background: tokens.colorNeutralBackground3,
    '& > img': { maxWidth: '100%', maxHeight: '84px', objectFit: 'contain', display: 'block' },
  },
  name: { fontSize: '12px', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' },
  meta: { fontSize: '11px', color: tokens.colorNeutralForeground2, display: 'flex', gap: '4px', alignItems: 'center', flexWrap: 'wrap' },
  empty: { padding: '12px 4px', color: tokens.colorNeutralForeground2, lineHeight: '1.45' },
  error: { color: tokens.colorPaletteRedForeground1 },
});

/** Where an upload came from, by its name. */
export function uploadKind(name: string): 'Phone' | 'Browser' | 'Board' | 'Dropped' {
  if (/^phone-/.test(name)) return 'Phone';
  if (/^browser-/.test(name)) return 'Browser';
  if (/^board-/.test(name)) return 'Board';
  return 'Dropped';
}

const fileUrl = (project: string, name: string) => `/api/boards/uploads/file?project=${encodeURIComponent(project)}&name=${encodeURIComponent(name)}`;

function loadImage(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('the image could not be decoded'));
    img.src = src;
  });
}
function blobToDataURL(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result));
    r.onerror = () => reject(r.error);
    r.readAsDataURL(blob);
  });
}
/** Excalidraw names files by the SHA-1 of their data, so the same image inserted twice is stored once. */
async function fileIdFor(dataURL: string): Promise<string> {
  try {
    const digest = await crypto.subtle.digest('SHA-1', new TextEncoder().encode(dataURL));
    return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('');
  } catch { return randomId() + randomId(); } // crypto.subtle needs HTTPS
}

/** Reads an image, scaling it down (longest side 1920 px) when it is bigger; GIFs are kept as they are. */
export async function prepareImage(blob: Blob, mime: string): Promise<{ dataURL: string; mime: string; width: number; height: number }> {
  const url = URL.createObjectURL(blob);
  try {
    const img = await loadImage(url);
    const w = img.naturalWidth, h = img.naturalHeight;
    const target = mime === 'image/gif' ? null : downscaleSize(w, h);
    if (target) {
      const canvas = document.createElement('canvas');
      canvas.width = target.width; canvas.height = target.height;
      const ctx = canvas.getContext('2d');
      if (ctx) {
        ctx.imageSmoothingQuality = 'high';
        ctx.drawImage(img, 0, 0, target.width, target.height);
        const dataURL = canvas.toDataURL(mime === 'image/jpeg' || mime === 'image/webp' ? mime : 'image/png', 0.9);
        return { dataURL, mime: dataURL.slice(5, dataURL.indexOf(';')), width: w, height: h };
      }
    }
    return { dataURL: await blobToDataURL(blob), mime, width: w, height: h };
  } finally { URL.revokeObjectURL(url); }
}

/** Puts a prepared image on the board at the centre of the view, selected (one undo step). */
export async function insertPrepared(a: ExcalidrawImperativeAPI, img: { dataURL: string; mime: string; width: number; height: number }): Promise<void> {
  const { convertToExcalidrawElements } = await loadExcalidraw();
  const fileId = await fileIdFor(img.dataURL);
  const st = a.getAppState();
  const c = viewportCenter(st);
  const { width, height } = fitWithin(img.width, img.height);
  const x = c.x - width / 2, y = c.y - height / 2;
  const elements = a.getSceneElementsIncludingDeleted() as El[];
  const frame = frameContaining(elements, { minX: x, minY: y, maxX: x + width, maxY: y + height });
  const [el] = convertToExcalidrawElements([{ type: 'image', x, y, width, height, fileId: fileId as FileId, status: 'saved', frameId: frame?.id ?? null } as never], { regenerateIds: true });
  // The element first, then the file: Excalidraw loads files only for images already in the scene.
  applyScene(a, { elements: insertElement(elements, el), appState: { selectedElementIds: { [el.id]: true }, selectedGroupIds: {} } });
  a.addFiles([{ id: fileId as FileId, dataURL: img.dataURL as BinaryFileData['dataURL'], mimeType: img.mime as BinaryFileData['mimeType'], created: Date.now(), lastRetrieved: Date.now() }]);
}

function Picker({ getApi, project, notify, onDone }: BoardToolProps & { onDone?: () => void }) {
  const s = useStyles();
  const [list, setList] = useState<Upload[] | null>(null);
  const [err, setErr] = useState('');
  const [filter, setFilter] = useState('');
  const [busy, setBusy] = useState<string | null>(null);
  const fileInput = useRef<HTMLInputElement>(null);

  const load = useCallback(async () => {
    setErr('');
    try { setList(await http<Upload[]>(`/api/boards/uploads?project=${encodeURIComponent(project)}`)); }
    catch (e) { setErr((e as Error).message); setList([]); }
  }, [project]);
  useEffect(() => { void load(); }, [load]);

  const shown = useMemo(() => {
    const f = filter.trim().toLowerCase();
    return (list ?? []).filter((u) => !f || u.name.toLowerCase().includes(f) || uploadKind(u.name).toLowerCase() === f);
  }, [list, filter]);

  const insert = async (label: string, get: () => Promise<{ blob: Blob; mime: string }>) => {
    const a = getApi();
    if (!a) { notify('The board is not ready yet.', 'error'); return; }
    setBusy(label);
    try {
      const { blob, mime } = await get();
      const img = await prepareImage(blob, mime);
      await insertPrepared(a, img);
      if (img.dataURL.length > BIG_DATAURL) notify(`That image adds about ${formatBytes(img.dataURL.length)} to the board file (boards are capped at 20 MB).`, 'info');
      else notify(`Inserted ${label}`, 'success');
      onDone?.();
    } catch (e) {
      notify(`Could not insert ${label}: ${(e as Error).message}`, 'error');
    } finally { setBusy(null); }
  };
  const fromUploads = (u: Upload) => insert(u.name, async () => {
    const res = await http<Response>(fileUrl(project, u.name), { raw: true });
    return { blob: await res.blob(), mime: u.mime };
  });
  const fromComputer = (f: File) => {
    if (!ACCEPT.split(',').includes(f.type)) { notify(`${f.name} is not a PNG, JPEG, GIF or WebP image.`, 'error'); return; }
    void insert(f.name, async () => ({ blob: f, mime: f.type }));
  };

  return (
    <div className={s.picker} onKeyDown={guardKeys}>
      <div className={s.top}>
        <Input size="small" contentBefore={<Search20Regular />} placeholder="Filter: name, phone, browser…" aria-label="Filter images" value={filter}
          onChange={(_, d) => setFilter(d.value)} style={{ flex: 1, minWidth: 0 }} />
        <Tooltip content="Refresh" relationship="label" withArrow>
          <Button size="small" appearance="subtle" icon={<ArrowClockwise20Regular />} onClick={() => void load()} />
        </Tooltip>
        <Tooltip content="Insert an image from this computer" relationship="label" withArrow>
          <Button size="small" icon={<Desktop20Regular />} onClick={() => fileInput.current?.click()} disabled={!!busy}>From this computer…</Button>
        </Tooltip>
        <input ref={fileInput} type="file" accept={ACCEPT} hidden onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ''; if (f) fromComputer(f); }} />
      </div>
      {err && <Text className={s.error} role="alert">Could not list the images: {err}</Text>}
      {!list ? <Spinner size="small" label="Looking for images…" /> : !list.length ? (
        <div className={s.empty}>
          No images sent to this project yet. Screenshots from your phone, the Browser window's "Send to Claude", and files you
          drop on CodeWorks are kept in <code>.codeworks/uploads/</code> and show up here. You can also drop or paste an image
          straight onto the board.
        </div>
      ) : !shown.length ? <div className={s.empty}>No image matches "{filter}".</div> : (
        <div className={s.grid} role="list" aria-label="Images sent to this project">
          {shown.map((u) => (
            <button key={u.name} type="button" role="listitem" className={s.card} disabled={!!busy} onClick={() => void fromUploads(u)}
              title={`${u.name}\n${formatBytes(u.bytes)} · ${new Date(u.mtime).toLocaleString()}\nClick to insert`}>
              <span className={s.thumb}>{busy === u.name ? <Spinner size="tiny" /> : <img src={fileUrl(project, u.name)} alt="" loading="lazy" decoding="async" />}</span>
              <span className={s.name}>{u.name}</span>
              <span className={s.meta}>
                <Badge size="small" appearance="tint" color={uploadKind(u.name) === 'Phone' ? 'brand' : uploadKind(u.name) === 'Browser' ? 'informative' : 'subtle'}>{uploadKind(u.name)}</Badge>
                <span>{formatBytes(u.bytes)}</span><span>·</span><span>{ago(u.mtime)}</span>
              </span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

export default function InsertImage(props: InsertImageProps) {
  const s = useStyles();
  const [open, setOpen] = useState(false);
  const { variant = 'button', className, ...tool } = props;
  if (variant === 'panel') return <div className={mergeClasses(s.panel, className)} data-testid="board-insert-image"><Picker {...tool} /></div>;
  return (
    <Popover open={open} onOpenChange={(_, d) => setOpen(d.open)} positioning="below-start" withArrow trapFocus>
      <PopoverTrigger disableButtonEnhancement>
        <Tooltip content="Insert an image you sent from your phone, a Browser screenshot, or a file" relationship="description" withArrow>
          <Button size="small" icon={<ImageAdd20Regular />} className={className} data-testid="board-insert-image">Image</Button>
        </Tooltip>
      </PopoverTrigger>
      <PopoverSurface aria-label="Insert an image">
        {open && <Picker {...tool} onDone={() => setOpen(false)} />}
      </PopoverSurface>
    </Popover>
  );
}
