import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import { createElement } from 'react';
import { render, screen, fireEvent, cleanup, within, act, waitFor } from '@testing-library/react';
import { FluentProvider, webLightTheme } from '@fluentui/react-components';

// The Help page with topics written for the test: the contents, search, a topic, links inside Help, the
// glossary, the index, Help over a screen, and the way back after Help for this window (whose menu item is tested in
// Workbook.screens.render.test.ts).
// Needs React's dev build:  cd web && NODE_ENV=test npx vitest run src/win/pages/Help.render.test.ts
const reactDevBuild = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env?.NODE_ENV !== 'production';

// The build's own topics play no part here.
vi.mock('../../help/content', async () => ({ content: (await import('../../help/format')).buildContent({}, null, {}) }));

const { default: HelpPage, HelpOverlay } = await import('./Help');
const { buildContent } = await import('../../help/format');
const { useNav, go, helpRouteFromHash } = await import('../nav');
const { useHelpOverlay, openHelp, LAST_TOPIC_KEY } = await import('../../help/open');

const fm = (id: string, title: string, kind: string, keywords: string) =>
  ['---', `id: ${id}`, `title: ${title}`, `kind: ${kind}`, 'covers:', `  - web/src/${id}.tsx`, `keywords: ${keywords}`, 'stamp:', '---', ''].join('\n');
const TOPICS = {
  './topics/start.md': `${fm('start', 'Start here', 'start', 'overview, first steps')}# Start here\nWelcome to CodeWorks. Open the [Conversation window](help:conversation), or read the [Glossary](help:glossary).\n\n## Related\n- [Files window](help:files)\n`,
  './topics/conversation.md': `${fm('conversation', 'Conversation window', 'window', 'chat, message box, send')}# Conversation window
Where you talk with Claude in a [worksheet](help:glossary#worksheet).

## Walkthrough
1. Type in the **message box**.
   - Press *Send*, or \`Ctrl+Enter\`.
2. Read the reply. See [the Files walkthrough](help:files#walkthrough).

![The Conversation window](shot:v2-conv.png)

## What each part does
| Part | What it does |
|---|---|
| Upload | Sends files from your PC |

## Tips and limits
<img src=x onerror=alert(1)> stays text, [bad](javascript:alert(1)) leads nowhere, [usage](https://claude.ai/settings/usage) opens a tab.
![Not shipped](shot:v2-missing.png)
`,
  './topics/files.md': `${fm('files', 'Files window', 'window', 'editor')}# Files window\nBrowse and edit files.\n\n## Walkthrough\n1. Pick a file.\n2. Edit it.\n`,
  './topics/upload.md': `${fm('upload', 'Upload', 'feature', 'drag and drop, files from the PC')}# Upload\nSend files with the Upload button.\n`,
};
const GLOSSARY = '# Glossary\nThe words CodeWorks uses.\n\n## Worksheet\nA session\'s tab of [windows](help:files).\n\n## Agent\nA helper Claude starts.\n';
const content = buildContent(TOPICS, GLOSSARY, { 'v2-conv.png': '/assets/v2-conv-abc.png' });

const wrap = (el: ReturnType<typeof createElement>) => render(createElement(FluentProvider, { theme: webLightTheme }, el));
const show = (params?: Record<string, unknown>) => { go({ page: 'help', ...(params ? { params } : {}) }); return wrap(createElement(HelpPage, { content })); };
const article = () => screen.getByTestId('help-article');
const route = () => useNav.getState().route;
const navNames = (group: string) => within(screen.getByRole('group', { name: group })).getAllByTestId('help-nav').map((b) => b.textContent);

