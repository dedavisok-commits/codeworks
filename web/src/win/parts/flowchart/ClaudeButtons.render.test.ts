import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import { createElement } from 'react';
import { render, screen, fireEvent, cleanup, waitFor } from '@testing-library/react';
import { FluentProvider, webLightTheme } from '@fluentui/react-components';
import type { SessionView } from '../../../lib/types';
import type { DiagramKind } from './model/types';
import { ClaudeButtons, NO_SESSION_TIP } from './ClaudeButtons';
import { buildBuildFromDiagramPrompt, buildDrawFromCodePrompt } from './prompts';

// The Flowchart window's Claude buttons: the dialog and "Build from this diagram" put the right text in the right
// session's Up next list. Against a stand-in fetch.
// Needs React's dev build:  cd web && NODE_ENV=test npx vitest run src/win/parts/flowchart/ClaudeButtons

const PROJECT = '/srv/www/shop';
const session = (over: Record<string, unknown> = {}) =>
  ({ id: 'S 1', tmux: 'cw-shop-1', project: 'shop', cwd: PROJECT, status: 'idle', since: 0, activity: '', subagents: [], tasks: [], startedAt: 0, lastEventAt: 0, source: 'codeworks', ...over }) as unknown as SessionView;

let posts: Array<{ url: string; body: { text: string } }> = [];
let failWith = '';
let existing: string[] = [];

beforeEach(() => {
  posts = []; failWith = ''; existing = [];
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: { body?: string }) => {
    if (url.startsWith('/api/diagrams')) return { ok: true, status: 200, headers: new Headers({ 'content-type': 'application/json' }), json: async () => ({ diagrams: existing.map((name) => ({ name, path: `docs/diagrams/${name}.mmd`, kind: 'flowchart', mtime: 1, size: 1 })) }) };
    if (failWith) return { ok: false, status: 400, statusText: 'Bad', clone: undefined, headers: new Headers(), json: async () => ({ error: failWith }) };
    posts.push({ url, body: JSON.parse(init?.body ?? '{}') });
    return { ok: true, status: 200, headers: new Headers({ 'content-type': 'application/json' }), json: async () => ({ job: { id: 'j4' } }) };
  }));
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

function mount(over: { session?: SessionView | null; name?: string | null; kind?: DiagramKind | null; flush?: () => Promise<boolean> } = {}) {
  const onSent = vi.fn();
  const flush = over.flush ?? vi.fn(async () => true);
  render(createElement(FluentProvider, { theme: webLightTheme },
    createElement(ClaudeButtons, {
      session: over.session === undefined ? session() : over.session, project: PROJECT,
      name: over.name === undefined ? null : over.name, kind: over.kind ?? null, flush, onSent,
    })));
  return { onSent, flush };
}
const typeRequest = (text: string) => fireEvent.change(screen.getByLabelText('What should Claude draw?'), { target: { value: text } });

