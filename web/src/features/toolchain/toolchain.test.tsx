import { describe, it, expect, afterEach, vi } from 'vitest';
import { render, screen, cleanup, fireEvent, waitFor } from '@testing-library/react';
import { PRESET_CHOICES, summaryLine, type ToolchainCheck } from './toolchain';

// Toolchain file: the New project row and the Settings check card.
// cd web && NODE_ENV=test npx vitest run src/features/toolchain
const check = (over: Partial<ToolchainCheck> = {}): ToolchainCheck => ({
  project: '/p/demo', file: { name: 'mise.toml', state: 'ok' }, mise: { state: 'ok', path: '/usr/local/bin/mise', version: '2026.10.19', dataDir: '/d' },
  tools: [{ name: 'node', label: 'Node', wanted: ['24'], installed: ['22.11.0'], state: 'missing', plain: 'Wants Node 24; mise has installed 22.11.0 but not that. Run mise install in the project.' }],
  lockfile: { wanted: true, present: false }, unreadable: [], problems: ['Wants Node 24; mise has installed 22.11.0 but not that. Run mise install in the project.', 'The file asks for a lock file but there is no mise.lock yet.'], ok: false, fix: 'Please fix: Wants Node 24', ...over,
});
const hoisted = vi.hoisted(() => ({ calls: [] as string[], answer: null as unknown, fail: '', gate: null as Promise<void> | null }));
vi.mock('../../lib/api', () => ({
  api: async (p: string) => { hoisted.calls.push(p); if (hoisted.gate) await hoisted.gate; if (hoisted.fail) throw new Error(hoisted.fail); return hoisted.answer; },
}));
vi.mock('../../store/app', () => ({ useApp: (sel: (s: { projects: Array<{ name: string; path: string }> }) => unknown) => sel({ projects: [{ name: 'demo', path: '/p/demo' }, { name: 'other', path: '/p/other' }] }) }));
const { ToolchainRow } = await import('./ToolchainRow');
const { ToolchainCard } = await import('./ToolchainCard');
afterEach(() => { cleanup(); hoisted.calls = []; hoisted.fail = ''; hoisted.gate = null; });

describe('the choices', () => {
  it('are the three ready-made files the server holds, and a summary says what was found', () => {
    expect(PRESET_CHOICES.map((p) => p.id)).toEqual(['node', 'python', 'node-python']);
    expect(summaryLine(check())).toBe('2 differences found.');
    expect(summaryLine(check({ ok: true, problems: [] }))).toMatch(/All as mise\.toml says \(mise 2026\.10\.19\)\. A green check means the versions are there, not that the project works\./);
  });
});

describe('ToolchainRow', () => {
  it('starts as None, says what a choice writes, and sends only the preset id', () => {
    const set = vi.fn();
    const { rerender } = render(<ToolchainRow root="/r" name="x" value={undefined} setValue={set} />);
    expect((screen.getByRole('combobox', { name: 'Toolchain' }) as HTMLInputElement).value).toBe('None');
    expect(screen.queryByTestId('toolchain-note')).toBeNull();
    rerender(<ToolchainRow root="/r" name="x" value={{ preset: 'node-python' }} setValue={set} />);
    expect((screen.getByRole('combobox', { name: 'Toolchain' }) as HTMLInputElement).value).toBe('Node 24 and Python 3.13');
    expect(screen.getByTestId('toolchain-note').textContent).toMatch(/Writes mise\.toml.*CLAUDE\.md/);
  });
});

describe('ToolchainCard', () => {
  it('keeps Check off until a project is picked, then shows the differences in words and offers a fix request', async () => {
    hoisted.answer = check();
    render(<ToolchainCard />);
    const btn = screen.getByLabelText('Check the toolchain') as HTMLButtonElement;
    expect(btn.disabled).toBe(true);
    fireEvent.click(screen.getByRole('combobox', { name: 'Project to check' }));
    fireEvent.click(await screen.findByText('demo'));
    expect((screen.getByLabelText('Check the toolchain') as HTMLButtonElement).disabled).toBe(false);
    fireEvent.click(screen.getByLabelText('Check the toolchain'));
    await waitFor(() => expect(screen.getByTestId('toolchain-result')).toBeTruthy());
    expect(hoisted.calls).toEqual(['/api/toolchain/check?project=%2Fp%2Fdemo']);
    expect(screen.getByTestId('toolchain-result').textContent).toContain('2 differences found.');
    expect(screen.getByTestId('toolchain-tool').textContent).toMatch(/Wants Node 24/);
    expect(screen.getByTestId('toolchain-problem').textContent).toMatch(/no mise\.lock yet/);
    expect(screen.getByLabelText('Copy a request for Claude to fix these')).toBeTruthy();
  });
  it('says what went wrong in the server\'s words when the check is refused', async () => {
    hoisted.fail = 'This folder is locked: it holds keys.';
    render(<ToolchainCard />);
    fireEvent.click(screen.getByRole('combobox', { name: 'Project to check' }));
    fireEvent.click(await screen.findByText('other'));
    fireEvent.click(screen.getByLabelText('Check the toolchain'));
    expect((await screen.findByTestId('toolchain-error')).textContent).toBe('This folder is locked: it holds keys.');
  });
  it('an answer for a project that is no longer picked is dropped, and the new one can be checked at once', async () => {
    let release = () => {};
    hoisted.gate = new Promise<void>((r) => { release = r; });
    hoisted.answer = check();
    render(<ToolchainCard />);
    fireEvent.click(screen.getByRole('combobox', { name: 'Project to check' }));
    fireEvent.click(await screen.findByText('demo'));
    fireEvent.click(screen.getByLabelText('Check the toolchain'));
    fireEvent.click(screen.getByRole('combobox', { name: 'Project to check' }));
    fireEvent.click(await screen.findByText('other'));
    release();
    await new Promise((r) => setTimeout(r, 20));
    expect(screen.queryByTestId('toolchain-result')).toBeNull();
    expect((screen.getByRole('combobox', { name: 'Project to check' }) as HTMLInputElement).value).toBe('other');
    expect((screen.getByLabelText('Check the toolchain') as HTMLButtonElement).disabled).toBe(false);
  });
});