beforeEach(() => {
  localStorage.clear(); sessionStorage.clear();
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  useHelpOverlay.setState({ place: null });
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe.skipIf(!reactDevBuild)('Help page', () => {
  it('contents: Start here, Windows and Features in the manifest\'s order, with Glossary and Index; the topic on the right', () => {
    show({ topic: 'start' });
    expect(navNames('Start here')).toEqual(['Start here']);
    expect(navNames('Windows')).toEqual(['Conversation window', 'Files window']);
    expect(navNames('Features')).toEqual(['Upload']);
    expect(screen.getByRole('button', { name: 'Start here', current: 'page' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Glossary' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Index' })).toBeTruthy();
    expect(within(article()).getByRole('heading', { level: 1 }).textContent).toBe('Start here');
    expect(article().textContent).toContain('Welcome to CodeWorks.');
    fireEvent.click(screen.getByRole('button', { name: 'Files window' }));
    expect(route()).toEqual({ page: 'help', params: { topic: 'files' } });
    expect(within(article()).getByRole('heading', { level: 1 }).textContent).toBe('Files window');
    expect(screen.getByTestId('help-topic').getAttribute('data-topic')).toBe('files');
  });

  it('a help: link moves inside Help, Back returns, and the last topic is remembered', () => {
    show({ topic: 'start' });
    fireEvent.click(within(article()).getByRole('link', { name: 'Conversation window' }));
    expect(route().params).toEqual({ topic: 'conversation' });
    expect(article().textContent).toContain('Where you talk with Claude');
    expect(localStorage.getItem(LAST_TOPIC_KEY)).toBe('conversation');
    fireEvent.click(screen.getByRole('button', { name: 'Back' }));
    expect(route().params).toEqual({ topic: 'start' });
    expect((screen.getByRole('button', { name: 'Back' }) as HTMLButtonElement).disabled).toBe(true);
  });

  it('a link to a glossary term opens the Glossary there; a link to a heading opens its topic there, flashing it', () => {
    show({ topic: 'conversation' });
    fireEvent.click(within(article()).getByRole('link', { name: 'worksheet' }));
    expect(route().params).toEqual({ topic: 'glossary', anchor: 'worksheet' });
    const term = document.getElementById('help-a-worksheet')!;
    expect(term.textContent).toBe('Worksheet');
    expect(term.classList.contains('cw-help-target')).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: 'Back' }));
    fireEvent.click(within(article()).getByRole('link', { name: 'the Files walkthrough' }));
    expect(route().params).toEqual({ topic: 'files', anchor: 'walkthrough' });
    expect(document.getElementById('help-a-walkthrough')!.classList.contains('cw-help-target')).toBe(true);
  });

  it('search: titles, keywords and text; Enter opens the best one; glossary terms too; Esc goes back to the contents', () => {
    show({ topic: 'start' });
    const box = screen.getByRole('searchbox', { name: 'Search help' });
    fireEvent.change(box, { target: { value: 'message box' } });
    const hits = () => screen.getAllByTestId('help-hit').map((h) => h.querySelector('span')!.firstChild!.textContent);
    expect(hits()).toEqual(['Conversation window']);
    expect(screen.getByTestId('help-results').textContent).toContain('1 result for “message box”');
    fireEvent.change(box, { target: { value: 'pc' } });
    expect(hits()[0]).toBe('Upload');
    fireEvent.keyDown(box, { key: 'Enter' });
    expect(route().params).toEqual({ topic: 'upload' });
    fireEvent.change(box, { target: { value: 'helper' } });
    expect(screen.getAllByTestId('help-hit')[0].textContent).toMatch(/^AgentGlossary/);
    fireEvent.click(screen.getAllByTestId('help-hit')[0]);
    expect(route().params).toEqual({ topic: 'glossary', anchor: 'agent' });
    fireEvent.change(box, { target: { value: 'zebra' } });
    expect(screen.getByTestId('help-results').textContent).toContain('Nothing found for “zebra”');
    // A question in plain words: its small words needn't be found, and what has only some of the words still shows.
    fireEvent.change(box, { target: { value: 'how do I edit a zebra' } });
    expect(screen.getByTestId('help-results').textContent).toContain('Nothing has every word of “how do I edit a zebra”; these have some of them.');
    expect(hits()).toEqual(['Files window']);
    fireEvent.keyDown(box, { key: 'Escape' });
    expect(screen.getByTestId('help-contents')).toBeTruthy();
  });

  it('search words show the best match first: the list starts at the top again, wherever the contents were scrolled', () => {
    show();
    const list = screen.getByTestId('help-list');
    list.scrollTop = 300;
    fireEvent.change(screen.getByRole('searchbox', { name: 'Search help' }), { target: { value: 'files' } });
    expect(screen.getAllByTestId('help-hit').length).toBeGreaterThan(0);
    expect(list.scrollTop).toBe(0);
    list.scrollTop = 200;
    fireEvent.change(screen.getByRole('searchbox', { name: 'Search help' }), { target: { value: 'upload' } });
    expect(list.scrollTop).toBe(0);
  });

  it('the Glossary: every term with its definition and links, and the letters A to Z', () => {
    show({ topic: 'glossary' });
    const g = screen.getByTestId('help-glossary');
    expect(within(g).getAllByRole('heading', { level: 2 }).map((h) => h.textContent)).toEqual(['Worksheet', 'Agent']);
    expect(g.textContent).toContain('The words CodeWorks uses.');
    const letters = within(g).getByRole('navigation', { name: 'Letters' });
    expect((within(letters).getByRole('button', { name: 'A' }) as HTMLButtonElement).disabled).toBe(false);
    expect((within(letters).getByRole('button', { name: 'B' }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(within(letters).getByRole('button', { name: 'W' }));
    expect(route().params).toEqual({ topic: 'glossary', anchor: 'worksheet' });
    fireEvent.click(within(g).getByRole('link', { name: 'windows' }));
    expect(route().params).toEqual({ topic: 'files' });
  });

  it('a letter clicked again, after scrolling away, jumps again; so does any link to the place already shown', () => {
    const jumps: string[] = [];
    (Element.prototype as unknown as { scrollIntoView(): void }).scrollIntoView = function scrollIntoView(this: Element) { jumps.push(this.id); };
    try {
      show({ topic: 'glossary' });
      const letters = within(screen.getByTestId('help-glossary')).getByRole('navigation', { name: 'Letters' });
      fireEvent.click(within(letters).getByRole('button', { name: 'W' }));
      fireEvent.click(within(letters).getByRole('button', { name: 'W' }));
      expect(jumps).toEqual(['help-a-worksheet', 'help-a-worksheet']);
      cleanup();
      show({ topic: 'index' });
      const index = within(screen.getByTestId('help-index')).getByRole('navigation', { name: 'Letters' });
      fireEvent.click(within(index).getByRole('button', { name: 'C' }));
      fireEvent.click(within(index).getByRole('button', { name: 'C' }));
      expect(jumps.slice(2)).toEqual(['help-a-letter-c', 'help-a-letter-c']);
      expect((screen.getByRole('button', { name: 'Back' }) as HTMLButtonElement).disabled).toBe(false); // one step back: the Index's top
      fireEvent.click(screen.getByRole('button', { name: 'Back' }));
      expect(route().params).toEqual({ topic: 'index' });
      expect((screen.getByRole('button', { name: 'Back' }) as HTMLButtonElement).disabled).toBe(true);
    } finally {
      delete (Element.prototype as unknown as { scrollIntoView?: () => void }).scrollIntoView;
    }
  });

  it('the letters stick to the top: a jump lands under them, however many rows they wrap to', () => {
    const height = vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockImplementation(function offsetHeight(this: HTMLElement) { return this.getAttribute('aria-label') === 'Letters' ? 68 : 0; });
    try {
      show({ topic: 'glossary' });
      const scroller = article().parentElement!;
      expect(scroller.style.scrollPaddingTop).toBe('68px');
      fireEvent.click(screen.getByRole('button', { name: 'Files window' }));
      expect(scroller.style.scrollPaddingTop).toBe('');
    } finally {
      height.mockRestore();
    }
  });

  it('Back also returns from a move made from outside Help: the menu bar\'s Start here, Glossary and Index', () => {
    show({ topic: 'start' });
    fireEvent.click(screen.getByRole('button', { name: 'Files window' }));
    act(() => openHelp('glossary'));
    expect(screen.getByTestId('help-glossary')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Back' }));
    expect(route().params).toEqual({ topic: 'files' });
    fireEvent.click(screen.getByRole('button', { name: 'Back' }));
    expect(route().params).toEqual({ topic: 'start' });
    expect((screen.getByRole('button', { name: 'Back' }) as HTMLButtonElement).disabled).toBe(true);
  });

  it('the Index: titles, keywords and glossary terms A to Z, each leading to its place', () => {
    show({ topic: 'index' });
    const entries = screen.getAllByTestId('help-index-entry').map((e) => e.textContent);
    expect(entries).toContain('chat — Conversation window');
    expect(entries).toContain('Worksheet — Glossary');
    expect(entries).toContain('Upload — Upload');
    expect(entries).toContain('editor — Files window');
    const idx = screen.getByTestId('help-index');
    expect(within(idx).getAllByRole('heading', { level: 2 }).map((h) => h.textContent)).toEqual(content.index.map((l) => l.letter));
    const chat = screen.getAllByTestId('help-index-entry').find((e) => e.textContent?.startsWith('chat'))!;
    fireEvent.click(within(chat).getByRole('link', { name: 'Conversation window' }));
    expect(route().params).toEqual({ topic: 'conversation' });
    fireEvent.click(screen.getByRole('button', { name: 'Index' }));
    const agent = screen.getAllByTestId('help-index-entry').find((e) => e.textContent?.startsWith('Agent'))!;
    fireEvent.click(within(agent).getByRole('link', { name: 'Glossary' }));
    expect(route().params).toEqual({ topic: 'glossary', anchor: 'agent' });
  });

  it('text only: markup stays text, only help:, https: and shot: links do anything; a picture opens full size', async () => {
    show({ topic: 'conversation' });
    const a = article();
    expect(a.querySelector('img[src="x"]')).toBeNull();
    expect(a.textContent).toContain('<img src=x onerror=alert(1)> stays text');
    expect(within(a).queryByRole('link', { name: 'bad' })).toBeNull();
    expect(within(a).getByText('bad').tagName).toBe('SPAN');
    // What the eye reads is as before; the outside link also says "(opens in a new tab)" to a screen reader only.
    const seen = a.cloneNode(true) as HTMLElement;
    seen.querySelectorAll('a[target="_blank"] span:not([aria-hidden])').forEach((x) => x.remove());
    expect(seen.textContent).toContain('stays text, bad leads nowhere, usage ↗ opens a tab.');
    const usage = within(a).getByRole('link', { name: 'usage (opens in a new tab)' });
    expect(usage.getAttribute('href')).toBe('https://claude.ai/settings/usage');
    expect(usage.getAttribute('target')).toBe('_blank');
    expect(usage.getAttribute('rel')).toContain('noreferrer');
    expect([...a.querySelectorAll('a')].every((x) => /^(\/#help\/|https:)/.test(x.getAttribute('href') ?? ''))).toBe(true);
    // A help: link's address opens Help at that place in a new tab (nav.ts reads it).
    expect(within(a).getByRole('link', { name: 'worksheet' }).getAttribute('href')).toBe('/#help/glossary/worksheet');
    expect(within(a).getByRole('link', { name: 'the Files walkthrough' }).getAttribute('href')).toBe('/#help/files/walkthrough');
    expect(within(a).getByRole('columnheader', { name: 'What it does' })).toBeTruthy();
    expect(within(a).getByText('Ctrl+Enter').tagName).toBe('CODE');
    const pic = within(a).getByRole('img', { name: 'The Conversation window' }) as HTMLImageElement;
    expect(pic.getAttribute('src')).toBe('/assets/v2-conv-abc.png');
    expect(a.textContent).toContain('Picture: Not shipped');
    fireEvent.click(within(a).getByRole('button', { name: 'The Conversation window (show full size)' }));
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByRole('img', { name: 'The Conversation window' }).getAttribute('src')).toBe('/assets/v2-conv-abc.png');
  });

  it('opened with no topic: the last one opened here, else Start here; an unknown topic, or no topics at all, says so', () => {
    localStorage.setItem(LAST_TOPIC_KEY, 'files');
    show();
    expect(screen.getByTestId('help-topic').getAttribute('data-topic')).toBe('files');
    cleanup();
    localStorage.clear();
    show();
    expect(screen.getByTestId('help-topic').getAttribute('data-topic')).toBe('start');
    cleanup();
    show({ topic: 'nope' });
    expect(screen.getByTestId('help-missing').textContent).toContain('There\'s no help topic called “nope” in this build yet.');
    expect(localStorage.getItem(LAST_TOPIC_KEY)).toBe('start');
    cleanup();
    go({ page: 'help' });
    wrap(createElement(HelpPage, { content: buildContent({}, null) }));
    expect(screen.getByTestId('help-missing').textContent).toContain('Help topics are on their way');
    expect(screen.getByTestId('help-contents').textContent).toContain('No help topics in this build yet.');
  });

  it('opened from a window (Help for this window): Back to your windows returns to the worksheet, also after moving around Help', () => {
    show({ topic: 'files', from: 'sessions' });
    fireEvent.click(screen.getByRole('button', { name: 'Conversation window' }));
    expect(route().params).toEqual({ topic: 'conversation', from: 'sessions' });
    fireEvent.click(screen.getByRole('button', { name: 'Back to your windows' }));
    expect(route()).toEqual({ page: 'sessions' });
    cleanup();
    show({ topic: 'files' });
    expect(screen.queryByRole('button', { name: 'Back to your windows' })).toBeNull();
  });

  it('in the main window openHelp goes to the Help page; over a screen, HelpOverlay shows Help, moves inside itself, and closes', async () => {
    openHelp('files', { fromWindow: true });
    expect(route()).toEqual({ page: 'help', params: { topic: 'files', from: 'sessions' } });
    openHelp();
    expect(route()).toEqual({ page: 'help', params: {} });
    act(() => useHelpOverlay.setState({ place: { topic: 'files' } }));
    wrap(createElement(HelpOverlay, { content }));
    const overlay = screen.getByTestId('help-overlay');
    expect(within(overlay).getByTestId('help-topic').getAttribute('data-topic')).toBe('files');
    fireEvent.click(within(overlay).getByRole('button', { name: 'Upload' }));
    expect(useHelpOverlay.getState().place).toEqual({ topic: 'upload' });
    expect(route()).toEqual({ page: 'help', params: {} }); // the page's route is not touched
    fireEvent.click(within(overlay).getByRole('button', { name: 'Close help' }));
    expect(useHelpOverlay.getState().place).toBeNull();
    await waitFor(() => expect(screen.queryByTestId('help-overlay')).toBeNull());
    act(() => useHelpOverlay.setState({ place: { topic: 'start' } }));
    fireEvent.keyDown(within(screen.getByTestId('help-overlay')).getByRole('searchbox', { name: 'Search help' }), { key: 'Escape' });
    expect(useHelpOverlay.getState().place).toBeNull();
  });

  it('Help over a screen is a dialog: it takes the focus when it opens, Esc closes it, and the focus goes back', async () => {
    wrap(createElement('div', null, createElement('button', { type: 'button' }, 'A window\'s menu'), createElement(HelpOverlay, { content })));
    const opener = screen.getByRole('button', { name: 'A window\'s menu' });
    opener.focus();
    act(() => useHelpOverlay.setState({ place: { topic: 'files' } }));
    const dialog = screen.getByRole('dialog', { name: 'Help' });
    expect(dialog.getAttribute('aria-modal')).toBe('true');
    // Its first control, the search box, in a browser; jsdom lays nothing out, so there the dialog itself.
    expect(dialog.contains(document.activeElement)).toBe(true);
    fireEvent.keyDown(document.activeElement!, { key: 'Escape' });
    expect(useHelpOverlay.getState().place).toBeNull();
    await waitFor(() => expect(document.activeElement).toBe(opener));
  });
});

describe('a Help address opened in a new tab (/#help/<topic>[/<anchor>])', () => {
  it('is read as the Help page at that place', () => {
    expect(helpRouteFromHash('#help/preview')).toEqual({ page: 'help', params: { topic: 'preview' } });
    expect(helpRouteFromHash('#help/glossary/worksheet')).toEqual({ page: 'help', params: { topic: 'glossary', anchor: 'worksheet' } });
    expect(helpRouteFromHash('#help/files/walkthrough')).toEqual({ page: 'help', params: { topic: 'files', anchor: 'walkthrough' } });
    for (const other of ['', '#', '#help', '#help/', '#help/Files', '#help/a/b/c', '#elsewhere']) expect(helpRouteFromHash(other)).toBeNull();
  });

  it('a page opened at such an address starts on Help there, and the address is tidied', async () => {
    history.replaceState(null, '', '/#help/files/walkthrough');
    sessionStorage.setItem('cw-route', JSON.stringify({ page: 'home' }));
    vi.resetModules();
    const fresh = await import('../nav');
    expect(fresh.useNav.getState().route).toEqual({ page: 'help', params: { topic: 'files', anchor: 'walkthrough' } });
    expect(location.hash).toBe('');
    expect(JSON.parse(sessionStorage.getItem('cw-route')!)).toEqual({ page: 'help', params: { topic: 'files', anchor: 'walkthrough' } });
    history.replaceState(null, '', '/');
  });
});
