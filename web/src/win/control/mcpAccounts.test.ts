import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { createElement } from 'react';
import { render, screen, fireEvent, waitFor, within, cleanup } from '@testing-library/react';
import { FluentProvider, webDarkTheme } from '@fluentui/react-components';
import ConnectorsCard from './Connectors';
import { accountsLine, mcpCopyBody } from './lib';
import type { Res } from './ui';
import type { McpResp } from './types';

/*
 * The two Claude accounts' tool servers on the Control page's Connectors card: the one-line summary, a Copy button per
 * server that is on only one account, and that Copy goes through the same preview → confirm → apply flow. Run with:
 *   cd web && NODE_ENV=test npx vitest run src/win/control/mcpAccounts.test.ts
 */
const reactDevBuild = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env?.NODE_ENV !== 'production';

describe('accountsLine / mcpCopyBody', () => {
  it('says "the same" when both accounts match, otherwise who has what', () => {
    expect(accountsLine({ names: ['a'], onlyMain: [], onlyClaude2: [] })).toBe('Tool servers: the same on both Claude accounts');
    expect(accountsLine({ names: ['x', 'y', 'z'], onlyMain: ['x', 'y'], onlyClaude2: ['z'] })).toBe('Only on Main: x, y · Only on claude2: z');
    expect(accountsLine({ names: ['x'], onlyMain: ['x'], onlyClaude2: [] })).toBe('Only on Main: x');
    expect(accountsLine({ names: ['x', 'z'], onlyMain: ['x'], onlyClaude2: ['z'] }, { main: 'Home', second: 'Work' })).toBe('Only on Home: x · Only on Work: z');
    expect(accountsLine({ names: ['z'], onlyMain: [], onlyClaude2: ['z'] })).toBe('Only on claude2: z');
  });
  it('the copy body names the server and the account it goes to', () => {
    expect(mcpCopyBody('memory', '2')).toEqual({ op: 'copy', name: 'memory', to: '2' });
  });
});

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const res = (data: McpResp & { accounts?: unknown }): Res<McpResp> => ({ data, state: 'ok', error: '', at: Date.now(), busy: false, reload: () => undefined });
const SERVERS = [{ name: 'both', scope: 'user' as const, type: 'stdio' as const, command: 'node', envNames: [], headerNames: [] }];

describe.skipIf(!reactDevBuild)('Connectors card: two accounts (jsdom, fake server)', () => {
  beforeEach(() => {
    const RO = class { observe() { /* none */ } unobserve() { /* none */ } disconnect() { /* none */ } };
    vi.stubGlobal('ResizeObserver', RO);
    if (document.defaultView) (document.defaultView as unknown as { ResizeObserver: unknown }).ResizeObserver = RO;
  });
  afterEach(() => { cleanup(); vi.unstubAllGlobals(); });
  const show = (r: Res<McpResp>, onChanged = () => undefined) => render(createElement(FluentProvider, { theme: webDarkTheme }, createElement(ConnectorsCard, { res: r, onChanged })));

  it('shows nothing about accounts when claude2 is not there', () => {
    show(res({ servers: SERVERS }));
    expect(screen.queryByTestId('mcp-accounts')).toBeNull();
  });

  it('the same on both accounts: one line, no Copy buttons', () => {
    show(res({ servers: SERVERS, accounts: { names: ['both'], onlyMain: [], onlyClaude2: [] } }));
    const box = within(screen.getByTestId('mcp-accounts'));
    box.getByText('Tool servers: the same on both Claude accounts');
    expect(box.queryAllByRole('button')).toHaveLength(0);
  });

  it('a server on only one side gets a Copy button that previews, then applies with the token', async () => {
    const calls: Array<{ path: string; body: unknown }> = [];
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const u = new URL(String(input), 'https://cw.test');
      calls.push({ path: u.pathname, body: init?.body ? JSON.parse(String(init.body)) : undefined });
      if (u.pathname.endsWith('/mcp/preview')) return json(200, { command: "claude mcp add-json memory '{\"env\":{\"K\":\"••••\"}}' --scope user", effect: 'Copies tool server "memory" from Main to claude2.', token: 'tok-copy' });
      if (u.pathname.endsWith('/mcp/apply')) return json(200, { ok: true, output: 'claude2: Added stdio MCP server memory to user config', command: 'x' });
      return json(404, { error: 'Not found' });
    }));
    const changed = vi.fn();
    show(res({ servers: SERVERS, accounts: { names: ['both', 'memory', 'notes'], onlyMain: ['memory'], onlyClaude2: ['notes'] } }), changed);
    within(screen.getByTestId('mcp-accounts')).getByText('Only on Main: memory · Only on claude2: notes');
    expect(screen.getByTestId('copy-to-main-notes')).toBeTruthy();
    fireEvent.click(screen.getByTestId('copy-to-claude2-memory'));
    const dlg = within(await screen.findByTestId('apply-dialog'));
    await dlg.findByText(/claude mcp add-json memory/);
    expect(calls.map((c) => [c.path, c.body])).toEqual([['/api/control/claude/mcp/preview', { op: 'copy', name: 'memory', to: '2' }]]); // a preview changes nothing
    fireEvent.click(dlg.getByTestId('apply-button'));
    await waitFor(() => expect(calls).toHaveLength(2));
    expect(calls[1]).toEqual({ path: '/api/control/claude/mcp/apply', body: { token: 'tok-copy' } });
  });
});
