import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import { createElement } from 'react';
import { render, screen, cleanup, act } from '@testing-library/react';

// The Flowchart window's Picture against a stand-in frame: what it posts into the sealed frame and what it takes back. Real
// mermaid in a real seal is e2e/flowchart-render.spec.ts.
// Needs React's dev build:  cd web && NODE_ENV=test npx vitest run src/win/parts/flowchart/MermaidPicture
const reactDevBuild = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env?.NODE_ENV !== 'production';

vi.mock('mermaid/dist/mermaid.min.js?raw', () => ({ default: 'var mermaid = {}; /* stand-in */' }));

const { default: MermaidPicture, explainError } = await import('./MermaidPicture');

const flush = async () => { await act(async () => { await vi.advanceTimersByTimeAsync(0); }); };
const tick = async (ms: number) => { await act(async () => { await vi.advanceTimersByTimeAsync(ms); }); };
const frameEl = () => screen.getByTestId('picture-frame') as HTMLIFrameElement;
/** A message as the frame would send it (any other source is ignored). */
const fromFrame = (data: unknown, source: Window | null = frameEl().contentWindow) => act(async () => { window.dispatchEvent(new MessageEvent('message', { data, source })); });

let posted: Array<Record<string, unknown>> = [];
async function mounted(text: string, theme: 'dark' | 'light' = 'dark') {
  const out = render(createElement(MermaidPicture, { text, theme }));
  await vi.waitFor(() => { vi.advanceTimersByTime(1); expect(screen.queryByTestId('picture-frame')).not.toBeNull(); });
  frameEl().contentWindow!.postMessage = ((m: Record<string, unknown>) => { posted.push(m); }) as Window['postMessage'];
  await fromFrame({ type: 'ready' });
  return out;
}
const draws = () => posted.filter((m) => m.type === 'draw');

