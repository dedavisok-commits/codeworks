import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import { createElement } from 'react';
import { render, screen, fireEvent, cleanup, waitFor, act } from '@testing-library/react';
import { FluentProvider, webLightTheme } from '@fluentui/react-components';
import type { SessionView } from '../../../lib/types';
import type { Mark, Rect } from './logic';

// The feature "Mark up pictures before they go to Claude": thumbnails of the message box's pictures, the Mark up editor,
// and the marked copy taking the picture's place. jsdom has no canvas, so loading and saving the picture are stood in for.
// Needs React's dev build:  cd web && NODE_ENV=test npx vitest run src/win/parts/markup/markup.render.test.ts
const reactDevBuild = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env?.NODE_ENV !== 'production';

const calls: Array<{ path: string; body?: unknown }> = [];
let reply: (path: string, body: unknown) => unknown = () => ({});
vi.mock('../../../lib/api', async (orig) => {
  const real = await orig<typeof import('../../../lib/api')>();
  return { ...real, api: vi.fn(async (p: string, opts: { body?: unknown } = {}) => { calls.push({ path: p, ...opts }); return reply(p, opts.body); }) };
});
vi.mock('../MicButton', () => ({ default: () => null }));
const exported: Array<{ marks: Mark[]; crop: Rect | null }> = [];
let loadFails = false;
vi.mock('./render', () => ({
  loadPicture: vi.fn(async () => { if (loadFails) throw new Error("This picture can't be opened here (the browser can't show this kind of picture, or it is gone)."); return { naturalWidth: 800, naturalHeight: 600 }; }),
  blurredBase: vi.fn(() => ({})),
  exportPicture: vi.fn(async (_img: unknown, marks: Mark[], crop: Rect | null) => { exported.push({ marks, crop }); return new Blob(['png'], { type: 'image/png' }); }),
}));

const { default: Composer } = await import('../Composer');
const { useApp } = await import('../../../store/app');
const { pictureReplaced } = await import('./pictures');

const U = '/p/.codeworks/uploads';
const session = { id: 'S1', tmux: 'cw-p-1', project: 'p', cwd: '/p', status: 'idle', since: 0, activity: '', subagents: [], tasks: [], startedAt: 0, lastEventAt: 0, source: 'codeworks' } as unknown as SessionView;
const show = (s: SessionView = session) => render(createElement(FluentProvider, { theme: webLightTheme }, createElement(Composer, { session: s })));
const box = () => screen.getByRole('textbox') as HTMLTextAreaElement;
const saves = () => calls.filter((c) => c.path === '/api/pictures/markup');
const formOf = (i = 0) => Object.fromEntries([...(saves()[i].body as FormData).entries()].filter(([k]) => k !== 'file'));
const drag = (canvas: HTMLElement, from: [number, number], to: [number, number]) => {
  fireEvent.pointerDown(canvas, { clientX: from[0], clientY: from[1], button: 0, pointerId: 1 });
  fireEvent.pointerMove(canvas, { clientX: (from[0] + to[0]) / 2, clientY: (from[1] + to[1]) / 2, pointerId: 1 });
  fireEvent.pointerMove(canvas, { clientX: to[0], clientY: to[1], pointerId: 1 });
  fireEvent.pointerUp(canvas, { clientX: to[0], clientY: to[1], pointerId: 1 });
};
const saveButton = () => screen.getByTestId('markup-save') as HTMLButtonElement;
async function openEditor(text: string) {
  localStorage.setItem('cw-draft:S1', text);
  show();
  fireEvent.click((await screen.findAllByTestId('composer-markup'))[0]);
  return screen.findByTestId('markup-canvas');
}

