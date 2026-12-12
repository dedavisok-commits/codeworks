import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { createElement } from 'react';
import { render, screen, fireEvent, waitFor, cleanup } from '@testing-library/react';
import { FluentProvider, webDarkTheme } from '@fluentui/react-components';
import ApplyDialog from './ApplyDialog';

// React's production build (NODE_ENV=production, as in this server's shell) cannot run act(), so these need
// NODE_ENV=test:  cd web && NODE_ENV=test npx vitest run src/win/control/applyDialog.test.ts
const reactDevBuild = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env?.NODE_ENV !== 'production';
const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

describe.skipIf(!reactDevBuild)('ApplyDialog: option checkbox and a command to accept', () => {
  beforeEach(() => {
    const RO = class { observe() { /* none */ } unobserve() { /* none */ } disconnect() { /* none */ } };
    vi.stubGlobal('ResizeObserver', RO);
  });
  afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

  it('ticking the option previews again; when Claude Code asks for a command, it is shown and "Run it" runs exactly that', async () => {
    const calls: Array<{ url: string; body: Record<string, unknown> }> = [];
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const body = (init?.body ? JSON.parse(String(init.body)) : {}) as Record<string, unknown>;
      calls.push({ url, body });
      if (url.endsWith('/preview')) return json(200, { token: body.flag ? 'T2' : 'T1', command: body.flag ? 'claude plugin install x@m --json' : 'claude plugin install x@m --json --other', effect: 'Installs x.' });
      if (url.endsWith('/apply') && body.token === 'T2') return json(200, { ok: false, output: 'x installs by running a command; nothing was run.', confirm: { token: 'C1', command: 'npx -y x-setup@1.0.0', effect: 'x installs by running this command on this server.' } });
      if (url.endsWith('/apply') && body.token === 'C1') return json(200, { ok: true, output: 'Installed x.' });
      return json(404, { error: 'Not found' });
    }));
    const onClose = vi.fn();
    render(createElement(FluentProvider, { theme: webDarkTheme }, createElement(ApplyDialog, {
      title: 'Install plugin: x', preview: { url: '/api/x/preview', body: { action: 'install', id: 'x@m' } }, applyUrl: '/api/x/apply',
      option: { key: 'flag', label: 'An option' }, onClose,
    })));
    await waitFor(() => expect(screen.getByTestId('apply-command').textContent).toContain('--other'));
    fireEvent.click(screen.getByRole('checkbox', { name: 'An option' }));
    await waitFor(() => expect(screen.getByTestId('apply-command').textContent).toBe('claude plugin install x@m --json'));
    fireEvent.click(screen.getByTestId('apply-button'));
    await waitFor(() => expect(screen.getByTestId('apply-confirm-command').textContent).toBe('npx -y x-setup@1.0.0'));
    expect(screen.getByText('This needs your OK first')).toBeTruthy();
    expect(screen.getByTestId('apply-button').textContent).toBe('Run it');
    fireEvent.click(screen.getByTestId('apply-button'));
    await waitFor(() => expect(screen.getByText('The change was applied.')).toBeTruthy());
    expect(calls.filter((c) => c.url.endsWith('/apply')).map((c) => c.body.token)).toEqual(['T2', 'C1']);
    expect(calls.filter((c) => c.url.endsWith('/preview')).map((c) => c.body.flag)).toEqual([false, true]);
  });
});
