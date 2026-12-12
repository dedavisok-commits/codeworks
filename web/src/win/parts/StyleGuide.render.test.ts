import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import { createElement } from 'react';
import { render, screen, fireEvent, cleanup, waitFor } from '@testing-library/react';
import { FluentProvider, webLightTheme } from '@fluentui/react-components';
import type { SessionView } from '../../lib/types';
import { DEFAULT_GUIDE, type StyleGuide } from './styleGuide';

// React's production build (NODE_ENV=production, as in this server's shell) cannot run act(), so these need
// NODE_ENV=test:  cd web && NODE_ENV=test npx vitest run src/win/parts/StyleGuide.render.test.ts
const reactDevBuild = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env?.NODE_ENV !== 'production';

const calls: Array<{ path: string; method?: string; body?: unknown }> = [];
let handler: (path: string, opts: { method?: string; body?: unknown }) => unknown = () => ({});
vi.mock('../../lib/api', async (orig) => {
  const real = await orig<typeof import('../../lib/api')>();
  return {
    ...real,
    api: vi.fn(async (path: string, opts: { method?: string; body?: unknown } = {}) => { calls.push({ path, ...opts }); return handler(path, opts); }),
  };
});
const putInMessageBox = vi.fn(async () => 'conversation' as const);
vi.mock('./messageBox', () => ({ putInMessageBox: (...a: unknown[]) => (putInMessageBox as (...x: unknown[]) => unknown)(...a) }));

const { ApiError } = await import('../../lib/api');
const { default: StyleGuideView } = await import('./StyleGuide');

const P = '/srv/www/test';
const paths = { json: `${P}/docs/style-guide.json`, md: `${P}/docs/STYLE.md`, rules: `${P}/.claude/rules/style-guide.md` };
const session = { id: 'S1', tmux: 'cw-test-1', project: 'test', cwd: P, status: 'idle', since: 0, activity: '', subagents: [], tasks: [], startedAt: 0, lastEventAt: 0, source: 'codeworks' } as unknown as SessionView;
const view = (sess: SessionView) => createElement(FluentProvider, { theme: webLightTheme }, createElement(StyleGuideView, { session: sess, project: sess.cwd }));
const show = () => render(view(session));
const Q = '/srv/www/other';
const sessionQ = { ...session, cwd: Q } as SessionView;
/** A promise the test resolves (or rejects) when it chooses. */
function held<T>() { let res!: (v: T) => void, rej!: (e: unknown) => void; const p = new Promise<T>((a, b) => { res = a; rej = b; }); return { p, res, rej }; }
const status = () => screen.getByTestId('style-status').textContent;

// jsdom has no ResizeObserver (Fluent's MessageBar and the window's own layout use it): one that never fires.
beforeEach(() => {
  calls.length = 0; putInMessageBox.mockClear();
  try { localStorage.clear(); } catch { /* none */ }
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
});
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });
afterEach(cleanup);

