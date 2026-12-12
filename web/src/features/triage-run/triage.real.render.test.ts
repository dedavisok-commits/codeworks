import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createElement } from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { FluentProvider, webLightTheme } from '@fluentui/react-components';
import type { SessionView } from '../../lib/types';

// Triage Run with the REAL Approval inside the locked fieldset (the card tests elsewhere use a stand-in): the real answer
// buttons are off while the card is locked, and a click after the unlock sends the answer with the prompt's signature.
//   cd web && NODE_ENV=test npx vitest run src/features/triage-run/triage.real.render.test.ts
const reactDevBuild = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env?.NODE_ENV !== 'production';

const SCREEN = ' Bash command\n   npm install left-pad\n Do you want to proceed?\n ❯ 1. Yes\n   2. Yes, and always allow npm\n   3. No\n Esc to cancel · Tab to amend\n';
const h = vi.hoisted(() => ({ screen: '', calls: [] as Array<{ path: string; body?: unknown }> }));
vi.mock('../../lib/api', () => ({
  api: async (path: string, o?: { body?: unknown }) => {
    h.calls.push({ path, body: o?.body });
    if (path === '/api/waiting') return { items: [], hidden: [], sessionsCleared: {} };
    if (path.endsWith('/screen')) return { text: h.screen };
    return {};
  },
}));
vi.mock('../../win/parts/actions', () => ({ openSheet: async () => undefined }));

const { default: TriageRun, UNLOCK_MS } = await import('./TriageRun');
const { useApp } = await import('../../store/app');

const permission = (): SessionView => ({
  id: 'p', tmux: 'cw-p', name: 'Work on p', project: 'alpha', cwd: '/home/dev/projects/alpha', status: 'needs_input', since: 1000, activity: '', subagents: [], tasks: [], startedAt: 1, lastEventAt: Date.now(), source: 'codeworks',
  needs: { kind: 'permission_request', message: 'Allow: Bash(npm install left-pad)', tool: 'Bash', at: 1000 },
} as SessionView);

beforeEach(() => { h.screen = SCREEN; h.calls.length = 0; useApp.setState({ sessions: [permission()], projects: [], showHidden: false } as never); });
afterEach(() => { cleanup(); vi.useRealTimers(); });

describe.skipIf(!reactDevBuild)('Triage Run with the real answer buttons', () => {
  it('the real Approval buttons are disabled while the card is locked, and a click after the unlock answers with the prompt it showed', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    render(createElement(FluentProvider, { theme: webLightTheme }, createElement(TriageRun, { onClose: () => undefined })));
    const choices = await screen.findAllByTestId('approval-choice');
    expect(choices.length).toBe(3);
    expect(choices[0].closest('fieldset')).toBe(screen.getByTestId('triage-answers'));
    for (const b of choices) expect((b as HTMLButtonElement).matches(':disabled')).toBe(true);
    expect(screen.queryByTestId('triage-full')).toBeNull(); // no second box with the request: Approval's own is the one
    await act(async () => { await vi.advanceTimersByTimeAsync(UNLOCK_MS + 100); });
    await act(async () => { await vi.advanceTimersByTimeAsync(UNLOCK_MS + 100); });
    for (const b of screen.getAllByTestId('approval-choice')) expect((b as HTMLButtonElement).matches(':disabled')).toBe(false);
    fireEvent.click(screen.getAllByTestId('approval-choice')[0]);
    await waitFor(() => expect(h.calls.some((c) => c.path === '/api/sessions/cw-p/keys')).toBe(true));
    const sent = h.calls.find((c) => c.path === '/api/sessions/cw-p/keys')!.body as { keys: string[]; expect: string };
    expect(sent.keys).toEqual(['1']);
    const { parsePrompt } = await import('../../win/parts/options');
    expect(sent.expect).toBe(parsePrompt(SCREEN).signature); // the prompt that was on the card when it was pressed
  });

  it('when the screen shows a different prompt the buttons lock again', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    render(createElement(FluentProvider, { theme: webLightTheme }, createElement(TriageRun, { onClose: () => undefined })));
    await screen.findAllByTestId('approval-choice');
    await act(async () => { await vi.advanceTimersByTimeAsync(UNLOCK_MS + 100); });
    await act(async () => { await vi.advanceTimersByTimeAsync(UNLOCK_MS + 100); });
    expect((screen.getAllByTestId('approval-choice')[0] as HTMLButtonElement).matches(':disabled')).toBe(false);
    h.screen = ' Bash command\n   rm -rf build\n Do you want to proceed?\n ❯ 1. Yes\n   2. No\n Esc to cancel\n';
    await act(async () => { await vi.advanceTimersByTimeAsync(1600); }); // Approval reads the screen every 1.5 s
    await waitFor(() => expect((screen.getAllByTestId('approval-choice')[0] as HTMLButtonElement).matches(':disabled')).toBe(true));
    expect(screen.getAllByText(/rm -rf build/).length).toBeGreaterThan(0);
  });
});
