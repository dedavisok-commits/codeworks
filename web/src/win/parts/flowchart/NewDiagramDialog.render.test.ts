import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import { createElement } from 'react';
import { render, screen, fireEvent, cleanup, waitFor } from '@testing-library/react';
import { FluentProvider, webLightTheme } from '@fluentui/react-components';

// New diagram dialog: starters as cards, the name that follows the starter, its validation, Create, and a taken name (409).
// Against a stubbed fetch (the real api() on top).
// Needs React's dev build:  cd web && NODE_ENV=test npx vitest run src/win/parts/flowchart/NewDiagramDialog
const reactDevBuild = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env?.NODE_ENV !== 'production';

const { default: NewDiagramDialog } = await import('./NewDiagramDialog');
const { resetTemplateCache } = await import('./api');

const TEMPLATES = [
  { id: 'flowchart', kind: 'flowchart', name: 'Flowchart', description: 'Steps of a job.', text: 'flowchart TD' },
  { id: 'screenflow', kind: 'screenflow', name: 'Screen flow', description: 'Screens of an app.', text: 'flowchart TD' },
  { id: 'er', kind: 'er', name: 'Database layout', description: 'Tables and links.', text: 'erDiagram' },
];

const calls: Array<{ url: string; method: string; body: unknown }> = [];
let createStatus = 200;
beforeEach(() => {
  calls.length = 0; createStatus = 200; resetTemplateCache();
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  vi.stubGlobal('fetch', vi.fn(async (url: string, init: RequestInit = {}) => {
    const body = typeof init.body === 'string' ? JSON.parse(init.body) : undefined;
    calls.push({ url, method: init.method ?? 'GET', body });
    const h = { 'content-type': 'application/json' };
    if (url === '/api/diagrams/templates') return new Response(JSON.stringify({ templates: TEMPLATES }), { headers: h });
    if (url === '/api/diagrams/create') {
      return createStatus === 409
        ? new Response(JSON.stringify({ error: 'exists' }), { status: 409, headers: h })
        : new Response(JSON.stringify({ ok: true, name: body.name, path: `docs/diagrams/${body.name}.mmd`, text: '', hash: 'h' }), { headers: h });
    }
    return new Response('{}', { headers: h });
  }));
});
afterEach(() => { vi.unstubAllGlobals(); cleanup(); });

const mount = (existing: string[] = []) => {
  const onClose = vi.fn(), onCreated = vi.fn();
  render(createElement(FluentProvider, { theme: webLightTheme }, createElement(NewDiagramDialog, { open: true, project: '/srv/www/shop', existing, onClose, onCreated })));
  return { onClose, onCreated };
};
const nameInput = () => screen.getByLabelText('Name') as HTMLInputElement;
const create = () => screen.getByRole('button', { name: 'Create' }) as HTMLButtonElement;

describe.skipIf(!reactDevBuild)('New diagram dialog', () => {
  it('lists the starters as cards with kind, description, and picks the first', async () => {
    mount();
    const cards = await screen.findAllByTestId('template-card');
    expect(cards).toHaveLength(3);
    expect(cards[0].textContent).toContain('Flowchart');
    expect(cards[0].textContent).toContain('Steps of a job.');
    expect(cards[2].textContent).toContain('Database layout');
    expect(cards[0].getAttribute('aria-checked')).toBe('true');
    expect(cards[1].getAttribute('aria-checked')).toBe('false');
    await waitFor(() => expect(nameInput().value).toBe('my flowchart'));
    expect(screen.getByText('Saved as docs/diagrams/my flowchart.mmd')).toBeTruthy();
  });

  it('the name follows the starter until it is typed over, and avoids names already taken', async () => {
    mount(['my screen flow']);
    const cards = await screen.findAllByTestId('template-card');
    fireEvent.click(cards[1]);
    expect(cards[1].getAttribute('aria-checked')).toBe('true');
    await waitFor(() => expect(nameInput().value).toBe('my screen flow 2'));
    fireEvent.click(cards[2]);
    await waitFor(() => expect(nameInput().value).toBe('my database layout'));
    fireEvent.change(nameInput(), { target: { value: 'tables' } });
    fireEvent.click(cards[0]);
    expect(nameInput().value).toBe('tables');
  });

  it('says in plain words what is wrong with a name and disables Create', async () => {
    mount(['sign in']);
    await screen.findAllByTestId('template-card');
    await waitFor(() => expect(create().disabled).toBe(false));
    fireEvent.change(nameInput(), { target: { value: '' } });
    expect(screen.getByText('Type a name.')).toBeTruthy();
    expect(create().disabled).toBe(true);
    fireEvent.change(nameInput(), { target: { value: 'a/b' } });
    expect(screen.getByText(/Use letters, numbers, spaces/)).toBeTruthy();
    expect(create().disabled).toBe(true);
    fireEvent.change(nameInput(), { target: { value: 'Sign In' } });
    expect(screen.getByText('There is already a diagram called Sign In.')).toBeTruthy();
    expect(create().disabled).toBe(true);
    fireEvent.change(nameInput(), { target: { value: 'checkout' } });
    expect(create().disabled).toBe(false);
  });

  it('creates from the chosen starter and tells the parent the name', async () => {
    const { onCreated } = mount();
    const cards = await screen.findAllByTestId('template-card');
    fireEvent.click(cards[2]);
    fireEvent.change(nameInput(), { target: { value: 'shop tables' } });
    fireEvent.click(create());
    await waitFor(() => expect(onCreated).toHaveBeenCalledWith('shop tables'));
    const c = calls.find((x) => x.url === '/api/diagrams/create')!;
    expect(c.method).toBe('POST');
    expect(c.body).toEqual({ project: '/srv/www/shop', name: 'shop tables', template: 'er' });
    expect(calls.filter((x) => x.url === '/api/diagrams/templates')).toHaveLength(1);
  });

  it('a 409 says the name is taken and keeps the dialog open', async () => {
    const { onCreated } = mount();
    await screen.findAllByTestId('template-card');
    await waitFor(() => expect(nameInput().value).toBe('my flowchart'));
    createStatus = 409;
    fireEvent.click(create());
    expect(await screen.findByText('There is already a diagram called my flowchart')).toBeTruthy();
    expect(onCreated).not.toHaveBeenCalled();
    expect(create().disabled).toBe(false);
  });

  it('Cancel closes without creating', async () => {
    const { onClose } = mount();
    await screen.findAllByTestId('template-card');
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(onClose).toHaveBeenCalled();
    expect(calls.some((x) => x.url === '/api/diagrams/create')).toBe(false);
  });
});
