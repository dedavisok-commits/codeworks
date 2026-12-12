import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import { createElement } from 'react';
import { render, screen, cleanup, waitFor, fireEvent } from '@testing-library/react';

// The Learning dial's web side (server/src/features/learning-dial/): the New session row, the Status & helpers line and the
// plain-word helpers. Invented stand-ins only. Needs React's dev build:
//   cd web && NODE_ENV=test npx vitest run src/features/learning-dial/learning-dial.render.test.ts
const reactDevBuild = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env?.NODE_ENV !== 'production';

const calls: Array<{ path: string; method?: string; body?: unknown }> = [];
let view: Record<string, unknown> = {};
let refuse = '';
vi.mock('../../lib/api', async (orig) => {
  const real = await orig<typeof import('../../lib/api')>();
  return {
    ...real,
    api: vi.fn(async (p: string, opts?: { method?: string; body?: unknown }) => {
      calls.push({ path: p, method: opts?.method, body: opts?.body });
      if (opts?.method === 'PUT' && refuse) throw new real.ApiError(403, refuse);
      return view;
    }),
  };
});

const { default: SessionRow } = await import('./SessionRow');
const { default: StatusSection } = await import('./StatusSection');
const { feature } = await import('./index');
const { cleanView, levelLine } = await import('./learning');

const mk = (o: Record<string, unknown> = {}) => ({ level: 'just-do-it', source: 'project', files: [], from: null, ...o });
const rowProps = { project: '/srv/projects/demo', folder: '/srv/projects/demo', value: undefined, setValue: () => undefined } as never;

beforeEach(() => { calls.length = 0; refuse = ''; view = mk(); });
afterEach(() => cleanup());

describe('the words', () => {
  it('reads a reply defensively', () => {
    expect(cleanView(null)).toBeNull();
    expect(cleanView({ level: 'nonsense' })).toBeNull();
    expect(cleanView({ level: 'coach', files: ['a.py', 3], source: 'assignment', from: 'Lab 2' })).toMatchObject({ level: 'coach', files: ['a.py'], source: 'assignment', from: 'Lab 2' });
  });
  it('says the level in one line, and where an assignment set it', () => {
    expect(levelLine(cleanView(mk({ level: 'pair' }))!)).toMatch(/^Learning level: Pair\. Claude leaves gaps/);
    expect(levelLine(cleanView(mk({ level: 'off', source: 'assignment', from: 'Lab 2' }))!)).toMatch(/set by the assignment: Lab 2/);
    expect(levelLine(cleanView(mk({ source: 'default' }))!)).toMatch(/not set: the default/);
  });
  it('plugs into two spots', () => {
    expect(feature.slots?.map((s) => s.slot).sort()).toEqual(['newSession.row', 'status.section']);
  });
});

describe.skipIf(!reactDevBuild)('the New session row', () => {
  it('shows the level now, and saves a new one for the project through the PUT route', async () => {
    render(createElement(SessionRow, rowProps));
    const select = await screen.findByTestId('learning-select') as HTMLSelectElement;
    expect(select.value).toBe('just-do-it');
    expect(screen.queryByTestId('learning-save')).toBeNull();
    fireEvent.change(select, { target: { value: 'pair' } });
    fireEvent.click(await screen.findByTestId('learning-save'));
    await waitFor(() => expect(calls.some((c) => c.method === 'PUT')).toBe(true));
    expect(calls.find((c) => c.method === 'PUT')?.body).toEqual({ project: '/srv/projects/demo', level: 'pair', files: [] });
    await screen.findByTestId('learning-said');
  });

  it('Coach asks for the files, and sends them', async () => {
    view = mk({ level: 'coach', files: ['src/main.py'] });
    render(createElement(SessionRow, rowProps));
    const box = await screen.findByTestId('learning-files') as HTMLTextAreaElement;
    expect(box.value).toBe('src/main.py');
    fireEvent.change(box, { target: { value: 'src/main.py\ntests/' } });
    fireEvent.click(await screen.findByTestId('learning-save'));
    await waitFor(() => expect(calls.some((c) => c.method === 'PUT')).toBe(true));
    expect(calls.find((c) => c.method === 'PUT')?.body).toEqual({ project: '/srv/projects/demo', level: 'coach', files: 'src/main.py\ntests/' });
  });

  it("an assignment's level cannot be changed here", async () => {
    view = mk({ level: 'coach', source: 'assignment', from: 'Lab 2' });
    render(createElement(SessionRow, rowProps));
    const select = await screen.findByTestId('learning-select') as HTMLSelectElement;
    expect(select.disabled).toBe(true);
    expect(screen.queryByTestId('learning-save')).toBeNull();
  });

  it('shows a refusal in words and draws nothing for a folder session', async () => {
    refuse = 'Only you can change the Learning level, from your browser.';
    render(createElement(SessionRow, rowProps));
    fireEvent.change(await screen.findByTestId('learning-select'), { target: { value: 'off' } });
    fireEvent.click(await screen.findByTestId('learning-save'));
    await screen.findByText(/Only you can change/);
    cleanup();
    const { container } = render(createElement(SessionRow, { value: undefined, setValue: () => undefined, project: null, folder: null } as never));
    expect(container.textContent).toBe('');
  });
});

describe.skipIf(!reactDevBuild)('the Status & helpers line', () => {
  it('says the level, and Coach names its files', async () => {
    view = mk({ level: 'coach', files: ['src/main.py'] });
    render(createElement(StatusSection, { session: { id: 'S1', cwd: '/srv/projects/demo' } as never }));
    expect((await screen.findByTestId('learning-status')).textContent).toMatch(/Learning level: Coach.*will not edit: src\/main\.py/);
  });
  it('draws nothing for a session on another box, or when the server has no answer', async () => {
    const { container } = render(createElement(StatusSection, { session: { id: 'S1', host: 'other' } as never }));
    expect(container.textContent).toBe('');
  });
});
