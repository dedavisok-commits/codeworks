import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import { createElement } from 'react';
import { render, screen, fireEvent, cleanup, waitFor, act } from '@testing-library/react';
import { FluentProvider, webLightTheme } from '@fluentui/react-components';
import type { SessionView } from '../../lib/types';

// Needs React's dev build:  cd web && NODE_ENV=test npx vitest run src/win/parts/RulesMemory.render.test.ts
const reactDevBuild = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env?.NODE_ENV !== 'production';

const calls: Array<{ path: string; method?: string; body?: unknown }> = [];
let handler: (path: string, opts: { method?: string; body?: unknown }) => unknown = () => ({});
vi.mock('../../lib/api', async (orig) => {
  const real = await orig<typeof import('../../lib/api')>();
  return { ...real, api: vi.fn(async (p: string, opts: { method?: string; body?: unknown } = {}) => { calls.push({ path: p, ...opts }); return handler(p, opts); }) };
});
// Dictation stand-in: records the props of every render, so a test can finish an "old" dictation later.
const mics: Array<{ onText: (t: string) => void; onError: (m: string) => void }> = [];
vi.mock('./MicButton', async () => {
  const { createElement: h } = await import('react');
  return { default: (p: { onText: (t: string) => void; onError: (m: string) => void }) => { mics.push(p); return h('button', { 'data-testid': 'mic-button', onClick: () => p.onError('Microphone blocked') }, 'Dictate'); } };
});

const { ApiError } = await import('../../lib/api');
const { default: RulesMemory, readDraft, appendBlock } = await import('./RulesMemory');
const { useApp } = await import('../../store/app');

const DIR = '/srv/www/foo';
const session = { id: 'S1', tmux: 'cw-foo-1', project: 'foo', cwd: DIR, status: 'idle', since: 0, activity: '', subagents: [], tasks: [], startedAt: 0, lastEventAt: 0, source: 'codeworks' } as unknown as SessionView;
const wrap = () => createElement(FluentProvider, { theme: webLightTheme }, createElement(RulesMemory, { session, project: DIR }));
const rules = (claudeMd: Record<string, unknown>, entries: unknown[] = []) => ({ project: DIR, claudeMd, memoryDir: '/home/x/.claude/projects/-srv-www-foo/memory', memory: { index: null, entries } });
const editor = () => screen.getByRole('textbox', { name: 'CLAUDE.md' }) as HTMLTextAreaElement;
const type = (el: HTMLElement, value: string) => fireEvent.change(el, { target: { value } });

beforeEach(() => {
  calls.length = 0; mics.length = 0; localStorage.clear();
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  useApp.setState({ projects: [{ name: 'foo', path: DIR }] as never });
});
afterEach(() => { vi.unstubAllGlobals(); cleanup(); localStorage.clear(); });

