import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import { createElement } from 'react';
import { render, screen, fireEvent, cleanup, waitFor, within } from '@testing-library/react';
import { FluentProvider, webLightTheme } from '@fluentui/react-components';
import type { DiagramSummary } from './api';

// The Flowchart window's list of diagrams: rows, the empty state, open, rename, and delete with its confirm.
// Needs React's dev build:  cd web && NODE_ENV=test npx vitest run src/win/parts/flowchart/DiagramList
const reactDevBuild = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env?.NODE_ENV !== 'production';

const { default: DiagramList } = await import('./DiagramList');

const NOW = Date.now();
const rows: DiagramSummary[] = [
  { name: 'sign in', path: 'docs/diagrams/sign in.mmd', kind: 'flowchart', mtime: NOW - 5 * 60_000, size: 100 },
  { name: 'shop tables', path: 'docs/diagrams/shop tables.mmd', kind: 'er', mtime: NOW - 3 * 3600_000, size: 200 },
  { name: 'pages', path: 'docs/diagrams/pages.mmd', kind: 'screenflow', mtime: NOW - 10_000, size: 50 },
];

type Props = Parameters<typeof DiagramList>[0];
const mount = (over: Partial<Props> = {}) => {
  const p: Props = {
    project: '/srv/www/shop', diagrams: rows, onOpen: vi.fn(), onNew: vi.fn(), onRename: vi.fn(async () => undefined), onDelete: vi.fn(async () => undefined), ...over,
  };
  render(createElement(FluentProvider, { theme: webLightTheme }, createElement(DiagramList, p)));
  return p;
};

beforeEach(() => { vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} }); });
afterEach(() => { vi.unstubAllGlobals(); cleanup(); });

describe.skipIf(!reactDevBuild)('Diagram list', () => {
  it('shows each diagram with its kind in words and when it changed', () => {
    mount();
    expect(screen.getByText('Diagrams in this project')).toBeTruthy();
    const list = screen.getAllByTestId('diagram-row');
    expect(list).toHaveLength(3);
    expect(list[0].textContent).toContain('sign in');
    expect(list[0].textContent).toContain('Flowchart · changed 5 min ago');
    expect(list[1].textContent).toContain('Database layout · changed 3 hr ago');
    expect(list[2].textContent).toContain('Screen flow · changed just now');
    expect(screen.queryByTestId('diagram-empty')).toBeNull();
  });

  it('explains the window when there are no diagrams, with the five kinds and the two ways to start', () => {
    mount({ diagrams: [], drawButton: createElement('button', null, 'Draw this from the code') });
    const empty = screen.getByTestId('diagram-empty');
    expect(empty.textContent).toContain('A diagram is a picture of how something works');
    expect(empty.textContent).toContain('text file');
    for (const k of ['Flowchart', 'Screen flow', 'Database layout', 'Sequence diagram', 'State diagram']) expect(within(empty).getByText(k)).toBeTruthy();
    expect(empty.textContent).toContain('New diagram');
    expect(empty.textContent).toContain('Draw this from the code');
    expect(screen.getByRole('button', { name: 'Draw this from the code' })).toBeTruthy();
  });

  it('shows a spinner while loading and an error when the list failed', () => {
    mount({ diagrams: null });
    expect(screen.queryByTestId('diagram-empty')).toBeNull();
    cleanup();
    mount({ diagrams: null, error: 'Could not list' });
    expect(screen.getByText('Could not list')).toBeTruthy();
  });

  it('New diagram and a row open what they say', () => {
    const p = mount();
    fireEvent.click(screen.getByRole('button', { name: 'New diagram' }));
    expect(p.onNew).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole('button', { name: 'Open shop tables' }));
    expect(p.onOpen).toHaveBeenCalledWith('shop tables');
  });

  it('renames through the row menu, refusing a taken or bad name', async () => {
    const p = mount();
    fireEvent.click(screen.getByRole('button', { name: 'More for sign in' }));
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Rename' }));
    const input = (await screen.findByLabelText('New name')) as HTMLInputElement;
    expect(input.value).toBe('sign in');
    const rename = screen.getByRole('button', { name: 'Rename', hidden: true }) as HTMLButtonElement; // hidden: true, the dialog's opening animation can keep it from the accessible tree for a moment
    expect(rename.disabled).toBe(true); // unchanged
    fireEvent.change(input, { target: { value: 'pages' } });
    expect(screen.getByText('There is already a diagram called pages.')).toBeTruthy();
    expect(rename.disabled).toBe(true);
    fireEvent.change(input, { target: { value: '../x' } });
    expect(screen.getByText(/Use letters, numbers/)).toBeTruthy();
    fireEvent.change(input, { target: { value: 'log in' } });
    expect(screen.getByText('Saved as docs/diagrams/log in.mmd')).toBeTruthy();
    fireEvent.click(rename);
    await waitFor(() => expect(p.onRename).toHaveBeenCalledWith('sign in', 'log in'));
    await waitFor(() => expect(screen.queryByLabelText('New name')).toBeNull());
  });

  it('shows why a rename failed and keeps the dialog open', async () => {
    mount({ onRename: vi.fn(async () => { throw new Error('Rename failed: disk'); }) });
    fireEvent.click(screen.getByRole('button', { name: 'More for pages' }));
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Rename' }));
    fireEvent.change(await screen.findByLabelText('New name'), { target: { value: 'screens' } });
    fireEvent.click(screen.getByRole('button', { name: 'Rename', hidden: true }));
    expect(await screen.findByText('Rename failed: disk')).toBeTruthy();
    expect(screen.getByLabelText('New name')).toBeTruthy();
  });

  it('asks before deleting, says the file is kept, and Cancel deletes nothing', async () => {
    const p = mount();
    fireEvent.click(screen.getByRole('button', { name: 'More for shop tables' }));
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Delete' }));
    expect(await screen.findByText('Delete “shop tables”?')).toBeTruthy();
    expect(screen.getByText(/kept in \.codeworks\/diagram-trash/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Cancel', hidden: true }));
    await waitFor(() => expect(screen.queryByText('Delete “shop tables”?')).toBeNull());
    expect(p.onDelete).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: 'More for shop tables' }));
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Delete' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Delete diagram' }));
    await waitFor(() => expect(p.onDelete).toHaveBeenCalledWith('shop tables'));
    await waitFor(() => expect(screen.queryByText('Delete “shop tables”?')).toBeNull());
  });
});
