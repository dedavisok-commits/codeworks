import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import { createElement, useState } from 'react';
import { render, screen, fireEvent, cleanup } from '@testing-library/react';
import { FluentProvider, webLightTheme } from '@fluentui/react-components';
import PickLayer, { pickLabel, badgeAt, noteTop, NOTE_H, type Pick } from './PickLayer';

// Needs React's dev build:  cd web && NODE_ENV=test npx vitest run src/win/parts/PickLayer.render.test.ts
const reactDevBuild = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env?.NODE_ENV !== 'production';
beforeEach(() => vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} }));
afterEach(() => { vi.unstubAllGlobals(); cleanup(); });

const pick = (n: number, rect: Pick['rect'], extra: Partial<Pick> = {}): Pick => ({ id: `p${n}`, n, rect, pageUrl: 'http://localhost:5173/', tag: 'button', text: `Save ${n}`, selector: `#s${n}`, hasShot: true, ...extra });

describe('pick labels', () => {
  it('tag and short text', () => {
    expect(pickLabel(pick(1, null))).toBe('<button> "Save 1"');
    expect(pickLabel(pick(1, null, { text: 'x'.repeat(50) }))).toBe(`<button> "${'x'.repeat(40)}…"`);
    expect(pickLabel(pick(1, null, { tag: 'img', text: undefined }))).toBe('<img>');
  });
});

describe('badge and note placement', () => {
  it('the number sits above the element, or inside it when the top or left edge would cut it off', () => {
    expect(badgeAt({ x: 100, y: 50, w: 200, h: 50 })).toEqual({ top: -24, left: -2 });
    expect(badgeAt({ x: 0, y: 4, w: 200, h: 30 })).toEqual({ top: 2, left: 0 });
    // Scrolled partly above the picture: down to the picture's top edge (a share of the element's own height).
    expect(badgeAt({ x: -50, y: -100, w: 200, h: 400 })).toEqual({ top: 'calc(25% + 2px)', left: 'calc(25% + 2px)' });
    // Scrolled wholly out of the picture: the number goes with it, not left floating at the edge.
    expect(badgeAt({ x: 10, y: -500, w: 200, h: 50 })).toEqual({ top: -24, left: -2 });
    expect(badgeAt({ x: -300, y: 40, w: 200, h: 50 })).toEqual({ top: -24, left: -2 });
  });

  it('the note box shows whole: below, else above, else pinned to the nearest edge', () => {
    const H = 500;
    expect(noteTop({ y: 50, h: 50 }, H)).toBe(110); // below
    expect(noteTop({ y: 400, h: 50 }, H)).toBe(400 - 30 - NOTE_H); // above
    expect(noteTop({ y: -500, h: 50 }, H)).toBe(0); // scrolled away above
    expect(noteTop({ y: 1500, h: 50 }, H)).toBe(H - NOTE_H); // below the picture
    expect(noteTop({ y: 60, h: 2000 }, H)).toBe(H - NOTE_H); // taller than the picture
    expect(noteTop({ y: 0, h: 10 }, 100)).toBe(0); // a picture smaller than the box
  });
});

describe.skipIf(!reactDevBuild)('pick outlines and notes', () => {
  function Harness({ picks, onRemove }: { picks: Pick[]; onRemove: (id: string) => void }) {
    const [notes, setNotes] = useState<Record<string, string>>({});
    const [open, setOpen] = useState<string | null>('p1');
    return createElement(FluentProvider, { theme: webLightTheme }, createElement(PickLayer, {
      picks, notes, setNote: (id, t) => setNotes((n) => ({ ...n, [id]: t })), openId: open, setOpenId: setOpen,
      view: { w: 1000, h: 500 }, sessionId: 'S1', onRemove,
    }), createElement('output', { 'data-testid': 'notes' }, JSON.stringify(notes)));
  }

  it('outlines sit where the elements are (as a share of the picture); a gone element has no outline', () => {
    render(createElement(Harness, { picks: [pick(1, { x: 100, y: 50, w: 200, h: 50 }), pick(2, null)], onRemove: () => undefined }));
    const box = screen.getByTestId('pick-badge-1').parentElement!;
    expect([box.style.left, box.style.top, box.style.width, box.style.height]).toEqual(['10%', '10%', '20%', '10%']);
    expect(screen.queryByTestId('pick-badge-2')).toBeNull();
  });

  it('a note for an element scrolled out of the picture is pinned inside it; a top-edge badge is not cut off', () => {
    render(createElement(Harness, { picks: [pick(1, { x: 0, y: -500, w: 200, h: 50 }), pick(2, { x: 10, y: 0, w: 100, h: 20 })], onRemove: () => undefined }));
    expect(screen.getByTestId('pick-note').style.top).toBe('0%');
    expect(screen.getByTestId('pick-badge-2').style.top).toBe('2px');
  });

  it('the open note takes typing, Enter closes it, Remove removes the pick, a badge reopens it', () => {
    const removed: string[] = [];
    render(createElement(Harness, { picks: [pick(1, { x: 100, y: 50, w: 200, h: 50 })], onRemove: (id) => removed.push(id) }));
    const box = screen.getByLabelText('What should change for pick 1');
    fireEvent.change(box, { target: { value: 'make it green' } });
    expect(screen.getByTestId('notes').textContent).toBe('{"p1":"make it green"}');
    fireEvent.keyDown(box, { key: 'Enter' });
    expect(screen.queryByTestId('pick-note')).toBeNull();
    fireEvent.click(screen.getByTestId('pick-badge-1'));
    expect(screen.getByTestId('pick-note')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Remove' }));
    expect(removed).toEqual(['p1']);
  });
});