describe.skipIf(!reactDevBuild)('Rules & memory window', () => {
  it('#7: a save conflict shows the disk version beside his text; Keep mine saves over that version', async () => {
    let disk = { state: 'ok', text: '# foo\n', hash: 'h1' };
    handler = (p, o) => {
      if (p.startsWith('/api/projects/rules?')) return rules(disk);
      if (p === '/api/projects/template') return { sections: [] };
      if (p === '/api/projects/rules/claude-md') {
        const b = o.body as { baseHash: string; text: string };
        if (b.baseHash !== disk.hash) throw new ApiError(409, 'CLAUDE.md changed on disk since you opened it.');
        disk = { state: 'ok', text: b.text, hash: 'h3' };
        return { hash: 'h3' };
      }
      return {};
    };
    render(wrap());
    await waitFor(() => expect(editor().value).toBe('# foo\n'));
    disk = { state: 'ok', text: '# foo\nfrom a session\n', hash: 'h2' };
    type(editor(), '# foo\nmine\n');
    fireEvent.click(screen.getByTestId('claude-md-save'));
    await waitFor(() => expect(screen.getByTestId('claude-md-disk').textContent).toBe('# foo\nfrom a session\n'));
    expect(editor().value).toBe('# foo\nmine\n');
    expect((screen.getByTestId('claude-md-save') as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(screen.getByTestId('claude-md-mine'));
    await waitFor(() => expect(screen.queryByTestId('claude-md-conflict')).toBeNull());
    const puts = calls.filter((c) => c.method === 'PUT');
    expect(puts.map((c) => (c.body as { baseHash: string }).baseHash)).toEqual(['h1', 'h2']);
    expect(disk.text).toBe('# foo\nmine\n');
    expect(screen.getByText('Saved.')).toBeTruthy();
    expect(readDraft(DIR)).toBeNull();
  });

  it('#7: Use theirs puts the disk version in the editor', async () => {
    handler = (p) => {
      if (p.startsWith('/api/projects/rules?')) return rules({ state: 'ok', text: calls.some((c) => c.method === 'PUT') ? 'theirs\n' : 'old\n', hash: calls.some((c) => c.method === 'PUT') ? 'h2' : 'h1' });
      if (p === '/api/projects/template') return { sections: [] };
      if (p === '/api/projects/rules/claude-md') throw new ApiError(409, 'changed');
      return {};
    };
    render(wrap());
    await waitFor(() => expect(editor().value).toBe('old\n'));
    type(editor(), 'mine\n');
    fireEvent.click(screen.getByTestId('claude-md-save'));
    await screen.findByTestId('claude-md-conflict');
    fireEvent.click(screen.getByTestId('claude-md-theirs'));
    expect(editor().value).toBe('theirs\n');
    expect(screen.queryByTestId('claude-md-disk')).toBeNull();
    expect(screen.getByText('Saved.')).toBeTruthy();
  });

  it('#8: Save to memory keeps unsaved CLAUDE.md edits and refreshes only the memory list', async () => {
    let entries: unknown[] = [];
    handler = (p) => {
      if (p.startsWith('/api/projects/rules?')) return rules({ state: 'ok', text: '# foo\n', hash: 'h1' }, entries);
      if (p === '/api/projects/template') return { sections: [] };
      if (p === '/api/projects/rules/memory') { entries = [{ file: 'billing.md', name: 'billing', description: '', type: 'project', body: 'Monthly.' }]; return { files: ['billing.md'] }; }
      return {};
    };
    render(wrap());
    await waitFor(() => expect(editor().value).toBe('# foo\n'));
    type(editor(), '# foo\nunsaved\n');
    fireEvent.click(screen.getByText('Add a memory entry'));
    type(screen.getByLabelText('Memory 1 title'), 'Billing');
    type(screen.getByLabelText('Memory 1 text'), 'Monthly.');
    fireEvent.click(screen.getByTestId('memory-save'));
    await screen.findByText('Added 1 memory entry.');
    await waitFor(() => expect(screen.getAllByTestId('memory-entry')).toHaveLength(1));
    expect(editor().value).toBe('# foo\nunsaved\n');
    expect(screen.getByText('Not saved yet.')).toBeTruthy();
    const posted = calls.find((c) => c.path === '/api/projects/rules/memory')!.body as { entries: Array<Record<string, unknown>> };
    expect(posted.entries[0]).toEqual({ name: 'Billing', description: '', type: 'project', body: 'Monthly.' });
  });

  it('#9: unsaved text survives the window remounting, and a save clears it', async () => {
    handler = (p) => {
      if (p.startsWith('/api/projects/rules?')) return rules({ state: 'ok', text: '# foo\n', hash: 'h1' });
      if (p === '/api/projects/template') return { sections: [] };
      if (p === '/api/projects/rules/claude-md') return { hash: 'h2' };
      return {};
    };
    const first = render(wrap());
    await waitFor(() => expect(editor().value).toBe('# foo\n'));
    type(editor(), '# foo\nkeep me\n');
    first.unmount();
    expect(readDraft(DIR)).toEqual({ text: '# foo\nkeep me\n', base: 'h1' });
    render(wrap());
    await waitFor(() => expect(editor().value).toBe('# foo\nkeep me\n'));
    expect(screen.getByText('Not saved yet.')).toBeTruthy();
    fireEvent.click(screen.getByTestId('claude-md-save'));
    await screen.findByText('Saved.');
    expect(readDraft(DIR)).toBeNull();
  });

  it('#9: a draft made on an older version reopens as a conflict', async () => {
    localStorage.setItem(`cw-rules-draft:${DIR}`, JSON.stringify({ text: 'mine\n', base: 'h0' }));
    handler = (p) => (p.startsWith('/api/projects/rules?') ? rules({ state: 'ok', text: 'theirs\n', hash: 'h1' }) : { sections: [] });
    render(wrap());
    await waitFor(() => expect(editor().value).toBe('mine\n'));
    expect(screen.getByTestId('claude-md-disk').textContent).toBe('theirs\n');
  });

  it('#13: dictation errors show, and a dictation that finishes late appends to what was typed meanwhile', async () => {
    handler = (p) => (p.startsWith('/api/projects/rules?') ? rules({ state: 'ok', text: '', hash: 'h1' }) : { sections: [] });
    render(wrap());
    await screen.findByRole('textbox', { name: 'CLAUDE.md' });
    fireEvent.click(screen.getByText('Add a memory entry'));
    fireEvent.click(screen.getByTestId('mic-button'));
    expect(screen.getByText('Microphone blocked')).toBeTruthy();
    const stale = mics[mics.length - 1];
    type(screen.getByLabelText('Memory 1 text'), 'typed meanwhile');
    act(() => stale.onText('and dictated'));
    expect((screen.getByLabelText('Memory 1 text') as HTMLTextAreaElement).value).toBe('typed meanwhile and dictated');
  });

  it('#7: a file that grew too large on disk before Save (413) is left alone: reason shown, editor read-only, text kept', async () => {
    const big = { state: 'too-large', text: null, hash: null, error: 'CLAUDE.md is 300 KB, more than the 256 KB this window opens, so it is left alone.' };
    let disk: Record<string, unknown> = { state: 'ok', text: '# foo\n', hash: 'h1' };
    handler = (p) => {
      if (p.startsWith('/api/projects/rules?')) return rules(disk);
      if (p === '/api/projects/template') return { sections: [] };
      if (p === '/api/projects/rules/claude-md') { disk = big; throw new ApiError(413, `${big.error} Nothing was saved.`); }
      return {};
    };
    render(wrap());
    await waitFor(() => expect(editor().value).toBe('# foo\n'));
    type(editor(), '# foo\nmine\n');
    fireEvent.click(screen.getByTestId('claude-md-save'));
    await screen.findByTestId('claude-md-locked');
    expect(screen.getByText(`${big.error} Nothing was saved.`)).toBeTruthy();
    expect(editor().value).toBe('# foo\nmine\n');
    expect(editor().readOnly).toBe(true);
    expect((screen.getByTestId('claude-md-save') as HTMLButtonElement).disabled).toBe(true);
    expect(screen.queryByTestId('claude-md-conflict')).toBeNull();
    expect(readDraft(DIR)?.text).toBe('# foo\nmine\n');
  });

  it('#7: text too long for Save (413) only says so; the editor stays editable', async () => {
    handler = (p) => {
      if (p.startsWith('/api/projects/rules?')) return rules({ state: 'ok', text: '# foo\n', hash: 'h1' });
      if (p === '/api/projects/template') return { sections: [] };
      if (p === '/api/projects/rules/claude-md') throw new ApiError(413, 'CLAUDE.md is too long');
      return {};
    };
    render(wrap());
    await waitFor(() => expect(editor().value).toBe('# foo\n'));
    type(editor(), '# foo\nlong\n');
    fireEvent.click(screen.getByTestId('claude-md-save'));
    await screen.findByText('CLAUDE.md is too long');
    await waitFor(() => expect(calls.filter((c) => c.path.startsWith('/api/projects/rules?'))).toHaveLength(2));
    expect(screen.queryByTestId('claude-md-locked')).toBeNull();
    expect(screen.queryByTestId('claude-md-conflict')).toBeNull();
    expect(editor().readOnly).toBe(false);
  });

  it('a CLAUDE.md that is there but cannot be shown is left alone, with the reason', async () => {
    handler = (p) => (p.startsWith('/api/projects/rules?') ? rules({ state: 'not-a-file', text: null, hash: null, error: 'CLAUDE.md is a link; it is left alone.' }) : { sections: [] });
    render(wrap());
    await screen.findByTestId('claude-md-locked');
    expect(screen.getByText('CLAUDE.md is a link; it is left alone.')).toBeTruthy();
    expect(editor().readOnly).toBe(true);
    expect(screen.queryByText(/not there yet/)).toBeNull();
  });

  it('#53: an @AGENTS.md line asked for lands in the editor unsaved, once; a locked file is left alone; saving stays his', async () => {
    const { RULES_INSERT_EVENT } = await import('./rulesOpen');
    handler = (p) => (p.startsWith('/api/projects/rules?') ? rules({ state: 'ok', text: '# foo\n', hash: 'h1' }) : p === '/api/projects/template' ? { sections: [] } : {});
    render(wrap());
    await waitFor(() => expect(editor().value).toBe('# foo\n'));
    const send = (line: string, project = DIR) => act(() => { window.dispatchEvent(new CustomEvent(RULES_INSERT_EVENT, { detail: { project, line } })); });
    send('@AGENTS.md', '/projects/other');
    expect(editor().value).toBe('# foo\n');
    send('@AGENTS.md');
    await waitFor(() => expect(editor().value).toBe('# foo\n\n@AGENTS.md\n'));
    expect(screen.getByText(/not saved yet: press Save/i)).toBeTruthy();
    send('@AGENTS.md');
    await waitFor(() => expect(screen.getByText(/already in CLAUDE.md/)).toBeTruthy());
    expect(editor().value).toBe('# foo\n\n@AGENTS.md\n');
    expect(calls.some((c) => c.method === 'PUT')).toBe(false);
  });
  it('#53: Open it with unsaved edits does not move to a stale line', async () => {
    const { RULES_OPEN_EVENT } = await import('./rulesOpen');
    handler = (p) => (p.startsWith('/api/projects/rules?') ? rules({ state: 'ok', text: 'a\nb\n', hash: 'h1' }) : p === '/api/projects/template' ? { sections: [] } : {});
    render(wrap());
    await waitFor(() => expect(editor().value).toBe('a\nb\n'));
    type(editor(), 'a\nb\nc\n');
    act(() => { window.dispatchEvent(new CustomEvent(RULES_OPEN_EVENT, { detail: { project: DIR, line: 2 } })); });
    await waitFor(() => expect(screen.getByText(/Save or discard your edits first/)).toBeTruthy());
  });

  it('#53: adding a block at the end is quick with a very long run of newlines, and keeps the blank line', () => {
    expect(appendBlock('# foo\n', '@AGENTS.md')).toBe('# foo\n\n@AGENTS.md\n');
    expect(appendBlock('', 'x')).toBe('x\n');
    expect(appendBlock('\n\n', 'x')).toBe('x\n');
    const t0 = performance.now();
    const out = appendBlock('# foo' + '\n'.repeat(200_000), '@AGENTS.md');
    expect(out).toBe('# foo\n\n@AGENTS.md\n');
    expect(performance.now() - t0).toBeLessThan(500);
  });

  it('#50: a memory note proposed by another block lands as a row of the Add to memory form, kind How to work, and is not saved', async () => {
    const { RULES_MEMORY_EVENT } = await import('./rulesOpen');
    handler = (p) => (p.startsWith('/api/projects/rules?') ? rules({ state: 'ok', text: '# foo\n', hash: 'h1' }) : p === '/api/projects/template' ? { sections: [] } : {});
    render(wrap());
    await waitFor(() => expect(editor().value).toBe('# foo\n'));
    const send = (project: string, name: string, body: string) => act(() => { window.dispatchEvent(new CustomEvent(RULES_MEMORY_EVENT, { detail: { project, name, body } })); });
    send('/projects/other', 'x', 'not mine');
    expect(screen.queryAllByTestId('memory-draft')).toHaveLength(0);
    send(DIR, 'Use tabs', 'Use tabs, not spaces');
    await waitFor(() => expect(screen.getAllByTestId('memory-draft')).toHaveLength(1));
    expect((screen.getByLabelText('Memory 1 text') as HTMLTextAreaElement).value).toBe('Use tabs, not spaces');
    expect(screen.getByText(/not saved until you press Save to memory/)).toBeTruthy();
    expect(calls.some((c) => c.method === 'PUT' || c.path === '/api/projects/rules/memory')).toBe(false);
  });
});
