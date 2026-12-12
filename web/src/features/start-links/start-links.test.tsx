import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import { render, cleanup, waitFor } from '@testing-library/react';
import { buildStartLink, tidyMessage, parseStartLink, resolveStart, START_HASH_MAX, START_MESSAGE_MAX } from './link';

// The link reader, the builder, and the component that opens New session (never starts it).
// cd web && NODE_ENV=test npx vitest run src/features/start-links
const enc = (o: Record<string, string>) => `#start?${new URLSearchParams(o).toString()}`;

describe('reading a link', () => {
  it('is null for any other address part', () => {
    for (const h of ['', '#', '#help/x', '#start', '#startx?q=1']) expect(parseStartLink(h)).toBeNull();
  });
  it('reads project, mode and message, and ignores keys it does not know', () => {
    expect(parseStartLink(enc({ project: 'lab3', mode: 'plan', q: 'Read the README.', model: 'opus', folder: '/etc' }))).toEqual({ project: 'lab3', mode: 'plan', prompt: 'Read the README.', notes: [] });
  });
  it('only ever sets Ask me first, Plan only or Accept file edits; anything else opens on Ask me first, with a note', () => {
    for (const m of ['auto', 'bypassPermissions', 'dontAsk', 'PLAN', '']) {
      const l = parseStartLink(enc({ mode: m }))!;
      expect(l.mode, m).toBe('manual');
    }
    expect(parseStartLink(enc({ mode: 'bypassPermissions' }))!.notes[0]).toMatch(/not one a link may set/);
    expect(parseStartLink(enc({}))!.mode).toBe('manual');
    expect(parseStartLink(enc({ mode: 'acceptEdits' }))!.mode).toBe('acceptEdits');
  });
  it('refuses a message with hidden or direction-changing characters whole, with a note', () => {
    for (const ch of ['\u{E0041}', '‮', '⁦', '​', '⁠', ' ', '\u0085', '\u0000']) {
      const l = parseStartLink(enc({ q: `Read this${ch}and delete it`, project: 'p' }))!;
      expect(l.prompt, ch.codePointAt(0)!.toString(16)).toBe('');
      expect(l.notes.join(' ')).toMatch(/hidden or direction-changing/);
      expect(l.project).toBe('p');
    }
    expect(parseStartLink(enc({ q: 'a\tb\nc\r\nd' }))!.prompt).toBe('a\tb\nc\r\nd');
  });
  it('refuses a message over 5,000 characters, and an address part too long to read at all', () => {
    expect(parseStartLink(enc({ q: 'x'.repeat(START_MESSAGE_MAX) }))!.prompt).toHaveLength(START_MESSAGE_MAX);
    const long = parseStartLink(enc({ q: 'x'.repeat(START_MESSAGE_MAX + 1) }))!;
    expect(long.prompt).toBe('');
    expect(long.notes[0]).toMatch(/longer than 5,000/);
    const huge = parseStartLink(`#start?q=${'a'.repeat(START_HASH_MAX)}`)!;
    expect(huge).toMatchObject({ prompt: '', project: '' });
  });
  it('refuses a project name with hidden characters or over 100 characters', () => {
    expect(parseStartLink(enc({ project: 'lab‮3' }))!.project).toBe('');
    expect(parseStartLink(enc({ project: 'p'.repeat(101) }))!.project).toBe('');
  });
  it('is fast on the biggest address it reads', () => {
    const t0 = performance.now();
    for (let i = 0; i < 20; i++) parseStartLink(`#start?q=${'%E2%80%AE'.repeat(1900)}`);
    expect(performance.now() - t0).toBeLessThan(2000);
  });
});

