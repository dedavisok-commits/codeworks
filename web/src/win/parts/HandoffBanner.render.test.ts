import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import { createElement } from 'react';
import { render, screen, cleanup, fireEvent } from '@testing-library/react';
import { FluentProvider, webLightTheme } from '@fluentui/react-components';
import type { SessionView } from '../../lib/types';

// Handoff in one flow, in the Conversation window: "waiting for Claude to write" the file Handoff named, then "Handoff
// written · Start the new session", then a link to the session carrying on. Invented stand-ins only.
// Needs React's dev build:  cd web && NODE_ENV=test npx vitest run src/win/parts/HandoffBanner.render.test.ts
const reactDevBuild = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env?.NODE_ENV !== 'production';

const calls: string[] = [];
vi.mock('../../lib/api', async (orig) => {
  const real = await orig<typeof import('../../lib/api')>();
  return { ...real, api: vi.fn(async (p: string) => { calls.push(p); return p.startsWith('/api/handoffs/file') ? { text: '# Handoff: invoice export\n\n- [ ] next step', truncated: false } : {}; }) };
});
vi.mock('../Shell', () => ({ sessionLabel: (s: { name?: string; id: string }) => s.name ?? s.id }));
vi.mock('./actions', async (orig) => ({ ...(await orig<typeof import('./actions')>()), openSheet: vi.fn(async () => undefined) }));

const { HandoffBanner } = await import('./HandoffBanner');
const { useApp } = await import('../../store/app');
const { openSheet } = await import('./actions');

const FILE = '/srv/www/shop/.codeworks/handoff-2026-10-13-0912.md';
const sess = (id: string, extra: Partial<SessionView> = {}) => ({
  id, tmux: `cw-${id}`, name: id, project: 'shop', cwd: '/srv/www/shop', status: 'idle', since: 1, activity: '', subagents: [], tasks: [], startedAt: 1, lastEventAt: Date.now(), source: 'codeworks', ...extra,
}) as SessionView;
const show = (v: SessionView) => render(createElement(FluentProvider, { theme: webLightTheme }, createElement(HandoffBanner, { session: v })));
const banner = () => screen.queryByTestId('handoff-banner');

beforeEach(() => { calls.length = 0; useApp.setState({ sessions: [] }); });
afterEach(cleanup);

describe.skipIf(!reactDevBuild)('Conversation › Handoff written', () => {
  it('shows nothing before Handoff was pressed', () => {
    show(sess('old'));
    expect(banner()).toBeNull();
  });

  it('after Handoff: waiting for Claude to write the file it named', () => {
    show(sess('old', { handoff: { file: FILE, askedAt: Date.now() } }));
    expect(banner()?.dataset.stage).toBe('asked');
    expect(banner()?.textContent).toMatch(/^Handoff asked at .* · waiting for Claude to write handoff-2026-10-13-0912\.md$/);
    expect(screen.queryByRole('button', { name: 'Start the new session' })).toBeNull();
  });

  it('once written: Show reads it, and Start the new session opens New session over Home, filled in from this session', async () => {
    show(sess('old', { handoff: { file: FILE, askedAt: Date.now() - 60_000, writtenAt: Date.now() } }));
    expect(banner()?.dataset.stage).toBe('written');
    expect(banner()?.textContent).toContain('Handoff written');
    fireEvent.click(screen.getByRole('button', { name: 'Show' }));
    expect((await screen.findByTestId('handoff-text')).textContent).toBe('# Handoff: invoice export\n\n- [ ] next step');
    expect(calls).toContain(`/api/handoffs/file?path=${encodeURIComponent(FILE)}`);
    const seen: unknown[] = [];
    const h = (e: Event) => seen.push((e as CustomEvent).detail);
    window.addEventListener('cw-new-session', h);
    fireEvent.click(screen.getByRole('button', { name: 'Start the new session' }));
    window.removeEventListener('cw-new-session', h);
    expect(seen).toEqual([expect.objectContaining({ home: true, folder: '/srv/www/shop', handoff: FILE, from: 'old' })]);
  });

  it('fresh, after Handoff: says the session will clear and continue here', () => {
    show(sess('old', { handoff: { file: FILE, askedAt: Date.now(), mode: 'fresh' } }));
    expect(banner()?.dataset.stage).toBe('asked');
    expect(banner()?.textContent).toMatch(/waiting for Claude to write handoff-2026-10-13-0912\.md, then this session clears and continues here$/);
  });

  it('fresh, once written: "clearing and continuing here…" with no new session offered', () => {
    show(sess('old', { handoff: { file: FILE, askedAt: Date.now() - 60_000, writtenAt: Date.now(), mode: 'fresh' } }));
    expect(banner()?.dataset.stage).toBe('written');
    expect(banner()?.dataset.mode).toBe('fresh');
    expect(banner()?.textContent).toContain('Handoff written — clearing and continuing here…');
    expect(screen.queryByRole('button', { name: 'Start the new session' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Show' })).toBeTruthy();
  });

  it('fresh, waiting for the input line: says why in plain words, and offers no new session yet', () => {
    const base = { file: FILE, askedAt: Date.now() - 60_000, writtenAt: Date.now(), mode: 'fresh' as const };
    show(sess('old', { handoff: { ...base, fresh: { state: 'waiting', at: Date.now(), waiting: 'draft' } } }));
    expect(banner()?.textContent).toContain('Handoff written — waiting to clear');
    expect(screen.getByTestId('handoff-fresh-waiting').textContent).toContain("unsent text in Claude's input line");
    expect(screen.queryByRole('button', { name: 'Start the new session' })).toBeNull();
    cleanup();
    show(sess('old', { handoff: { ...base, fresh: { state: 'waiting', at: Date.now(), waiting: 'dialog' } } }));
    expect(screen.getByTestId('handoff-fresh-waiting').textContent).toContain('Claude is asking you something');
  });

  it('fresh, once it went through: "Continued fresh in this session"', () => {
    show(sess('now', { handoff: { file: FILE, askedAt: 1, writtenAt: 2, mode: 'fresh', fresh: { state: 'done', at: Date.now() } } }));
    expect(banner()?.dataset.stage).toBe('continued');
    expect(banner()?.textContent).toContain('Continued fresh in this session');
    expect(screen.queryByRole('button', { name: 'Open it' })).toBeNull();
  });

  it('fresh, when it failed: the reason, and the new-session way is offered', () => {
    show(sess('old', { handoff: { file: FILE, askedAt: Date.now() - 60_000, writtenAt: Date.now(), mode: 'fresh', fresh: { state: 'failed', at: Date.now(), why: 'The new conversation did not show up.' } } }));
    expect(screen.getByTestId('handoff-fresh-failed').textContent).toContain('The new conversation did not show up.');
    expect(banner()?.textContent).not.toContain('clearing and continuing');
    expect(screen.getByRole('button', { name: 'Start the new session' })).toBeTruthy();
  });

  it('once a session carries on: names it, with Open it', () => {
    useApp.setState({ sessions: [sess('Invoices 2')] });
    show(sess('old', { handoff: { file: FILE, askedAt: 1, writtenAt: 2, next: 'Invoices 2' } }));
    expect(banner()?.dataset.stage).toBe('continued');
    expect(banner()?.textContent).toContain('carried on in Invoices 2');
    fireEvent.click(screen.getByRole('button', { name: 'Open it' }));
    expect(openSheet).toHaveBeenCalledWith({ sessionId: 'Invoices 2', tmux: 'cw-Invoices 2', cwd: '/srv/www/shop' });
  });
});
