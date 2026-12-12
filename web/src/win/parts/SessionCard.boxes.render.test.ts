import { describe, it, expect, afterEach, vi } from 'vitest';
import { createElement } from 'react';
import { render, screen, cleanup } from '@testing-library/react';
import { FluentProvider, webLightTheme } from '@fluentui/react-components';
import type { SessionView } from '../../lib/types';

// A session card of a session on another box whose box can't be reached: its "doing" line
// says so instead of the last thing it was doing or asking. Invented stand-ins only.
// Needs React's dev build:  cd web && NODE_ENV=test npx vitest run src/win/parts/SessionCard.boxes.render.test.ts
const reactDevBuild = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env?.NODE_ENV !== 'production';

vi.mock('../Shell', () => ({ sessionLabel: (s: { name?: string; id: string }) => s.name ?? s.id }));
vi.mock('../nav', () => ({ go: vi.fn() }));

const { default: SessionCard } = await import('./SessionCard');

const session = (extra: Partial<SessionView> = {}) => ({
  id: 'S1', tmux: 'cw-lamp2-test-1', name: 'S1', project: 'lamp2:test', cwd: '/srv/www/test', status: 'needs_input', since: Date.now(),
  activity: 'Running ls', needs: { kind: 'permission_request', message: 'Allow: Running: ls', at: 1 }, subagents: [], tasks: [],
  startedAt: 0, lastEventAt: 0, source: 'codeworks', host: 'lamp2', ...extra,
}) as unknown as SessionView;
const show = (s: SessionView) => render(createElement(FluentProvider, { theme: webLightTheme }, createElement(SessionCard, { s })));

afterEach(() => cleanup());

describe.skipIf(!reactDevBuild)('session card of a session on another box', () => {
  it("says Box unreachable on its doing line while its box can't be reached, not what it last asked", () => {
    show(session({ hostDown: true }));
    expect(screen.queryByText('Allow: Running: ls')).toBeNull();
    expect(screen.getAllByText('Box unreachable').length).toBeGreaterThanOrEqual(2); // the badge and the doing line
  });

  it('shows what it asks while its box is reachable', () => {
    show(session());
    expect(screen.getByText('Allow: Running: ls')).toBeTruthy();
    expect(screen.queryByText('Box unreachable')).toBeNull();
  });
});
