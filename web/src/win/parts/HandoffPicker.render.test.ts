import { describe, it, expect, vi, afterEach } from 'vitest';
import { createElement } from 'react';
import { render, screen, fireEvent, cleanup } from '@testing-library/react';

const list = [
  { path: '/srv/www/shop/.codeworks/handoff-2026-10-12-1405.md', folder: '/srv/www/shop', project: 'shop', at: Date.now() - 60_000, title: 'Handoff: invoice export' },
  { path: '/home/owner/.local/state/codeworks/folder-sessions/ab12/handoff-2026-10-12-2200.md', folder: '/home/owner/wip', at: Date.now() - 3_600_000, title: '', from: 'S-old' },
];
const asked: string[] = [];
vi.mock('../../lib/api', () => ({ api: vi.fn(async (p: string) => { asked.push(p); return p.startsWith('/api/handoffs/file') ? { text: '# Handoff: invoice export\nNext: the CSV', truncated: true } : { handoffs: list }; }) }));
const { default: HandoffPicker, fromHandoffPrompt } = await import('./HandoffPicker');

afterEach(cleanup);

describe('Home › From handoff', () => {
  it('lists the handoffs with their project or folder, and Start from this picks one', async () => {
    const onPick = vi.fn();
    render(createElement(HandoffPicker, { onPick, onClose: () => undefined }));
    const items = await screen.findAllByTestId('handoff-item');
    expect(items).toHaveLength(2);
    expect(items[0].textContent).toContain('Handoff: invoice export');
    expect(items[0].textContent).toContain('shop');
    expect(items[1].textContent).toContain('handoff-2026-10-12-2200.md'); // no title: the file name
    expect(items[1].textContent).toContain('/home/owner/wip');
    fireEvent.click(screen.getAllByRole('button', { name: 'Start from this' })[1]);
    expect(onPick).toHaveBeenCalledWith(list[1]);
  });
  it('Show reads a handoff first, under its row; Hide folds it away', async () => {
    render(createElement(HandoffPicker, { onPick: () => undefined, onClose: () => undefined }));
    await screen.findAllByTestId('handoff-item');
    fireEvent.click(screen.getAllByRole('button', { name: 'Show' })[0]);
    expect((await screen.findByTestId('handoff-text')).textContent).toBe('# Handoff: invoice export\nNext: the CSV');
    expect(asked).toContain(`/api/handoffs/file?path=${encodeURIComponent(list[0].path)}`);
    expect(screen.getByText(/Only the first 256 KB is shown/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Hide' }));
    expect(screen.queryByTestId('handoff-text')).toBeNull();
  });
  it('the new session is told to read the handoff first (quoted when the path has spaces)', () => {
    expect(fromHandoffPrompt('/a/b/handoff-x.md')).toMatch(/^Read \/a\/b\/handoff-x\.md first: it is the handoff from the session before this one\./);
    expect(fromHandoffPrompt('/a b/handoff-x.md')).toMatch(/^Read "\/a b\/handoff-x\.md" first/);
  });
});
