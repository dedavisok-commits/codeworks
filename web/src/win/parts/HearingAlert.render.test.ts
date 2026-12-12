import { describe, it, expect, afterEach, vi } from 'vitest';
import { createElement } from 'react';
import { render, screen, fireEvent, cleanup, act } from '@testing-library/react';
import { FluentProvider, webLightTheme } from '@fluentui/react-components';
import type { HearingState } from '../../lib/types';

// Needs React's dev build:  cd web && NODE_ENV=test npx vitest run src/win/parts/HearingAlert.render.test.ts
const reactDevBuild = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env?.NODE_ENV !== 'production';

const went: unknown[] = [];
vi.mock('../nav', () => ({ go: (r: unknown) => went.push(r) }));

const { default: HearingAlert } = await import('./HearingAlert');
const { useApp } = await import('../../store/app');
const view = () => createElement(FluentProvider, { theme: webLightTheme }, createElement(HearingAlert));

const T = Date.UTC(2026, 9, 15, 19, 5);
const ok: HearingState = {
  at: T, ok: true, problems: [], since: null, hooks: { found: 17, missing: [] }, settingsKey: 'match', fileKey: 'match', keyFile: '/x/hook-auth-header',
  otherPorts: [], port: 7600, refused: { hooks: 0, bridge: 0, recent: 0, recentSince: null, lastAt: null, sessions: [] },
};

afterEach(() => { cleanup(); went.length = 0; useApp.setState({ hearing: null, sessions: [] }); });

describe.skipIf(!reactDevBuild)("CodeWorks can't hear Claude alert", () => {
  it('hidden until the server says, and while all is well; flashing red with the problem when not; opens Settings', () => {
    render(view());
    expect(screen.queryByTestId('hearing-alert')).toBeNull();
    act(() => useApp.setState({ hearing: ok }));
    expect(screen.queryByTestId('hearing-alert')).toBeNull();
    act(() => useApp.setState({
      hearing: { ...ok, ok: false, since: T, problems: [{ code: 'refused', text: '5 calls refused for a wrong key' }], refused: { ...ok.refused, bridge: 5, recent: 5, sessions: ['s1'] } },
      sessions: [{ id: 's1', name: 'webapp 2', project: 'webapp' } as never],
    }));
    const b = screen.getByTestId('hearing-alert');
    expect(b.textContent).toMatch(/^CodeWorks can't hear Claude: 5 calls refused for a wrong key since .+ · Fix in Settings$/);
    expect(b.className).toMatch(/cw-flash-red/);
    // A long alert reads from its start and is cut at its end (a centred button cut its start, e.g. "e back: PHP Warning…").
    expect(b.style.justifyContent).toBe('flex-start');
    expect(b.querySelector('span[style*="ellipsis"]')?.textContent).toBe(b.textContent);
    expect(b.getAttribute('title')).toContain('Reinstall puts the hooks and keys right');
    expect(b.getAttribute('title')).not.toMatch(/came from|webapp 2/); // refused calls are counted for CodeWorks as a whole
    fireEvent.click(b);
    expect(went).toEqual([{ page: 'settings' }]);
    act(() => useApp.setState({ hearing: ok }));
    expect(screen.queryByTestId('hearing-alert')).toBeNull();
  });
});
