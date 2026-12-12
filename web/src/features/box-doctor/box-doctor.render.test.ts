import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createElement } from 'react';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { FluentProvider, webLightTheme } from '@fluentui/react-components';

// Box Doctor, drawn: nothing is asked until the button is pressed; rows show a plain word and what to do; a partial answer never
// throws. Needs React's dev build:   cd web && NODE_ENV=test npx vitest run src/features/box-doctor
const reactDevBuild = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env?.NODE_ENV !== 'production';

const h = vi.hoisted(() => ({ calls: [] as string[], answer: null as unknown }));
vi.mock('../../lib/api', () => ({ api: async (path: string) => { h.calls.push(path); return h.answer; } }));

const { default: BoxDoctorCard, isReport } = await import('./BoxDoctorCard');
const { drawAndScan } = await import('../../test/a11y/harness');
const wrap = (el: unknown) => render(createElement(FluentProvider, { theme: webLightTheme }, el as never));
const report = () => ({
  at: 1, notChecked: ['anything inside a project'],
  rows: [
    { id: 'disk', title: 'Disk space', state: 'broken', what: 'A disk is almost full: / 98%.', fix: 'Free space now.' },
    { id: 'tmux', title: 'tmux (keeps sessions alive)', state: 'ok', what: 'tmux is installed.', fix: '' },
    { id: 'updates', title: 'Security updates', state: 'look', what: '2 security updates are waiting.', fix: 'Apply them.' },
    { id: 'tunnel', title: 'Cloudflare tunnel', state: 'na', what: 'This server has no tunnel service, so there is nothing to check.', fix: '' },
    { id: 'backups', title: 'Backups', state: 'unknown', what: "Backups can't be seen from inside this server.", fix: 'Ask whoever runs this server.' },
  ],
});

describe('isReport', () => {
  it('accepts a real answer and refuses a partial or odd one', () => {
    expect(isReport(report())).toBe(true);
    expect(isReport({ rows: [{}] })).toBe(false);
    expect(isReport(null)).toBe(false);
    expect(isReport({ ...report(), rows: [{ id: 'x', title: 'x', state: 'fine', what: 'x', fix: '' }] })).toBe(false);
  });
});

describe.skipIf(!reactDevBuild)('the card', () => {
  beforeEach(() => { h.calls.length = 0; h.answer = report(); });
  afterEach(() => cleanup());
  it('asks nothing until the button is pressed, then shows each row with a plain word and what to do', async () => {
    wrap(createElement(BoxDoctorCard));
    expect(h.calls).toEqual([]);
    fireEvent.click(screen.getByRole('button', { name: 'Check this server' }));
    await waitFor(() => expect(screen.getByTestId('doctor-rows')).toBeTruthy());
    expect(h.calls).toEqual(['/api/box-doctor']);
    expect(screen.getByTestId('doctor-summary').textContent).toBe('1 broken, 1 worth a look.');
    const disk = document.querySelector('[data-row="disk"]')!;
    expect(disk.textContent).toMatch(/Disk space: Broken.*almost full.*What to do: Free space now/);
    expect(document.querySelector('[data-row="backups"]')?.textContent).toMatch(/Can't tell/);
    expect(document.querySelector('[data-row="tunnel"]')?.textContent).toMatch(/Not used here/);
    expect(document.body.textContent).toMatch(/not that everything is fine/);
    expect(screen.getByTestId('doctor-download').tagName).toBe('BUTTON');
  });
  it('Download fetches the report and shows the server\'s reason in the card when it is refused', async () => {
    const created: string[] = [];
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ error: 'The report was not made: something in it looked like a key or a password.' }), { status: 422 })));
    vi.stubGlobal('URL', Object.assign(URL, { createObjectURL: (b: Blob) => { created.push(String(b.size)); return 'blob:x'; }, revokeObjectURL: () => undefined }));
    try {
      wrap(createElement(BoxDoctorCard));
      fireEvent.click(screen.getByRole('button', { name: 'Check this server' }));
      await waitFor(() => screen.getByTestId('doctor-download'));
      fireEvent.click(screen.getByTestId('doctor-download'));
      await waitFor(() => expect(screen.getByRole('alert').textContent).toMatch(/looked like a key or a password/));
      expect(created).toEqual([]);
      expect(vi.mocked(fetch)).toHaveBeenCalledWith('/api/box-doctor/bundle', { credentials: 'same-origin' });
    } finally { vi.unstubAllGlobals(); }
  });
  it('a partial answer reads as an error line, not a crash', async () => {
    h.answer = { odd: true };
    wrap(createElement(BoxDoctorCard));
    fireEvent.click(screen.getByRole('button', { name: 'Check this server' }));
    await waitFor(() => expect(screen.getByRole('alert').textContent).toMatch(/shape this page does not know/));
  });
  it('passes the accessibility scan', async () => {
    const run = await drawAndScan(createElement(BoxDoctorCard));
    expect(run.why ?? '').toBe('');
    expect(run.checked).toBe(true);
    expect(run.problems).toEqual([]);
  }, 45_000);
});
