import { useEffect, useMemo, useRef, useState } from 'react';
import {
  Button, Checkbox, Dialog, DialogActions, DialogBody, DialogContent, DialogSurface, DialogTitle, MessageBar, MessageBarActions, MessageBarBody, Spinner, Text,
  ToggleButton, Tooltip, makeStyles, tokens,
} from '@fluentui/react-components';
import {
  Pen20Regular, ArrowUpRight20Regular, RectangleLandscape20Regular, Circle20Regular, TextT20Regular, Crop20Regular, Blur20Regular,
  ArrowUndo20Regular, ArrowRedo20Regular, Delete20Regular,
} from '@fluentui/react-icons';
import { COLORS, drawMark, hasBlur, isEmptyMark, normRect, pointOnPicture, strokeFor, textSizeFor, type Draw, type Mark, type Pt, type Rect, type Tool } from './logic';
import { blurredBase, exportPicture, loadPicture } from './render';
import { pictureUrl, saveMarkedPicture, type SavedPicture } from './pictures';

/**
 * Mark up a picture before it goes to Claude (the feature "Mark up pictures before they go to Claude"): pen, arrow, box,
 * circle, text, crop and a blur box over the picture, which itself can't be moved or changed. Save puts a marked copy in
 * the session's uploads folder; after a blur the original is removed from there, so what the blur hides isn't kept
 * where Claude reads the files you send. A small canvas editor rather than the Design board's Excalidraw: Excalidraw
 * has no blur or crop, and the picture must stay locked at its full size underneath.
 */

const TOOLS: Array<{ id: Tool; label: string; hint: string; icon: JSX.Element }> = [
  { id: 'pen', label: 'Pen', hint: 'Draw freehand', icon: <Pen20Regular /> },
  { id: 'arrow', label: 'Arrow', hint: 'Drag from the tail to where it points', icon: <ArrowUpRight20Regular /> },
  { id: 'box', label: 'Box', hint: 'Drag a box around something', icon: <RectangleLandscape20Regular /> },
  { id: 'circle', label: 'Circle', hint: 'Drag a circle around something', icon: <Circle20Regular /> },
  { id: 'text', label: 'Text', hint: 'Click where the words go, type, then press Enter', icon: <TextT20Regular /> },
  { id: 'crop', label: 'Crop', hint: 'Drag the part of the picture to keep; Claude gets only that part', icon: <Crop20Regular /> },
  { id: 'blur', label: 'Blur', hint: 'Drag a box over keys, passwords or anything Claude should not see. The original is then removed', icon: <Blur20Regular /> },
];
const COLOR_NAMES: Record<string, string> = { '#ef4444': 'Red', '#facc15': 'Yellow', '#22c55e': 'Green', '#3b82f6': 'Blue', '#000000': 'Black', '#ffffff': 'White' };

interface Snapshot { marks: Mark[]; crop: Rect | null }
type Draft = { mark: Mark } | { crop: { a: Pt; b: Pt } } | null;

const useStyles = makeStyles({
  // Text size zooms the whole page, and Chromium grows vw/vh with that zoom: 96vw was 115% of the window at 120% and Save
  // sat off-screen (it always fits the window at any text size). Dividing by the zoom undoes it.
  surface: {
    width: 'calc(96vw / var(--cw-scale, 1))', maxWidth: 'calc(96vw / var(--cw-scale, 1))',
    height: ['calc(92vh / var(--cw-scale, 1))', 'calc(92dvh / var(--cw-scale, 1))'], maxHeight: ['calc(92vh / var(--cw-scale, 1))', 'calc(92dvh / var(--cw-scale, 1))'],
    padding: '16px', display: 'flex', boxSizing: 'border-box',
  },
  body: { display: 'flex', flexDirection: 'column', gap: '8px', width: '100%', height: '100%', minHeight: 0 },
  content: { display: 'flex', flexDirection: 'column', gap: '8px', flex: 1, minHeight: 0, overflow: 'hidden' },
  bar: { display: 'flex', gap: '4px', alignItems: 'center', flexWrap: 'wrap' },
  swatch: { width: '22px', height: '22px', borderRadius: '50%', cursor: 'pointer', border: `2px solid ${tokens.colorNeutralStroke1}`, padding: 0 },
  swatchOn: { outline: `3px solid ${tokens.colorBrandStroke1}`, outlineOffset: '1px' },
  stage: { flex: 1, minHeight: 0, display: 'grid', placeItems: 'center', background: tokens.colorNeutralBackground3, borderRadius: '6px', overflow: 'hidden', position: 'relative' },
  holder: { position: 'relative', lineHeight: 0 },
  canvas: { display: 'block', touchAction: 'none', boxShadow: tokens.shadow8 },
  textInput: {
    position: 'absolute', minWidth: '180px', font: 'inherit', fontSize: '15px', lineHeight: 'normal', padding: '2px 6px', borderRadius: '4px',
    border: `2px solid ${tokens.colorBrandStroke1}`, background: tokens.colorNeutralBackground1, color: tokens.colorNeutralForeground1, zIndex: 2,
  },
  sep: { width: '1px', alignSelf: 'stretch', background: tokens.colorNeutralStroke2, margin: '0 6px' },
  muted: { color: tokens.colorNeutralForeground3 },
});

