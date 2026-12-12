import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import { createElement } from 'react';
import { render, screen, cleanup, fireEvent, waitFor } from '@testing-library/react';
import RecipePicker from './RecipePicker';
import { cleanFill, cleanRecipes, costLine } from './recipes';
import { feature } from './index';
import { pickEntries } from '../Slot';
import type { FeatureInfo } from '../types';
import { scan } from '../../test/a11y/scan';

// The recipe row of the Add connector dialog. Needs React's dev build:
//   cd web && NODE_ENV=test npx vitest run src/features/connector-recipes/recipes.render.test.ts
const reactDevBuild = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env?.NODE_ENV !== 'production';

const recipe = (x: Record<string, unknown> = {}) => ({
  id: 'sentry', title: 'Sentry, scoped', summary: 'Reads one project.', name: 'sentry', type: 'http',
  blanks: [{ id: 'org', label: 'Organization slug', example: 'my-team' }], secrets: [{ kind: 'env', name: 'TOKEN_X', why: 'Your token.' }],
  pin: { kind: 'remote', what: 'Not pinned.' }, safeSettings: ['One project'], stillCan: ['Read errors'], doesNotStop: ['Sentry decides'],
  sendsOff: 'Questions go to Sentry.', needs: null, signIn: 'Sign in from a session.',
  cost: { tokens: null, measuredOn: null, claudeCode: null, note: 'Not measured yet.' }, checked: { on: '2026-11-09', by: 'a test', against: [] }, docs: 'https://example.invalid/', ...x,
});

describe('reading the answers', () => {
  it('reads field by field and drops what is broken', () => {
    expect(cleanRecipes({ recipes: [recipe(), { id: 3 }, null, recipe({ type: 'ftp' })] }).map((r) => r.id)).toEqual(['sentry']);
    expect(cleanRecipes(null)).toEqual([]);
    expect(cleanRecipes({ recipes: [{ id: 'x', title: 'X', type: 'stdio' }] })[0]).toMatchObject({ blanks: [], secrets: [], safeSettings: [], needs: null, cost: { tokens: null } });
    expect(cleanFill({ form: { name: 'a', scope: 'galaxy', type: 'stdio' } })).toBeNull();
    expect(cleanFill({ form: { name: 'a', scope: 'user', type: 'http', url: 'https://x.invalid/', secretRows: [{ kind: 'header', name: 'X-Key' }, { kind: 'env' }] } }))
      .toMatchObject({ secretRows: [{ kind: 'header', name: 'X-Key' }] });
  });
  it('says the cost only with its date and version, otherwise that it is not measured', () => {
    expect(costLine({ tokens: null, measuredOn: null, claudeCode: null, note: '' })).toBe('Cost per turn: not measured yet.');
    expect(costLine({ tokens: 900, measuredOn: '2026-11-09', claudeCode: '2.1.321', note: '' })).toBe('Cost per turn: about 900 tokens, measured 2026-11-09 with Claude Code 2.1.321.');
  });
  it('is drawn only while the feature is on', () => {
    const info = (on: boolean): FeatureInfo => ({ id: 'connector-recipes', title: 'Connector recipes', description: '', group: 'add', edition: 'both', on, switchable: true });
    expect(pickEntries([feature], [info(true)], 'connectors.start')).toHaveLength(1);
    expect(pickEntries([feature], [info(false)], 'connectors.start')).toHaveLength(0);
  });
});

describe.skipIf(!reactDevBuild)('RecipePicker', () => {
  let calls: Array<{ url: string; body?: string }> = [];
  const json = (v: unknown, status = 200) => new Response(JSON.stringify(v), { status, headers: { 'content-type': 'application/json' } });
  beforeEach(() => {
    calls = [];
    vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
      calls.push({ url, body: typeof init?.body === 'string' ? init.body : undefined });
      if (url === '/api/connector-recipes') return json({ recipes: [recipe()] });
      if (url === '/api/connector-recipes/build') {
        const b = JSON.parse(String(init?.body));
        if (b.blanks?.org === 'bad') return json({ error: 'Organization slug: letters and digits' }, 400);
        return json({ form: { name: 'sentry', scope: 'user', type: 'http', commandLine: '', url: 'https://mcp.sentry.dev/mcp/my-team/p', project: '', secretRows: [{ kind: 'env', name: 'TOKEN_X' }] } });
      }
      return json({});
    }));
  });
  afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

  it('shows the details of a pick, fills the form from the server\'s answer, and shows a refusal', async () => {
    const fill = vi.fn();
    render(createElement(RecipePicker, { fill }));
    await waitFor(() => screen.getByTestId('recipe-picker'));
    fireEvent.click(screen.getByRole('combobox', { name: 'Recipe' }));
    fireEvent.click(await screen.findByRole('option', { name: 'Sentry, scoped' }));
    const d = screen.getByTestId('recipe-details').textContent ?? '';
    expect(d).toMatch(/One project/); expect(d).toMatch(/Read errors/); expect(d).toMatch(/Sentry decides/); expect(d).toMatch(/Questions go to Sentry/);
    expect(d).toMatch(/Pinned: Not pinned/); expect(d).toMatch(/Cost per turn: not measured yet/); expect(d).toMatch(/Last checked 2026-11-09/);
    expect(d).toMatch(/blocks Preview while/);
    fireEvent.change(screen.getByLabelText('Organization slug'), { target: { value: 'bad' } });
    fireEvent.click(screen.getByTestId('recipe-use'));
    await waitFor(() => screen.getByText('Organization slug: letters and digits'));
    expect(fill).not.toHaveBeenCalled();
    fireEvent.change(screen.getByLabelText('Organization slug'), { target: { value: 'my-team' } });
    fireEvent.click(screen.getByTestId('recipe-use'));
    await waitFor(() => expect(fill).toHaveBeenCalledTimes(1));
    expect(fill.mock.calls[0][0]).toMatchObject({ name: 'sentry', url: 'https://mcp.sentry.dev/mcp/my-team/p', secretRows: [{ kind: 'env', name: 'TOKEN_X' }], fromKeyRecipe: true });
    expect(screen.getByRole('status').textContent).toMatch(/scope and project were kept/);
    expect(JSON.parse(calls.filter((c) => c.url.endsWith('/build')).pop()!.body!)).toEqual({ id: 'sentry', blanks: { org: 'my-team' } });
    expect(await scan(document.body)).toEqual([]);
  });

  it('draws nothing while there is no list and no error', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => json({ recipes: [] })));
    const { container } = render(createElement(RecipePicker, { fill: vi.fn() }));
    await new Promise((r) => setTimeout(r, 20));
    expect(container.textContent).toBe('');
  });
});