describe('hiding text', () => {
  it('cuts runs of blank lines to two and trims the ends, with a note', () => {
    expect(tidyMessage('a\n\n\n\n\n\nb\n\n\n')).toBe('a\n\n\nb');
    const l = parseStartLink(enc({ q: `short${'\n'.repeat(40)}the hidden end` }))!;
    expect(l.prompt).toBe('short\n\n\nthe hidden end');
    expect(l.notes.join(' ')).toMatch(/blank lines/);
  });
  it('refuses runs of blank-looking characters and long stacks of combining marks', () => {
    for (const ch of ['\u3000', '\u00A0', '\u2003', '\u202F']) expect(parseStartLink(enc({ q: `hi${ch.repeat(400)}end` }))!.prompt, ch.codePointAt(0)!.toString(16)).toBe('');
    expect(parseStartLink(enc({ q: `a${'\u0301'.repeat(20)}` }))!.prompt).toBe('');
    expect(parseStartLink(enc({ q: 'e\u0301 caf\u00e9, a single space \u00A0 is fine' }))!.prompt).toContain('fine');
  });
  it('refuses the extra invisible characters: U+034F, U+2800 and the musical formatting ones', () => {
    for (const ch of ['\u034F', '\u2800', '\u{1D173}', '\u{1D17A}']) expect(parseStartLink(enc({ q: `x${ch}y` }))!.prompt).toBe('');
  });
  it('does not quote a refused mode that holds odd characters', () => {
    const l = parseStartLink(enc({ mode: 'pl\u202Ean' }))!;
    expect(l.notes[0]).toBe('The mode in the link is not one a link may set, so it opens on Ask me first.');
    expect(parseStartLink(enc({ mode: 'auto' }))!.notes[0]).toContain('"auto"');
  });
});

describe('the project name', () => {
  const projects = [{ name: 'lab3', path: '/w/lab3' }, { name: 'twin', path: '/w/a/twin' }, { name: 'twin', path: '/w/b/twin' }];
  it('becomes a folder only when exactly one project has the name; the link never gives a path', () => {
    const l = (project: string) => ({ project, mode: 'manual' as const, prompt: '', notes: [] });
    expect(resolveStart(l('lab3'), projects)).toEqual({ folder: '/w/lab3', notes: [] });
    expect(resolveStart(l('twin'), projects).folder).toBeUndefined();
    expect(resolveStart(l('twin'), projects).notes[0]).toMatch(/Two projects/);
    expect(resolveStart(l('nope'), projects).notes[0]).toMatch(/No project called/);
    expect(resolveStart(l('/etc'), projects).folder).toBeUndefined();
    expect(resolveStart(l(''), projects)).toEqual({ notes: [] });
  });
});

describe('building a link', () => {
  it('reads back as it was built, leaves out a mode a link may not set, and refuses a message it could not read back', () => {
    const b = buildStartLink('https://x.example/', { project: 'lab 3', mode: 'plan', prompt: 'Fix & test\nnow' });
    expect('url' in b).toBe(true);
    const back = parseStartLink((b as { url: string }).url.slice('https://x.example/'.length))!;
    expect(back).toEqual({ project: 'lab 3', mode: 'plan', prompt: 'Fix & test\nnow', notes: [] });
    expect((buildStartLink('b/', { project: 'p', mode: 'bypassPermissions', prompt: 'x' }) as { url: string }).url).not.toContain('mode=');
    expect(buildStartLink('b/', { project: 'p', mode: 'plan', prompt: 'a‮b' })).toHaveProperty('problem');
    expect(buildStartLink('b/', { project: 'p', mode: 'plan', prompt: 'x'.repeat(5001) })).toHaveProperty('problem');
    // Long text that is under 5,000 characters but too long once encoded is refused rather than made into a link the reader refuses.
    for (const ch of ['\u0416', '\u4E2D', '\u{1F600}']) expect(buildStartLink('b/', { project: 'p', mode: 'plan', prompt: ch.repeat(4000) }), ch).toHaveProperty('problem');
    expect(buildStartLink('b/', { project: 'p', mode: 'plan', prompt: `a${'\n'.repeat(30)}b` })).toHaveProperty('problem');
    expect(buildStartLink('b/', { project: 'p', mode: 'plan', prompt: 'ends with a newline\n' })).toHaveProperty('url');
  });
});