beforeEach(() => {
  calls.length = 0; exported.length = 0; loadFails = false;
  reply = (p) => (p === '/api/pictures/markup' ? { path: `${U}/phone-1-marked.png`, bytes: 3, removed: [] } : {});
  localStorage.clear();
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null); // jsdom has no canvas
  // jsdom lays nothing out: the canvas's box on screen is its CSS size (where the pointer is comes from that box).
  vi.spyOn(HTMLCanvasElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLCanvasElement) {
    const w = parseFloat(this.style.width) || 0, h = parseFloat(this.style.height) || 0;
    return { x: 0, y: 0, left: 0, top: 0, width: w, height: h, right: w, bottom: h, toJSON: () => ({}) } as DOMRect;
  });
  useApp.setState({ projects: [], sessions: [], activeTmux: null, loadProjects: async () => undefined });
});
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); cleanup(); localStorage.clear(); });

describe.skipIf(!reactDevBuild)('pictures in the message box', () => {
  it('shows a thumbnail of each picture in the uploads folder, each with Mark up, and none for other files', () => {
    localStorage.setItem('cw-draft:S1', `see ${U}/phone-1.png (file from my phone) and ${U}/notes.pdf, /p/src/logo.png, "${U}/my shot.jpg"`);
    show();
    const tiles = screen.getAllByTestId('composer-picture');
    expect(tiles.map((t) => t.getAttribute('title'))).toEqual([`${U}/phone-1.png`, `${U}/my shot.jpg`]);
    expect(tiles[0].querySelector('img')!.getAttribute('src')).toBe(`/api/pictures?session=S1&path=${encodeURIComponent(`${U}/phone-1.png`)}`);
    expect(screen.getAllByTestId('composer-markup')).toHaveLength(2);
  });

  it('no pictures, no strip; a picture typed or pasted in shows at once', () => {
    show();
    expect(screen.queryByTestId('composer-pictures')).toBeNull();
    fireEvent.change(box(), { target: { value: `${U}/paste-1.png` } });
    expect(screen.getAllByTestId('composer-picture')).toHaveLength(1);
  });

  it('a picture the browser can\'t show (gone, or a kind it can\'t draw) says so, without Mark up', () => {
    localStorage.setItem('cw-draft:S1', `${U}/phone-1.heic.png`);
    show();
    fireEvent.error(screen.getByTestId('composer-picture').querySelector('img')!);
    expect(screen.getByTestId('composer-picture').textContent).toContain('No preview');
    expect(screen.queryByTestId('composer-markup')).toBeNull();
  });

  it('a session on another box shows no thumbnails (its files are not on this box)', () => {
    localStorage.setItem('cw-draft:S2', `${U}/phone-1.png`);
    show({ ...session, id: 'S2', host: 'otherbox' } as SessionView);
    expect(screen.queryByTestId('composer-pictures')).toBeNull();
  });
});