export interface MarkupEditorProps {
  sessionId: string;
  /** The picture's path in the session's uploads folder. */
  file: string;
  onClose(): void;
  /** The marked copy was saved (and, after a blur, the original removed). */
  onSaved(r: SavedPicture, from: string): void;
}

export default function MarkupEditor({ sessionId, file, onClose, onSaved }: MarkupEditorProps) {
  const s = useStyles();
  const [img, setImg] = useState<HTMLImageElement | null>(null);
  const [loadError, setLoadError] = useState('');
  const [tool, setTool] = useState<Tool>('arrow');
  const [color, setColor] = useState<string>(COLORS[0]);
  const [past, setPast] = useState<Snapshot[]>([]);
  const [now, setNow] = useState<Snapshot>({ marks: [], crop: null });
  const [future, setFuture] = useState<Snapshot[]>([]);
  const [draft, setDraft] = useState<Draft>(null);
  const [typing, setTyping] = useState<{ at: Pt; value: string } | null>(null);
  const [removeChosen, setRemoveChosen] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  // Esc pressed with marks on the picture: asked first, so the marks aren't thrown away by a slip.
  const [asking, setAsking] = useState(false);
  const stage = useRef<HTMLDivElement>(null);
  const cv = useRef<HTMLCanvasElement>(null);
  const [room, setRoom] = useState({ w: 0, h: 0 });

  useEffect(() => {
    let live = true;
    setImg(null); setLoadError('');
    loadPicture(pictureUrl(sessionId, file)).then((i) => { if (live) setImg(i); }).catch((e: Error) => { if (live) setLoadError(e.message); });
    return () => { live = false; };
  }, [sessionId, file]);

  // The room the picture has: it is shown as large as fits (never cut off), and drawn on in its own pixels.
  useEffect(() => {
    const el = stage.current;
    if (!el) return;
    const measure = () => setRoom({ w: el.clientWidth - 16, h: el.clientHeight - 16 });
    measure();
    const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(measure) : null;
    ro?.observe(el);
    return () => ro?.disconnect();
  }, [img]);
  const W = img?.naturalWidth ?? 0, H = img?.naturalHeight ?? 0;
  const scale = W && H && room.w > 0 && room.h > 0 ? Math.min(room.w / W, room.h / H, 3) : 1;

  const blurs = now.marks.filter((m) => m.kind === 'blur');
  const blurKey = JSON.stringify(blurs);
  // The picture with its blurs, made again only when a blur box changes (marks are drawn over it on every change).
  const base = useMemo(() => (img ? blurredBase(img, blurs) : null), [img, blurKey]);

  useEffect(() => {
    const c = cv.current;
    if (!c || !base || !W) return;
    c.width = Math.max(1, Math.round(W * scale));
    c.height = Math.max(1, Math.round(H * scale));
    const g = c.getContext('2d');
    if (!g) return;
    g.setTransform(scale, 0, 0, scale, 0, 0);
    g.drawImage(base, 0, 0);
    for (const m of now.marks) drawMark(g as unknown as Draw, m);
    const d = draft && 'mark' in draft ? draft.mark : null;
    if (d && d.kind !== 'blur') drawMark(g as unknown as Draw, d);
    const dash = (r: Rect, colour: string) => {
      g.save(); g.setLineDash([8 / scale, 6 / scale]); g.lineWidth = 2 / scale; g.strokeStyle = colour; g.strokeRect(r.x, r.y, r.w, r.h); g.restore();
    };
    if (d?.kind === 'blur') dash(normRect(d.a, d.b, W, H), '#64748b');
    // The crop: everything outside it is dimmed, since the saved copy leaves it out.
    const crop = draft && 'crop' in draft ? normRect(draft.crop.a, draft.crop.b, W, H) : now.crop;
    if (crop) {
      g.save();
      g.fillStyle = 'rgba(0,0,0,0.55)';
      g.beginPath(); g.rect(0, 0, W, H); g.rect(crop.x, crop.y, crop.w, crop.h); g.fill('evenodd');
      g.restore();
      dash(crop, '#ffffff');
    }
  }, [base, now, draft, scale, W, H]);

  const commit = (next: Snapshot) => { setPast((p) => [...p, now]); setNow(next); setFuture([]); };
  const undo = () => { if (!past.length) return; setFuture((f) => [now, ...f]); setNow(past[past.length - 1]); setPast((p) => p.slice(0, -1)); };
  const redo = () => { if (!future.length) return; setPast((p) => [...p, now]); setNow(future[0]); setFuture((f) => f.slice(1)); };
  const clearAll = () => { if (now.marks.length || now.crop) commit({ marks: [], crop: null }); };

  // The box on screen is the measure (the text size zooms it; `scale` is in CSS pixels): logic.ts pointOnPicture.
  const at = (e: React.PointerEvent): Pt => pointOnPicture(e, cv.current!.getBoundingClientRect(), W, H);
  const width = strokeFor(W, H);
  const typedMark = (): Mark | null => (typing && typing.value.trim() ? { kind: 'text', color, size: textSizeFor(W, H), at: typing.at, text: typing.value } : null);
  const finishTyping = () => {
    const t = typedMark();
    if (t) commit({ ...now, marks: [...now.marks, t] });
    setTyping(null);
  };
  const down = (e: React.PointerEvent) => {
    if (!img || e.button !== 0) return;
    const p = at(e);
    // preventDefault: the click must not take the focus off the words box it opens.
    if (tool === 'text') { e.preventDefault(); finishTyping(); setTyping({ at: p, value: '' }); return; }
    (e.target as Element).setPointerCapture?.(e.pointerId);
    if (tool === 'crop') setDraft({ crop: { a: p, b: p } });
    else if (tool === 'pen') setDraft({ mark: { kind: 'pen', color, width, pts: [p] } });
    else if (tool === 'blur') setDraft({ mark: { kind: 'blur', a: p, b: p } });
    else setDraft({ mark: { kind: tool, color, width, a: p, b: p } });
  };
  const move = (e: React.PointerEvent) => {
    if (!draft) return;
    const p = at(e);
    if ('crop' in draft) setDraft({ crop: { ...draft.crop, b: p } });
    else if (draft.mark.kind === 'pen') setDraft({ mark: { ...draft.mark, pts: [...draft.mark.pts, p] } });
    else if (draft.mark.kind !== 'text') setDraft({ mark: { ...draft.mark, b: p } });
  };
  const up = () => {
    if (!draft) return;
    if ('crop' in draft) {
      const r = normRect(draft.crop.a, draft.crop.b, W, H);
      if (r.w >= 4 && r.h >= 4) commit({ ...now, crop: r });
    } else if (!isEmptyMark(draft.mark)) commit({ ...now, marks: [...now.marks, draft.mark] });
    setDraft(null);
  };

  const blurred = hasBlur(now.marks);
  const removeOriginal = blurred || removeChosen;
  // Words still being typed count: Save takes them along, so one click saves them.
  const changed = now.marks.length > 0 || !!now.crop || !!typedMark();
  const save = async () => {
    if (!img || !changed || saving) return;
    const t = typedMark();
    const marks = t ? [...now.marks, t] : now.marks;
    if (t) finishTyping();
    setSaving(true); setError('');
    try {
      const png = await exportPicture(img, marks, now.crop);
      const r = await saveMarkedPicture(sessionId, file, png, removeOriginal);
      onSaved(r, file);
      onClose();
    } catch (e) { setError(`Not saved: ${(e as Error).message}`); } finally { setSaving(false); }
  };

  const name = file.split('/').pop() ?? file;
  return (
    // "alert": a click beside the editor doesn't close it. Esc does, but asks first when there are marks to lose.
    <Dialog open modalType="alert" onOpenChange={(_, d) => { if (!d.open) { if (changed && !asking) setAsking(true); else onClose(); } }}>
      <DialogSurface className={s.surface} data-testid="markup-editor"
        onKeyDown={(e) => {
          if (typing) return;
          const k = e.key.toLowerCase();
          if ((e.ctrlKey || e.metaKey) && k === 'z' && !e.shiftKey) { e.preventDefault(); undo(); }
          else if ((e.ctrlKey || e.metaKey) && (k === 'y' || (k === 'z' && e.shiftKey))) { e.preventDefault(); redo(); }
        }}>
        <DialogBody className={s.body}>
          <DialogTitle>Mark up <Text weight="regular" className={s.muted}>{name}</Text></DialogTitle>
          <DialogContent className={s.content}>
            <div className={s.bar} role="toolbar" aria-label="Mark up tools">
              {TOOLS.map((t) => (
                <Tooltip key={t.id} content={t.hint} relationship="description">
                  <ToggleButton size="small" icon={t.icon} checked={tool === t.id} onClick={() => { finishTyping(); setTool(t.id); }} data-testid={`markup-tool-${t.id}`}>{t.label}</ToggleButton>
                </Tooltip>
              ))}
              <span className={s.sep} />
              {COLORS.map((c) => (
                <button key={c} type="button" className={`${s.swatch} ${c === color ? s.swatchOn : ''}`} style={{ background: c }} title={COLOR_NAMES[c]} aria-label={COLOR_NAMES[c]}
                  aria-pressed={c === color} onClick={() => setColor(c)} data-testid="markup-color" />
              ))}
              <span className={s.sep} />
              <Button size="small" icon={<ArrowUndo20Regular />} disabled={!past.length} onClick={undo} title="Undo (Ctrl+Z)" data-testid="markup-undo">Undo</Button>
              <Button size="small" icon={<ArrowRedo20Regular />} disabled={!future.length} onClick={redo} title="Redo (Ctrl+Y)" data-testid="markup-redo">Redo</Button>
              <Button size="small" icon={<Delete20Regular />} disabled={!changed} onClick={clearAll} title="Take off every mark and the crop" data-testid="markup-clear">Clear all</Button>
            </div>
            <div ref={stage} className={s.stage}>
              {loadError ? <Text data-testid="markup-load-error">{loadError}</Text> : !img ? <Spinner label="Opening the picture…" /> : (
                <div className={s.holder}>
                  <canvas ref={cv} className={s.canvas} data-testid="markup-canvas" style={{ cursor: tool === 'text' ? 'text' : 'crosshair', width: Math.round(W * scale), height: Math.round(H * scale) }}
                    onPointerDown={down} onPointerMove={move} onPointerUp={up} onPointerCancel={up} />
                  {typing && (
                    <input autoFocus className={s.textInput} data-testid="markup-text-input" placeholder="Type, then Enter" value={typing.value}
                      style={{ left: typing.at.x * scale, top: typing.at.y * scale, color }}
                      onChange={(e) => setTyping({ ...typing, value: e.target.value })}
                      onBlur={finishTyping}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') { e.preventDefault(); finishTyping(); }
                        // Esc drops these words only: preventDefault keeps the dialog from closing too.
                        if (e.key === 'Escape') { e.preventDefault(); setTyping(null); }
                      }} />
                  )}
                </div>
              )}
            </div>
            {error && <MessageBar intent="error"><MessageBarBody>{error}</MessageBarBody></MessageBar>}
            {asking && (
              <MessageBar intent="warning" data-testid="markup-ask-close">
                <MessageBarBody>Close without saving? Your marks are thrown away. (Esc again closes too.)</MessageBarBody>
                <MessageBarActions>
                  <Button size="small" onClick={onClose} data-testid="markup-close-unsaved">Close without saving</Button>
                  <Button size="small" appearance="primary" onClick={() => setAsking(false)}>Keep marking</Button>
                </MessageBarActions>
              </MessageBar>
            )}
          </DialogContent>
          <DialogActions fluid style={{ alignItems: 'center' }}>
            <Checkbox checked={removeOriginal} disabled={blurred} onChange={(_, d) => setRemoveChosen(!!d.checked)} data-testid="markup-remove-original"
              label={blurred ? "Remove the original from the uploads folder (always after a blur, so what the blur hides isn't kept where Claude reads your files)"
                : 'Remove the original from the uploads folder (Claude then gets only the marked copy)'} />
            <span style={{ flex: 1 }} />
            <Button appearance="secondary" onClick={onClose} disabled={saving}>Cancel</Button>
            <Button appearance="primary" onClick={() => void save()} disabled={!img || !changed || saving} data-testid="markup-save"
              title="Save the marked copy: it takes the picture's place in your message">{saving ? 'Saving…' : 'Save'}</Button>
          </DialogActions>
        </DialogBody>
      </DialogSurface>
    </Dialog>
  );
}
