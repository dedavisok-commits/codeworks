import { useEffect, useRef, useState } from 'react';
import { Button, Textarea, Text, tokens } from '@fluentui/react-components';
import { Delete16Regular, Checkmark16Regular } from '@fluentui/react-icons';
import MicButton from './MicButton';

/** A picked element as the Browser window knows it (server/src/services/browser.ts › sendPicks). Rects are page CSS px. */
export interface Pick { id: string; n: number; rect: { x: number; y: number; w: number; h: number } | null; pageUrl: string; tag: string; text?: string; selector: string; hasShot: boolean }

export const PICK_COLOR = '#f97316';

/** What a pick is, in a few words: <button> "Save order". */
export const pickLabel = (p: Pick) => `<${p.tag}>${p.text ? ` "${p.text.length > 40 ? `${p.text.slice(0, 40)}…` : p.text}"` : ''}`;

/**
 * Where an outline's number sits: just above the element, or inside its top-left corner when that would be cut off by
 * the picture's top or left edge (a nav bar or logo at the top of the page; an element scrolled partly away). An
 * element scrolled wholly out of the picture keeps its number with it, out of sight, not floating over something else.
 */
export function badgeAt(r: { x: number; y: number; w: number; h: number }): { top: number | string; left: number | string } {
  const top = r.y >= 24 || (r.y < 0 && r.y + r.h <= 0) ? -24 : r.y >= 0 ? 2 : `calc(${(-r.y / r.h) * 100}% + 2px)`;
  const left = r.x >= 2 || (r.x < 0 && r.x + r.w <= 0) ? -2 : r.x >= 0 ? 0 : `calc(${(-r.x / r.w) * 100}% + 2px)`;
  return { top, left };
}

/** The note box's height, near enough, in the page's CSS px (it is placed so all of it shows). */
export const NOTE_H = 180;

/**
 * Drawn over the Browser window's picture: an outline and a number on each picked element (they follow scrolling), and
 * the note box of the open one next to it ("what should change here?", typed or dictated).
 */
export default function PickLayer({ picks, notes, setNote, openId, setOpenId, view, sessionId, onRemove }: {
  picks: Pick[]; notes: Record<string, string>; setNote: (id: string, text: string) => void; openId: string | null; setOpenId: (id: string | null) => void;
  /** The remote page's viewport in CSS px (what the picture shows). */ view: { w: number; h: number };
  sessionId: string; onRemove: (id: string) => void;
}) {
  const pct = (v: number, of: number) => `${(v / of) * 100}%`;
  return (
    <div style={{ position: 'absolute', inset: 0, pointerEvents: 'none', overflow: 'hidden' }} data-testid="pick-layer">
      {picks.map((p) => p.rect && (
        <div key={p.id} style={{ position: 'absolute', left: pct(p.rect.x, view.w), top: pct(p.rect.y, view.h), width: pct(p.rect.w, view.w), height: pct(p.rect.h, view.h), outline: `2px solid ${PICK_COLOR}`, outlineOffset: 1, boxShadow: '0 0 0 4px rgba(249,115,22,.18)' }}>
          <button type="button" data-testid={`pick-badge-${p.n}`} title={notes[p.id] || 'Add a note'} onClick={() => setOpenId(openId === p.id ? null : p.id)}
            style={{ pointerEvents: 'auto', position: 'absolute', ...badgeAt(p.rect), minWidth: 22, height: 22, borderRadius: 11, border: '2px solid #fff', background: PICK_COLOR, color: '#fff', fontWeight: 700, fontSize: 12, cursor: 'pointer', padding: '0 6px' }}>
            {p.n}
          </button>
        </div>
      ))}
      {picks.filter((p) => p.id === openId).map((p) => <NoteBox key={p.id} pick={p} view={view} note={notes[p.id] ?? ''} sessionId={sessionId}
        onChange={(t) => setNote(p.id, t)} onClose={() => setOpenId(null)} onRemove={() => { onRemove(p.id); setOpenId(null); }} />)}
    </div>
  );
}

/** The note box's top in page CSS px: below the element, else above it (clear of its badge), else pinned inside the picture. */
export function noteTop(r: { y: number; h: number }, viewH: number): number {
  const fits = (top: number) => top >= 0 && top + NOTE_H <= viewH;
  const below = r.y + r.h + 10, above = r.y - 30 - NOTE_H;
  if (fits(below)) return below;
  if (fits(above)) return above;
  return Math.min(Math.max(0, below), Math.max(0, viewH - NOTE_H));
}

function NoteBox({ pick, view, note, sessionId, onChange, onClose, onRemove }: { pick: Pick; view: { w: number; h: number }; note: string; sessionId: string; onChange: (t: string) => void; onClose: () => void; onRemove: () => void }) {
  const ref = useRef<HTMLTextAreaElement>(null);
  const [err, setErr] = useState('');
  useEffect(() => { ref.current?.focus(); }, [pick.id]);
  // Below the element when there is room, else above it. An element scrolled away or taller than the picture gets the
  // box pinned to the nearest edge, so the box always shows whole. Without a rect (the element is gone from the page)
  // it sits at the top left.
  const r = pick.rect ?? { x: 8, y: 8, w: 0, h: 0 };
  const left = `${Math.min(Math.max(0, r.x), Math.max(0, view.w - 360)) / view.w * 100}%`;
  const top = `${noteTop(r, view.h) / view.h * 100}%`;
  return (
    <div data-testid="pick-note" onKeyDown={(e) => { e.stopPropagation(); if (e.key === 'Escape') onClose(); }} onMouseDown={(e) => e.stopPropagation()}
      style={{ pointerEvents: 'auto', position: 'absolute', left, top, width: 340, display: 'grid', gap: 6, padding: 10, borderRadius: 10, background: tokens.colorNeutralBackground1, color: tokens.colorNeutralForeground1, boxShadow: tokens.shadow28, borderTop: `3px solid ${PICK_COLOR}` }}>
      <Text size={200} weight="semibold">{pick.n}. {pickLabel(pick)}</Text>
      <Textarea ref={ref} value={note} rows={3} resize="vertical" placeholder="What should change here? e.g. make this button bigger and green"
        aria-label={`What should change for pick ${pick.n}`} onChange={(_, d) => onChange(d.value)}
        onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); onClose(); } }} />
      {err && <Text size={200} style={{ color: tokens.colorPaletteRedForeground1 }}>{err}</Text>}
      <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
        <MicButton sessionId={sessionId} onText={(t) => onChange(note.trim() ? `${note.trimEnd()} ${t}` : t)} onError={setErr} />
        <span style={{ flex: 1 }} />
        <Button size="small" appearance="subtle" icon={<Delete16Regular />} onClick={onRemove}>Remove</Button>
        <Button size="small" appearance="primary" icon={<Checkmark16Regular />} onClick={onClose}>Done</Button>
      </div>
    </div>
  );
}