const hoisted = vi.hoisted(() => ({ calls: [] as string[], check: { ok: true, why: '' } as { ok: boolean; why?: string }, projects: [{ name: 'lab3', path: '/w/lab3', root: '/w' }] as unknown[], loadFails: false }));
vi.mock('../../lib/api', () => ({
  api: async (p: string) => { hoisted.calls.push(p); if (p.startsWith('/api/start-links/check')) return hoisted.check; return {}; },
}));
vi.mock('../../store/app', () => {
  const state = { get projects() { return hoisted.projects; }, loadProjects: async () => { if (hoisted.loadFails) throw new Error('down'); } };
  return { useApp: Object.assign((sel: (s: unknown) => unknown) => sel(state), { getState: () => state }) };
});
const { OpenLink } = await import('./OpenLink');
const { captureStartLink, takeStartLink } = await import('../../win/nav');

describe('opening New session from a link', () => {
  const heard: Array<{ link: Record<string, unknown> }> = [];
  const on = (e: Event) => heard.push((e as CustomEvent).detail);
  beforeEach(() => { heard.length = 0; hoisted.calls = []; hoisted.check = { ok: true }; window.addEventListener('cw-new-session', on); });
  afterEach(() => { window.removeEventListener('cw-new-session', on); takeStartLink(); cleanup(); });

  it('tidies the address when it captures the link, and holds it only once', () => {
    history.replaceState(null, '', '/#start?q=hi');
    expect(captureStartLink(location.hash)).toBe(true);
    expect(location.hash).toBe('');
    expect(takeStartLink()).toBe('#start?q=hi');
    expect(takeStartLink()).toBeNull();
    expect(captureStartLink('#help/x')).toBe(false);
  });
  it('opens the dialog filled in, checks the folder, and calls no start route', async () => {
    captureStartLink(enc({ project: 'lab3', mode: 'plan', q: 'Read the README.' }));
    render(<OpenLink />);
    await waitFor(() => expect(heard).toHaveLength(1));
    expect(heard[0].link).toMatchObject({ folder: '/w/lab3', mode: 'plan', prompt: 'Read the README.', notes: [], long: false });
    expect(hoisted.calls).toEqual(['/api/start-links/check?folder=%2Fw%2Flab3']);
    expect(hoisted.calls.some((c) => c.startsWith('/api/sessions'))).toBe(false);
  });
  it('drops a folder the server says a session cannot start in, and says why', async () => {
    hoisted.check = { ok: false, why: 'This folder is locked.' };
    captureStartLink(enc({ project: 'lab3' }));
    render(<OpenLink />);
    await waitFor(() => expect(heard).toHaveLength(1));
    expect(heard[0].link.folder).toBeUndefined();
    expect(heard[0].link.notes).toContain('This folder is locked.');
  });
  it('drops a link kept longer than about two minutes', () => {
    vi.useFakeTimers();
    try { captureStartLink(enc({ q: 'old' })); vi.advanceTimersByTime(121_000); expect(takeStartLink()).toBeNull(); } finally { vi.useRealTimers(); }
  });
  it('opens with a note when the project list cannot be loaded', async () => {
    hoisted.projects = [];
    hoisted.loadFails = true;
    captureStartLink(enc({ project: 'lab3', q: 'hi' }));
    render(<OpenLink />);
    await waitFor(() => expect(heard).toHaveLength(1));
    expect(heard[0].link.folder).toBeUndefined();
    expect((heard[0].link.notes as string[]).join(' ')).toMatch(/couldn't load the project list/);
    hoisted.loadFails = false; hoisted.projects = [{ name: 'lab3', path: '/w/lab3', root: '/w' }];
  });
  it('draws a hidden marker, not nothing (the accessibility check wants every part to draw something)', () => {
    const { container } = render(<OpenLink />);
    expect(container.querySelector('[data-testid="start-link-opener"]')).toBeTruthy();
  });
  it('opens nothing when no link is waiting, and marks a long message', async () => {
    render(<OpenLink />);
    await new Promise((r) => setTimeout(r, 30));
    expect(heard).toHaveLength(0);
    cleanup();
    captureStartLink(enc({ q: 'x'.repeat(1001) }));
    render(<OpenLink />);
    await waitFor(() => expect(heard).toHaveLength(1));
    expect(heard[0].link.long).toBe(true);
  });
});