describe('Draw this from the code (from the list)', () => {
  it('has no Build button and sends the built text to the session\'s Up next', async () => {
    const { onSent } = mount();
    expect(screen.queryByText('Build from this diagram')).toBeNull();
    fireEvent.click(screen.getByText('Draw this from the code'));
    const send = await screen.findByRole('button', { name: 'Send to Claude' });
    expect((send as HTMLButtonElement).disabled).toBe(true);
    typeRequest('how a user signs in');
    expect((screen.getByLabelText('Diagram name') as HTMLInputElement).value).toBe('how-a-user-signs-in');
    expect(screen.getByText('Saved as docs/diagrams/how-a-user-signs-in.mmd')).toBeTruthy();
    fireEvent.click(screen.getByRole('radio', { name: /Database layout/ }));
    fireEvent.click(send);
    await waitFor(() => expect(posts).toHaveLength(1));
    expect(posts[0].url).toBe('/api/sessions/S%201/up-next');
    expect(posts[0].body.text).toBe(buildDrawFromCodePrompt({ project: PROJECT, name: 'how-a-user-signs-in', kind: 'er', what: 'how a user signs in', redraw: false }));
    await waitFor(() => expect(onSent).toHaveBeenCalledWith('Sent to Claude: it starts when the session is free (Up next j4)'));
    await waitFor(() => expect(screen.queryByText('What should Claude draw?')).toBeNull());
  });

  it('Enter in the name sends; a bad name keeps Send off', async () => {
    mount();
    fireEvent.click(screen.getByText('Draw this from the code'));
    await screen.findByText('What should Claude draw?');
    typeRequest('the database tables');
    const name = screen.getByLabelText('Diagram name');
    fireEvent.change(name, { target: { value: '-bad/name' } });
    expect((screen.getByRole('button', { name: 'Send to Claude' }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.keyDown(name, { key: 'Enter' });
    expect(posts).toHaveLength(0);
    fireEvent.change(name, { target: { value: 'tables' } });
    fireEvent.keyDown(name, { key: 'Enter' });
    await waitFor(() => expect(posts).toHaveLength(1));
    expect(posts[0].body.text).toContain('/srv/www/shop/docs/diagrams/tables.mmd');
    expect(posts[0].body.text).toContain('Pick the kind that fits best');
  });

  it('a server refusal shows in the dialog, which stays open with what was typed', async () => {
    const { onSent } = mount();
    failWith = 'No such session';
    fireEvent.click(screen.getByText('Draw this from the code'));
    await screen.findByText('What should Claude draw?');
    typeRequest('src/payments');
    fireEvent.click(screen.getByRole('button', { name: 'Send to Claude' }));
    expect(await screen.findByText(/No such session/)).toBeTruthy();
    expect((screen.getByLabelText('What should Claude draw?') as HTMLTextAreaElement).value).toBe('src/payments');
    expect(onSent).not.toHaveBeenCalled();
  });
});

describe('a new diagram never lands on one that exists', () => {
  it('takes a free name when the request\'s name is taken, and refuses a typed one', async () => {
    existing = ['how-a-user-signs-in'];
    mount();
    fireEvent.click(screen.getByText('Draw this from the code'));
    await screen.findByRole('button', { name: 'Send to Claude' });
    await waitFor(() => expect(vi.mocked(fetch)).toHaveBeenCalled());
    await new Promise((r) => setTimeout(r, 0));
    typeRequest('how a user signs in');
    const name = (await screen.findByLabelText('Name')) as HTMLInputElement;
    await waitFor(() => expect(name.value).toBe('how-a-user-signs-in 2'));
    fireEvent.change(name, { target: { value: 'How-a-user-signs-in' } });
    expect(await screen.findByText('There is already a diagram called How-a-user-signs-in.')).toBeTruthy();
    expect((screen.getByRole('button', { name: 'Send to Claude', hidden: true }) as HTMLButtonElement).disabled).toBe(true);
  });
});

describe('Draw this from the code (from an open diagram)', () => {
  it('redraws this diagram by default, or makes a new one', async () => {
    mount({ name: 'login', kind: 'flowchart' });
    fireEvent.click(screen.getByText('Draw this from the code'));
    await screen.findByText('What should Claude draw?');
    expect(screen.queryByLabelText('Diagram name')).toBeNull();
    typeRequest('how a user signs in');
    fireEvent.click(screen.getByRole('button', { name: 'Send to Claude' }));
    await waitFor(() => expect(posts).toHaveLength(1));
    expect(posts[0].body.text).toBe(buildDrawFromCodePrompt({ project: PROJECT, name: 'login', kind: 'flowchart', what: 'how a user signs in', redraw: true }));
    expect(posts[0].body.text).toContain('This diagram already exists');

    cleanup(); posts = [];
    mount({ name: 'login', kind: 'flowchart' });
    fireEvent.click(screen.getByText('Draw this from the code'));
    await screen.findByText('What should Claude draw?');
    fireEvent.click(screen.getByRole('radio', { name: 'Make a new one' }));
    typeRequest('the pages');
    fireEvent.click(screen.getByRole('button', { name: 'Send to Claude' }));
    await waitFor(() => expect(posts).toHaveLength(1));
    expect(posts[0].body.text).toContain('docs/diagrams/the-pages.mmd');
    expect(posts[0].body.text).not.toContain('This diagram already exists');
  });
});

describe('Build from this diagram', () => {
  it('saves first, then sends', async () => {
    const order: string[] = [];
    const flush = vi.fn(async () => { order.push(`flush(posts=${posts.length})`); return true; });
    const { onSent } = mount({ name: 'login', kind: 'flowchart', flush });
    fireEvent.click(screen.getByText('Build from this diagram'));
    await waitFor(() => expect(posts).toHaveLength(1));
    expect(order).toEqual(['flush(posts=0)']);
    expect(posts[0].url).toBe('/api/sessions/S%201/up-next');
    expect(posts[0].body.text).toBe(buildBuildFromDiagramPrompt({ project: PROJECT, name: 'login' }));
    await waitFor(() => expect(onSent).toHaveBeenCalledWith('Sent to Claude: it starts when the session is free (Up next j4)'));
  });

  it('does not send when the save fails', async () => {
    const flush = vi.fn(async () => false);
    const { onSent } = mount({ name: 'login', flush });
    fireEvent.click(screen.getByText('Build from this diagram'));
    await waitFor(() => expect(flush).toHaveBeenCalledTimes(1));
    await new Promise((r) => setTimeout(r, 20));
    expect(posts).toHaveLength(0);
    expect(onSent.mock.calls[0][0]).toContain("isn't saved yet");
  });
});

describe('no running session', () => {
  it.each([
    ['none', null],
    ['ended', session({ status: 'done' })],
    ['no terminal', session({ tmux: undefined })],
  ])('both buttons are off with the reason (%s)', (_n, s) => {
    mount({ session: s as SessionView | null, name: 'login' });
    for (const label of ['Draw this from the code', 'Build from this diagram']) {
      const b = screen.getByText(label).closest('button') as HTMLButtonElement;
      expect(b.disabled).toBe(true);
      expect(b.parentElement?.getAttribute('title')).toBe(NO_SESSION_TIP);
    }
    fireEvent.click(screen.getByText('Draw this from the code'));
    expect(screen.queryByText('What should Claude draw?')).toBeNull();
    expect(posts).toHaveLength(0);
  });
});