describe.skipIf(!reactDevBuild)('Style guide window', () => {
  it('starts from the default when nothing is saved, shows contrast badges and a sandboxed sample', async () => {
    handler = () => ({ project: P, guide: null, hash: null, paths });
    show();
    await waitFor(() => expect(status()).toBe('Not saved yet'));
    expect(calls[0].path).toBe(`/api/style?project=${encodeURIComponent(P)}`);
    expect((screen.getByTestId('style-hex-light-bg') as HTMLInputElement).value).toBe('#ffffff');
    const frame = screen.getByTestId('style-sample');
    expect(frame.getAttribute('sandbox')).toBe('');
    expect(frame.getAttribute('srcdoc')).toContain('--color-bg: #ffffff;');
    for (const id of ['text-bg', 'muted-surface', 'primaryText-primary', 'info-bg']) expect(screen.getByTestId(`style-contrast-${id}`).textContent).toMatch(/:1 AA pass$/);
  });

  it('normalises #abc on leaving the field, blocks Save on a bad colour, and saves with baseHash null', async () => {
    let put: { guide: StyleGuide; baseHash: string | null } | null = null;
    handler = (path, o) => {
      if (o.method === 'PUT') { put = o.body as typeof put; return { hash: 'h1', paths }; }
      return { project: P, guide: null, hash: null, paths };
    };
    show();
    await waitFor(() => expect(status()).toBe('Not saved yet'));
    const hex = () => screen.getByLabelText('Text (light): hex') as HTMLInputElement;
    fireEvent.change(hex(), { target: { value: 'zz' } });
    expect(screen.getByText(/Text \(light\): A colour like/)).toBeTruthy();
    expect((screen.getByTestId('style-save') as HTMLButtonElement).disabled).toBe(true);
    fireEvent.change(hex(), { target: { value: '#ABC' } });
    fireEvent.blur(hex());
    expect(hex().value).toBe('#aabbcc');
    fireEvent.click(screen.getByTestId('style-save'));
    await waitFor(() => expect(status()).toBe('Saved'));
    expect(put!.baseHash).toBeNull();
    expect(put!.guide.colors.light.text).toBe('#aabbcc');
    expect(screen.getByTestId('style-where').textContent).toContain('docs/STYLE.md');
    expect(screen.getByTestId('style-where').textContent).toContain('CodeWorks sessions in this project get STYLE.md automatically');
  });

  it('on 409 offers Keep mine (re-saves with the new hash) and Load theirs', async () => {
    const theirs = structuredClone(DEFAULT_GUIDE); theirs.colors.light.primary = '#123456';
    const puts: Array<{ baseHash: string | null }> = [];
    handler = (path, o) => {
      if (o.method === 'PUT') {
        puts.push(o.body as { baseHash: string | null });
        if (puts.length === 1) throw new ApiError(409, 'changed');
        return { hash: 'h3', paths };
      }
      return calls.filter((c) => !c.method).length === 1 ? { project: P, guide: DEFAULT_GUIDE, hash: 'h1', paths } : { project: P, guide: theirs, hash: 'h2', paths };
    };
    show();
    await waitFor(() => expect(status()).toBe('Saved'));
    fireEvent.change(screen.getByLabelText('Page background (light): hex'), { target: { value: '#fafafa' } });
    expect(status()).toBe('Unsaved changes');
    fireEvent.keyDown(screen.getByLabelText('Page background (light): hex'), { key: 's', ctrlKey: true });
    await screen.findByTestId('style-conflict');
    expect(puts[0].baseHash).toBe('h1');
    fireEvent.click(screen.getByText('Keep mine'));
    await waitFor(() => expect(status()).toBe('Saved'));
    expect(puts[1].baseHash).toBe('h2');
    expect(screen.queryByTestId('style-conflict')).toBeNull();
  });

  it('Scan fills the form unsaved; Check lists findings by file and Send to Claude puts the prompt in the message box', async () => {
    const sugg = structuredClone(DEFAULT_GUIDE); sugg.colors.light.primary = '#0055aa';
    handler = (path) => {
      if (path === '/api/style/scan') return { suggestion: sugg, files: 7, colors: 12, notes: ['This project uses Tailwind'] };
      if (path === '/api/style/check') return { findings: [{ file: 'a.css', line: 3, kind: 'color', value: '#ff0000', suggest: '#b91c1c', text: 'color: #ff0000;' }, { file: 'b.php', line: 9, kind: 'size', value: '13px', suggest: '12px', text: 'font-size: 13px' }], files: 2, counts: { color: 1, font: 0, size: 1, radius: 0, spacing: 0 }, truncated: false };
      return { project: P, guide: DEFAULT_GUIDE, hash: 'h1', paths };
    };
    show();
    await waitFor(() => expect(status()).toBe('Saved'));
    fireEvent.click(screen.getByTestId('style-scan'));
    await screen.findByTestId('style-scan-note');
    expect(screen.getByTestId('style-scan-note').textContent).toContain('Suggested from 7 files in the project: review and press Save');
    expect(screen.getByTestId('style-scan-note').textContent).toContain('Tailwind');
    expect((screen.getByLabelText('Main buttons and links (light): hex') as HTMLInputElement).value).toBe('#0055aa');
    expect(status()).toBe('Unsaved changes');
    fireEvent.click(screen.getByTestId('style-check'));
    await screen.findByTestId('style-findings');
    expect(screen.getAllByTestId('style-finding')).toHaveLength(2);
    expect(screen.getByTestId('style-findings').textContent).toContain('a.css');
    expect(screen.getByText(/Check used the saved guide/)).toBeTruthy();
    fireEvent.click(screen.getByTestId('style-send'));
    await waitFor(() => expect(putInMessageBox).toHaveBeenCalledTimes(1));
    const text = (putInMessageBox.mock.calls[0] as unknown[])[1] as string;
    expect(text.startsWith('Read docs/STYLE.md')).toBe(true);
    expect(text).toContain('a.css:3 colour #ff0000 -> #b91c1c');
    await screen.findByText(/The list is in your message box/);
  });

  it('says when the file on disk is invalid, and Check without a saved guide says to save first', async () => {
    handler = (path) => {
      if (path === '/api/style/check') throw new ApiError(404, 'Save a style guide first');
      return { project: P, guide: null, hash: 'bad', error: 'Spacing needs 2 to 12 steps', paths };
    };
    show();
    await waitFor(() => expect(status()).toBe('Invalid file on disk'));
    expect(screen.getByTestId('style-invalid').textContent).toContain('Spacing needs 2 to 12 steps');
    expect((screen.getByTestId('style-save') as HTMLButtonElement).disabled).toBe(false);
    fireEvent.click(screen.getByTestId('style-check'));
    await screen.findByText(/Save a style guide first/);
  });
  it('keeps unsaved edits when the window unmounts and puts them back next time; leaving the page asks first', async () => {
    let hash = 'h1';
    handler = () => ({ project: P, guide: DEFAULT_GUIDE, hash, paths });
    const r = show();
    await waitFor(() => expect(status()).toBe('Saved'));
    const leave = () => { const e = new Event('beforeunload', { cancelable: true }); window.dispatchEvent(e); return e.defaultPrevented; };
    expect(leave()).toBe(false);
    fireEvent.change(screen.getByLabelText('Page background (light): hex'), { target: { value: '#fafafa' } });
    expect(status()).toBe('Unsaved changes');
    expect(leave()).toBe(true);
    r.unmount();
    expect(leave()).toBe(false);
    show();
    await waitFor(() => expect(status()).toBe('Unsaved changes'));
    expect((screen.getByLabelText('Page background (light): hex') as HTMLInputElement).value).toBe('#fafafa');
    expect(screen.getByTestId('style-message').textContent).toContain('Your unsaved changes are back in the form');
    expect(localStorage.getItem(`cw-style-draft:${P}`)).toBeNull(); // used once
    // When the saved file changed meanwhile, it says Save will ask.
    cleanup();
    hash = 'h9';
    show();
    await waitFor(() => expect(status()).toBe('Unsaved changes'));
    expect(screen.getByTestId('style-message').textContent).toContain('Save will ask Keep mine or Load theirs');
    // ... and it does: the save goes out against the hash the draft was based on, so the server's 409 asks.
    const puts: Array<{ baseHash: string | null }> = [];
    handler = (path, o) => {
      if (o.method === 'PUT') { puts.push(o.body as { baseHash: string | null }); throw new ApiError(409, 'The style guide changed on disk'); }
      return { project: P, guide: DEFAULT_GUIDE, hash, paths };
    };
    fireEvent.click(screen.getByTestId('style-save'));
    await screen.findByTestId('style-conflict');
    expect(puts[0].baseHash).toBe('h1');
  });

  it('a kept draft older than a day is dropped, not put back', async () => {
    // Kept in localStorage (a window moved to another screen finds it there), so it can outlive the browser: a day at most.
    const mine = structuredClone(DEFAULT_GUIDE); mine.colors.light.bg = '#fafafa';
    const keep = (hoursAgo: number) => localStorage.setItem(`cw-style-draft:${P}`, JSON.stringify({ guide: mine, base: 'h1', at: Date.now() - hoursAgo * 3600_000 }));
    const bg = () => (screen.getByLabelText('Page background (light): hex') as HTMLInputElement).value;
    handler = () => ({ project: P, guide: DEFAULT_GUIDE, hash: 'h1', paths });
    keep(25);
    show();
    await waitFor(() => expect(status()).toBe('Saved'));
    expect(bg()).toBe('#ffffff');
    expect(screen.queryByTestId('style-message')).toBeNull();
    expect(localStorage.getItem(`cw-style-draft:${P}`)).toBeNull(); // not left to turn up later
    cleanup();
    keep(23);
    show();
    await waitFor(() => expect(status()).toBe('Unsaved changes'));
    expect(bg()).toBe('#fafafa');
    expect(screen.getByTestId('style-message').textContent).toContain('Your unsaved changes are back in the form');
  });

  it('Ctrl+S in a number field saves the number still being typed', async () => {
    let put: { guide: StyleGuide } | null = null;
    handler = (path, o) => {
      if (o.method === 'PUT') { put = o.body as typeof put; return { hash: 'h2', paths }; }
      return { project: P, guide: DEFAULT_GUIDE, hash: 'h1', paths };
    };
    show();
    await waitFor(() => expect(status()).toBe('Saved'));
    const size = screen.getByRole('spinbutton', { name: 'Body text size in px' }) as HTMLInputElement;
    size.focus();
    fireEvent.change(size, { target: { value: '17' } });
    expect(status()).toBe('Saved'); // SpinButton reports only on blur or Enter
    fireEvent.keyDown(size, { key: 's', ctrlKey: true });
    await waitFor(() => expect(put).not.toBeNull());
    expect(put!.guide.sizes.base).toBe(17);
    await waitFor(() => expect(status()).toBe('Saved'));
    expect(document.activeElement).toBe(size);
  });

  it('Scan asks before replacing unsaved edits', async () => {
    const sugg = structuredClone(DEFAULT_GUIDE); sugg.colors.light.bg = '#eeeeee';
    handler = (path) => path === '/api/style/scan' ? { suggestion: sugg, files: 1, colors: 1, notes: [] } : { project: P, guide: DEFAULT_GUIDE, hash: 'h1', paths };
    show();
    await waitFor(() => expect(status()).toBe('Saved'));
    const bg = () => (screen.getByLabelText('Page background (light): hex') as HTMLInputElement).value;
    fireEvent.change(screen.getByLabelText('Page background (light): hex'), { target: { value: '#fafafa' } });
    const ask = vi.spyOn(window, 'confirm').mockReturnValue(false);
    fireEvent.click(screen.getByTestId('style-scan'));
    expect(ask).toHaveBeenCalledTimes(1);
    expect(calls.some((c) => c.path === '/api/style/scan')).toBe(false);
    expect(bg()).toBe('#fafafa');
    ask.mockReturnValue(true);
    fireEvent.click(screen.getByTestId('style-scan'));
    await screen.findByTestId('style-scan-note');
    expect(bg()).toBe('#eeeeee');
  });

  it('a Check that finishes while a Save is in flight is not replaced by the older findings', async () => {
    const finding = (file: string) => ({ findings: [{ file, line: 1, kind: 'color', value: '#ff0000', suggest: '#b91c1c', text: 'color: #ff0000;' }], files: 1, counts: { color: 1, font: 0, size: 0, radius: 0, spacing: 0 }, truncated: false });
    const putDone = held<unknown>();
    let checks = 0;
    handler = (path, o) => {
      if (o.method === 'PUT') return putDone.p;
      if (path === '/api/style/check') return finding(++checks === 1 ? 'OLD.css' : 'NEW.css');
      return { project: P, guide: DEFAULT_GUIDE, hash: 'h1', paths };
    };
    show();
    await waitFor(() => expect(status()).toBe('Saved'));
    fireEvent.click(screen.getByTestId('style-check'));
    await waitFor(() => expect(screen.getByTestId('style-findings').textContent).toContain('OLD.css'));
    fireEvent.change(screen.getByLabelText('Page background (light): hex'), { target: { value: '#fafafa' } });
    fireEvent.click(screen.getByTestId('style-save'));
    await waitFor(() => expect(status()).toBe('Saving…'));
    fireEvent.click(screen.getByTestId('style-check'));
    await waitFor(() => expect(screen.getByTestId('style-findings').textContent).toContain('NEW.css'));
    putDone.res({ hash: 'h2', paths });
    await waitFor(() => expect(status()).toBe('Saved'));
    expect(screen.getByTestId('style-findings').textContent).toContain('NEW.css');
    expect(screen.getByTestId('style-findings').textContent).not.toContain('OLD.css');
  });

  it('a save in flight when the project changes does not leave the window stuck in Saving', async () => {
    const putDone = held<unknown>();
    handler = (path, o) => {
      if (o.method === 'PUT') return putDone.p;
      return path.endsWith(encodeURIComponent(Q)) ? { project: Q, guide: DEFAULT_GUIDE, hash: 'q1', paths } : { project: P, guide: DEFAULT_GUIDE, hash: 'h1', paths };
    };
    const r = show();
    await waitFor(() => expect(status()).toBe('Saved'));
    fireEvent.change(screen.getByLabelText('Page background (light): hex'), { target: { value: '#fafafa' } });
    fireEvent.click(screen.getByTestId('style-save'));
    await waitFor(() => expect(status()).toBe('Saving…'));
    r.rerender(view(sessionQ));
    await waitFor(() => expect(status()).toBe('Saved'));
    putDone.res({ hash: 'h2', paths });
    await new Promise((res) => setTimeout(res, 0));
    expect(status()).toBe('Saved');
    fireEvent.change(screen.getByLabelText('Page background (light): hex'), { target: { value: '#f0f0f0' } });
    expect((screen.getByTestId('style-save') as HTMLButtonElement).disabled).toBe(false);
  });

  it("a failed load for another project does not show the previous project's guide as saved", async () => {
    const mine = structuredClone(DEFAULT_GUIDE); mine.colors.light.bg = '#fafafa';
    handler = (path) => {
      if (path.endsWith(encodeURIComponent(Q))) throw new ApiError(500, 'server restarting');
      return { project: P, guide: mine, hash: 'h1', paths };
    };
    const r = show();
    await waitFor(() => expect(status()).toBe('Saved'));
    expect(screen.getByTestId('style-where')).toBeTruthy();
    r.rerender(view(sessionQ));
    await screen.findByText(/Could not load the style guide: server restarting/);
    expect(status()).toBe('Not saved yet');
    expect((screen.getByLabelText('Page background (light): hex') as HTMLInputElement).value).toBe('#ffffff');
    expect(screen.queryByTestId('style-where')).toBeNull();
  });
});