describe.skipIf(!reactDevBuild)('the Mark up editor', () => {
  it('draw an arrow and Save: the marked copy replaces the picture in the message, the original stays', async () => {
    const canvas = await openEditor(`look at ${U}/phone-1.png here`);
    expect(saveButton().disabled).toBe(true); // nothing marked yet
    for (const t of ['pen', 'arrow', 'box', 'circle', 'text', 'crop', 'blur']) expect(screen.getByTestId(`markup-tool-${t}`)).toBeTruthy();
    fireEvent.click(screen.getByTestId('markup-tool-arrow'));
    drag(canvas, [10, 20], [200, 120]);
    expect(saveButton().disabled).toBe(false);
    expect((screen.getByTestId('markup-remove-original') as HTMLInputElement).checked).toBe(false);
    fireEvent.click(saveButton());
    await waitFor(() => expect(box().value).toBe(`look at ${U}/phone-1-marked.png here`));
    expect(exported[0].marks).toEqual([{ kind: 'arrow', color: '#ef4444', width: 3, a: { x: 10, y: 20 }, b: { x: 200, y: 120 } }]);
    expect(exported[0].crop).toBeNull();
    expect(formOf()).toEqual({ session: 'S1', from: `${U}/phone-1.png`, removeOriginal: '0' });
    expect((saves()[0].body as FormData).get('file')).toBeInstanceOf(Blob);
    expect(localStorage.getItem('cw-draft:S1')).toBe(`look at ${U}/phone-1-marked.png here`);
    expect(screen.queryByTestId('markup-editor')).toBeNull();
    expect(screen.getByTestId('composer-markup-done').textContent).toBe('The marked copy is in your message.');
  });

  it('a blur always removes the original (the box is ticked and locked), and the note says so', async () => {
    reply = (p) => (p === '/api/pictures/markup' ? { path: `${U}/phone-1-marked.png`, bytes: 3, removed: [`${U}/phone-1.png`] } : {});
    const canvas = await openEditor(`${U}/phone-1.png`);
    fireEvent.click(screen.getByTestId('markup-tool-blur'));
    drag(canvas, [100, 100], [300, 140]);
    const remove = screen.getByTestId('markup-remove-original') as HTMLInputElement;
    expect(remove.checked).toBe(true);
    expect(remove.disabled).toBe(true);
    fireEvent.click(saveButton());
    await waitFor(() => expect(saves()).toHaveLength(1));
    expect(formOf().removeOriginal).toBe('1');
    expect(exported[0].marks).toEqual([{ kind: 'blur', a: { x: 100, y: 100 }, b: { x: 300, y: 140 } }]);
    expect((await screen.findByTestId('composer-markup-done')).textContent).toBe('The marked copy is in your message; the original was removed from the uploads folder.');
    expect(box().value).toBe(`${U}/phone-1-marked.png`);
  });

  it('a blur that also removed a copy marked earlier from the same picture takes that copy out of the message too', async () => {
    // He marked phone-1 with an arrow (no blur) earlier, so the box holds both; now he blurs the key in phone-1.
    reply = (p) => (p === '/api/pictures/markup' ? { path: `${U}/phone-1-marked-1.png`, bytes: 3, removed: [`${U}/phone-1.png`, `${U}/phone-1-marked.png`] } : {});
    const canvas = await openEditor(`${U}/phone-1.png and ${U}/phone-1-marked.png: see the key`);
    expect(screen.getAllByTestId('composer-picture')).toHaveLength(2);
    fireEvent.click(screen.getByTestId('markup-tool-blur'));
    drag(canvas, [100, 100], [300, 140]);
    fireEvent.click(saveButton());
    await waitFor(() => expect(box().value).toBe(`${U}/phone-1-marked-1.png and: see the key`));
    expect(screen.getAllByTestId('composer-picture').map((t) => t.getAttribute('title'))).toEqual([`${U}/phone-1-marked-1.png`]);
    expect(localStorage.getItem('cw-draft:S1')).toBe(`${U}/phone-1-marked-1.png and: see the key`);
    expect(screen.getByTestId('composer-markup-done').textContent).toBe('The marked copy is in your message; the original was removed from the uploads folder, with 1 other copy of it.');
  });

  it('Esc with marks asks first; a click beside the editor never closes it', async () => {
    const canvas = await openEditor(`${U}/phone-1.png`);
    drag(canvas, [5, 5], [50, 50]);
    fireEvent.keyDown(screen.getByTestId('markup-editor'), { key: 'Escape' });
    expect(screen.getByTestId('markup-ask-close')).toBeTruthy();
    expect(screen.getByTestId('markup-editor')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Keep marking' }));
    expect(screen.queryByTestId('markup-ask-close')).toBeNull();
    const backdrop = document.querySelector('.fui-DialogSurface__backdrop');
    expect(backdrop).toBeTruthy();
    fireEvent.click(backdrop!);
    expect(screen.getByTestId('markup-editor')).toBeTruthy();
    fireEvent.keyDown(screen.getByTestId('markup-editor'), { key: 'Escape' });
    fireEvent.click(screen.getByTestId('markup-close-unsaved'));
    await waitFor(() => expect(screen.queryByTestId('markup-editor')).toBeNull());
    expect(saves()).toEqual([]);
  });

  it('Esc with nothing marked closes at once', async () => {
    await openEditor(`${U}/phone-1.png`);
    fireEvent.keyDown(screen.getByTestId('markup-editor'), { key: 'Escape' });
    await waitFor(() => expect(screen.queryByTestId('markup-editor')).toBeNull());
  });

  it('words still being typed: one click on Save saves them', async () => {
    const canvas = await openEditor(`${U}/phone-1.png`);
    fireEvent.click(screen.getByTestId('markup-tool-text'));
    fireEvent.pointerDown(canvas, { clientX: 120, clientY: 60, button: 0, pointerId: 1 });
    fireEvent.change(await screen.findByTestId('markup-text-input'), { target: { value: 'this one' } });
    expect(saveButton().disabled).toBe(false);
    fireEvent.click(saveButton());
    await waitFor(() => expect(exported).toHaveLength(1));
    expect(exported[0].marks).toEqual([{ kind: 'text', color: '#ef4444', size: 18, at: { x: 120, y: 60 }, text: 'this one' }]);
  });

  it('without a blur, removing the original is the owner\'s choice', async () => {
    const canvas = await openEditor(`${U}/phone-1.png`);
    fireEvent.click(screen.getByTestId('markup-tool-box'));
    drag(canvas, [5, 5], [50, 50]);
    fireEvent.click(screen.getByTestId('markup-remove-original'));
    fireEvent.click(saveButton());
    await waitFor(() => expect(saves()).toHaveLength(1));
    expect(formOf().removeOriginal).toBe('1');
  });

  it('crop, text and the pen go into the saved copy; a click without a drag adds nothing', async () => {
    const canvas = await openEditor(`${U}/phone-1.png`);
    fireEvent.click(screen.getByTestId('markup-tool-circle'));
    drag(canvas, [50, 50], [50, 50]);
    expect(saveButton().disabled).toBe(true);
    fireEvent.click(screen.getByTestId('markup-tool-crop'));
    drag(canvas, [400, 300], [100, 50]);
    fireEvent.click(screen.getByTestId('markup-tool-text'));
    // The click keeps its default action from running, so the words box it opens keeps the focus.
    expect(fireEvent.pointerDown(canvas, { clientX: 120, clientY: 60, button: 0, pointerId: 1 })).toBe(false);
    const input = await screen.findByTestId('markup-text-input');
    fireEvent.change(input, { target: { value: 'this button' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(screen.queryByTestId('markup-text-input')).toBeNull();
    expect(screen.getByTestId('markup-editor')).toBeTruthy(); // Enter in the words doesn't close the editor
    // Esc while typing drops those words only; the editor stays open.
    fireEvent.pointerDown(canvas, { clientX: 300, clientY: 300, button: 0, pointerId: 1 });
    const second = await screen.findByTestId('markup-text-input');
    fireEvent.change(second, { target: { value: 'never mind' } });
    fireEvent.keyDown(second, { key: 'Escape' });
    expect(screen.queryByTestId('markup-text-input')).toBeNull();
    expect(screen.getByTestId('markup-editor')).toBeTruthy();
    fireEvent.click(screen.getByTestId('markup-tool-pen'));
    drag(canvas, [130, 70], [160, 90]);
    // Yellow for the pen.
    fireEvent.click(screen.getAllByTestId('markup-color')[1]);
    fireEvent.click(saveButton());
    await waitFor(() => expect(exported).toHaveLength(1));
    expect(exported[0].crop).toEqual({ x: 100, y: 50, w: 300, h: 250 });
    expect(exported[0].marks.map((m) => m.kind)).toEqual(['text', 'pen']);
    expect(exported[0].marks[0]).toEqual({ kind: 'text', color: '#ef4444', size: 18, at: { x: 120, y: 60 }, text: 'this button' });
    const pen = exported[0].marks[1] as Extract<Mark, { kind: 'pen' }>;
    expect(pen.pts).toEqual([{ x: 130, y: 70 }, { x: 145, y: 80 }, { x: 160, y: 90 }]);
  });

  it('Undo, Redo and Clear all', async () => {
    const canvas = await openEditor(`${U}/phone-1.png`);
    fireEvent.click(screen.getByTestId('markup-tool-box'));
    drag(canvas, [5, 5], [50, 50]);
    drag(canvas, [60, 60], [90, 90]);
    fireEvent.click(screen.getByTestId('markup-undo'));
    fireEvent.click(screen.getByTestId('markup-undo'));
    expect(saveButton().disabled).toBe(true);
    fireEvent.click(screen.getByTestId('markup-redo'));
    expect(saveButton().disabled).toBe(false);
    fireEvent.keyDown(screen.getByTestId('markup-editor'), { key: 'z', ctrlKey: true });
    expect(saveButton().disabled).toBe(true);
    fireEvent.keyDown(screen.getByTestId('markup-editor'), { key: 'y', ctrlKey: true });
    // Ctrl+Z while typing words is the words' own undo, not the editor's.
    fireEvent.click(screen.getByTestId('markup-tool-text'));
    fireEvent.pointerDown(canvas, { clientX: 300, clientY: 300, button: 0, pointerId: 1 });
    fireEvent.keyDown(await screen.findByTestId('markup-text-input'), { key: 'z', ctrlKey: true });
    fireEvent.keyDown(screen.getByTestId('markup-text-input'), { key: 'Escape' });
    expect(saveButton().disabled).toBe(false);
    fireEvent.click(screen.getByTestId('markup-clear'));
    expect(saveButton().disabled).toBe(true);
    fireEvent.click(screen.getByTestId('markup-undo')); // Clear all can be undone too
    fireEvent.click(saveButton());
    await waitFor(() => expect(exported).toHaveLength(1));
    expect(exported[0].marks).toHaveLength(1);
  });

  it('Cancel leaves the message and the uploads folder alone', async () => {
    const canvas = await openEditor(`${U}/phone-1.png`);
    drag(canvas, [5, 5], [50, 50]);
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.queryByTestId('markup-editor')).toBeNull());
    expect(saves()).toEqual([]);
    expect(box().value).toBe(`${U}/phone-1.png`);
  });

  it('a save the server refuses stays open with the reason, and the message keeps the picture', async () => {
    const { ApiError } = await import('../../../lib/api');
    reply = (p) => { if (p === '/api/pictures/markup') throw new ApiError(403, "That picture isn't in this session's uploads folder."); return {}; };
    const canvas = await openEditor(`${U}/phone-1.png`);
    drag(canvas, [5, 5], [50, 50]);
    fireEvent.click(saveButton());
    expect((await screen.findByText("Not saved: That picture isn't in this session's uploads folder."))).toBeTruthy();
    expect(screen.getByTestId('markup-editor')).toBeTruthy();
    expect(box().value).toBe(`${U}/phone-1.png`);
  });

  it("a picture that can't be opened says so", async () => {
    loadFails = true;
    localStorage.setItem('cw-draft:S1', `${U}/phone-1.png`);
    show();
    fireEvent.click(screen.getByTestId('composer-markup'));
    expect((await screen.findByTestId('markup-load-error')).textContent).toMatch(/can't be opened here/);
    expect(saveButton().disabled).toBe(true);
  });
});

describe.skipIf(!reactDevBuild)('a marked copy from another window (Phone, Browser)', () => {
  it('takes the picture\'s place in the open box, and in the saved draft of a box in another tab', () => {
    show();
    fireEvent.change(box(), { target: { value: `${U}/browser-1.png (screenshot of http://localhost:5173/)` } });
    localStorage.setItem('cw-draft:S9', `other tab ${U}/browser-1.png`);
    act(() => pictureReplaced('S1', `${U}/browser-1.png`, `${U}/browser-1-marked.png`));
    expect(box().value).toBe(`${U}/browser-1-marked.png (screenshot of http://localhost:5173/)`);
    act(() => pictureReplaced('S9', `${U}/browser-1.png`, `${U}/browser-1-marked.png`));
    expect(localStorage.getItem('cw-draft:S9')).toBe(`other tab ${U}/browser-1-marked.png`);
    expect(box().value).toBe(`${U}/browser-1-marked.png (screenshot of http://localhost:5173/)`); // another session's box is untouched
  });
});