describe.skipIf(!reactDevBuild)('MermaidPicture', () => {
  beforeEach(() => { vi.useFakeTimers(); posted = []; });
  afterEach(() => { cleanup(); vi.useRealTimers(); document.documentElement.removeAttribute('data-theme'); });

  it('the frame is sealed: scripts only, no same origin, with the CSP on the frame too', async () => {
    await mounted('graph TD\nA-->B');
    const f = frameEl();
    expect(f.getAttribute('sandbox')).toBe('allow-scripts');
    expect(f.getAttribute('csp')).toContain("default-src 'none'");
    expect(f.getAttribute('srcdoc')).toContain('Content-Security-Policy');
    expect(f.getAttribute('referrerpolicy')).toBe('no-referrer');
  });

  it('waits 300 ms after the last change, then draws once with the final text', async () => {
    const { rerender } = await mounted('graph TD\nA-->B');
    await tick(299);
    expect(draws()).toHaveLength(0);
    rerender(createElement(MermaidPicture, { text: 'graph TD\nA-->C', theme: 'dark' }));
    await tick(299);
    expect(draws()).toHaveLength(0);
    await tick(2);
    expect(draws()).toHaveLength(1);
    expect(draws()[0]).toMatchObject({ text: 'graph TD\nA-->C', theme: 'dark' });
  });

  it('asks again when the theme changes', async () => {
    const { rerender } = await mounted('graph TD\nA-->B', 'dark');
    await tick(310);
    rerender(createElement(MermaidPicture, { text: 'graph TD\nA-->B', theme: 'light' }));
    await tick(310);
    expect(draws().at(-1)?.theme).toBe('light');
  });

  it('follows CodeWorks\' theme when none is given', async () => {
    document.documentElement.dataset.theme = 'light';
    render(createElement(MermaidPicture, { text: 'graph TD\nA-->B' }));
    await vi.waitFor(() => { vi.advanceTimersByTime(1); expect(screen.queryByTestId('picture-frame')).not.toBeNull(); });
    frameEl().contentWindow!.postMessage = ((m: Record<string, unknown>) => { posted.push(m); }) as Window['postMessage'];
    await fromFrame({ type: 'ready' });
    await tick(310);
    expect(draws().at(-1)?.theme).toBe('light');
  });

  it('shows mermaid\'s error in plain words with its line, over the faded picture, and clears it when mended', async () => {
    const onError = vi.fn();
    render(createElement(MermaidPicture, { text: 'graph TD\nA-->B', theme: 'dark', onError }));
    await vi.waitFor(() => { vi.advanceTimersByTime(1); expect(screen.queryByTestId('picture-frame')).not.toBeNull(); });
    frameEl().contentWindow!.postMessage = ((m: Record<string, unknown>) => { posted.push(m); }) as Window['postMessage'];
    await fromFrame({ type: 'ready' });
    await tick(310);
    const id = draws()[0].id;
    await fromFrame({ type: 'failed', id, message: 'Parse error on line 3:\nexpecting something' });
    expect(screen.getByTestId('picture-error').textContent).toContain("The picture can't be drawn: Parse error on line 3:");
    expect(screen.getByTestId('picture-error').textContent).toContain('Line 3');
    expect(onError).toHaveBeenLastCalledWith({ message: 'Parse error on line 3:\nexpecting something', line: 3 });
    expect(frameEl().style.opacity).toBe('0.3');
    await fromFrame({ type: 'drawn', id });
    expect(screen.queryByTestId('picture-error')).toBeNull();
    expect(onError).toHaveBeenLastCalledWith(null);
  });

  it('an answer about an older text is ignored: the newest wins', async () => {
    const { rerender } = await mounted('graph TD\nA-->B');
    await tick(310);
    const old = draws()[0].id;
    rerender(createElement(MermaidPicture, { text: 'graph TD\nA-->C', theme: 'dark' }));
    await fromFrame({ type: 'failed', id: old, message: 'old trouble' });
    expect(screen.queryByTestId('picture-error')).toBeNull();
  });

  it('takes nothing from anywhere but its own frame, and only the known shapes from that', async () => {
    await mounted('graph TD\nA-->B');
    await tick(310);
    const id = draws()[0].id;
    await fromFrame({ type: 'failed', id, message: 'from another window' }, window);
    expect(screen.queryByTestId('picture-error')).toBeNull();
    await fromFrame({ type: 'failed', id, message: 42 });
    await fromFrame('failed');
    await fromFrame({ type: 'html', html: '<img src=x onerror=alert(1)>' });
    expect(screen.queryByTestId('picture-error')).toBeNull();
    await fromFrame({ type: 'failed', id, message: '<img src=x onerror=alert(1)>' });
    expect(document.querySelector('[data-testid="picture-error"] img')).toBeNull(); // shown as text
  });

  it('a frame that loads a second time left its page: it goes, and a new text starts a clean one', async () => {
    const { rerender } = await mounted('graph TD\nA-->B');
    await act(async () => { frameEl().dispatchEvent(new Event('load')); frameEl().dispatchEvent(new Event('load')); });
    expect(screen.queryByTestId('picture-frame')).toBeNull();
    expect(screen.getByTestId('picture-error').textContent).toContain('tried to take the picture to another page');
    rerender(createElement(MermaidPicture, { text: 'graph TD\nA-->C', theme: 'dark' }));
    await flush();
    expect(screen.queryByTestId('picture-frame')).not.toBeNull();
  });

  it('Fit and 100% are told to the frame', async () => {
    await mounted('graph TD\nA-->B');
    await act(async () => { screen.getByTestId('picture-100').click(); });
    expect(posted.filter((m) => m.type === 'fit').at(-1)).toEqual({ type: 'fit', fit: false });
    await act(async () => { screen.getByTestId('picture-fit').click(); });
    expect(posted.filter((m) => m.type === 'fit').at(-1)).toEqual({ type: 'fit', fit: true });
  });

  it('with no text it says so and clears the frame', async () => {
    await mounted('');
    expect(screen.getByText(/Nothing to draw yet/)).toBeTruthy();
  });
});

describe('explainError', () => {
  it('reads the line when mermaid names one', () => {
    expect(explainError(new Error('Parse error on line 12:\nx'))).toEqual({ message: 'Parse error on line 12:\nx', line: 12 });
    expect(explainError('no number here')).toEqual({ message: 'no number here' });
  });
});
