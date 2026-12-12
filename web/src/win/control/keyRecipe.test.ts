import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { createElement } from 'react';
import { render, screen, fireEvent, waitFor, cleanup } from '@testing-library/react';
import { FluentProvider, webDarkTheme } from '@fluentui/react-components';
import ConnectorsCard from './Connectors';
import type { Res } from './ui';
import type { McpResp } from './types';

/*
 * Connector recipes and the Add connector dialog: a fill that came from a recipe with a key blocks Preview while
 * project scope (the shared .mcp.json) is picked, says why, and keeps the scope the person had picked. The slot is replaced
 * by a button that calls fill the way the recipe picker does.
 *   cd web && NODE_ENV=test npx vitest run src/win/control/keyRecipe.test.ts
 */
vi.mock('../../features/Slot', () => ({
  Slot: ({ props }: { props: { fill: (f: unknown) => void } }) => createElement('button', {
    'data-testid': 'fake-fill-key',
    onClick: () => props.fill({ name: 'github', scope: 'user', type: 'stdio', commandLine: 'docker run x', url: '', project: '', secretRows: [{ kind: 'env', name: 'TOKEN_X' }], fromKeyRecipe: true }),
  }, 'fill'),
}));

const reactDevBuild = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env?.NODE_ENV !== 'production';
const res: Res<McpResp> = { data: { servers: [] }, state: 'ok', error: '', at: Date.now(), busy: false, reload: () => undefined };

describe.skipIf(!reactDevBuild)('Add connector: a recipe key and project scope', () => {
  beforeEach(() => {
    const RO = class { observe() { /* none */ } unobserve() { /* none */ } disconnect() { /* none */ } };
    vi.stubGlobal('ResizeObserver', RO);
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ projects: [] }), { status: 200, headers: { 'content-type': 'application/json' } })));
  });
  afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

  it('blocks Preview in project scope while the key row is there, and lets user scope through', async () => {
    render(createElement(FluentProvider, { theme: webDarkTheme }, createElement(ConnectorsCard, { res, onChanged: () => undefined })));
    fireEvent.click(screen.getByText('Add connector'));
    const projectRadio = await screen.findByRole('radio', { name: /project: one project, shared/ });
    fireEvent.click(projectRadio);
    fireEvent.click(screen.getByTestId('fake-fill-key'));
    // the scope the person picked is kept, not reset to the recipe's
    await waitFor(() => expect((screen.getByRole('radio', { name: /project: one project, shared/ }) as HTMLInputElement).checked).toBe(true));
    await waitFor(() => screen.getByTestId('key-in-project'));
    expect(screen.getByTestId('key-in-project').textContent).toMatch(/never written into a project's shared file/);
    expect((screen.getByTestId('connector-preview') as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(screen.getByRole('radio', { name: /user: every project/ }));
    await waitFor(() => expect(screen.queryByTestId('key-in-project')).toBeNull());
    expect((screen.getByTestId('connector-preview') as HTMLButtonElement).disabled).toBe(false);
  });
});
