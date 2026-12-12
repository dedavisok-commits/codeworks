import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import { createElement } from 'react';
import { render, screen, cleanup } from '@testing-library/react';
import { FluentProvider, webLightTheme } from '@fluentui/react-components';
import type { CwEvent, SessionView } from '../lib/types';

// Timeline & notes and the newer hook events: a refusal by auto mode and a settings change are milestones, but
// CodeWorks' own write of the settings (marked by_codeworks) is not.
// Needs React's dev build:  cd web && NODE_ENV=test npx vitest run src/win/views.timeline.hearing.render.test.ts
const reactDevBuild = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env?.NODE_ENV !== 'production';

vi.mock('../lib/api', async (orig) => {
  const real = await orig<typeof import('../lib/api')>();
  return { ...real, api: vi.fn(async () => ({})) };
});
vi.mock('../panels/Files/monaco', () => ({ monaco: {} }));
vi.mock('@monaco-editor/react', () => ({ default: () => null, DiffEditor: () => null }));
vi.mock('./parts/MicButton', () => ({ default: () => null }));
vi.mock('../features/all', () => ({ WEB_FEATURES: [], WEB_FEATURE_PROBLEMS: [] }));
vi.mock('../features/state', () => ({ useFeatures: () => [], useFeatureOn: () => false, featureOnNow: () => false, refreshFeatures: async () => undefined }));

const { TimelineView } = await import('./views');
const { useApp } = await import('../store/app');

const session = { id: 'S1', tmux: 'cw-test-1', project: 'test', cwd: '/srv/www/test', status: 'idle', since: Date.now(), subagents: [], tasks: [], startedAt: 0, lastEventAt: 0, source: 'codeworks' } as unknown as SessionView;
const ev = (id: number, kind: string, summary: string, payload: unknown = {}) => ({ id, ts: Date.now(), session_id: 'S1', kind, summary, payload }) as unknown as CwEvent;

beforeEach(() => { vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} }); });
afterEach(() => { vi.unstubAllGlobals(); cleanup(); });

describe.skipIf(!reactDevBuild)('Timeline & notes › newer hook events', () => {
  it('lists a refusal and a settings change, and leaves out CodeWorks\' own write of the settings', () => {
    useApp.setState({ events: [
      ev(1, 'permission_denied', 'Auto mode refused: Running: rm -rf build — [Irreversible Local Destruction]'),
      ev(2, 'config_change', "Settings changed under this session: this project's local settings (.claude/settings.local.json)"),
      ev(3, 'config_change', 'CodeWorks updated its hooks in your Claude Code settings', { by_codeworks: true }),
      ev(4, 'file_changed', 'CLAUDE.md changed while this session runs'),
    ] });
    render(createElement(FluentProvider, { theme: webLightTheme }, createElement(TimelineView, { session }) as never));
    expect(screen.getByText(/^Auto mode refused/)).toBeTruthy();
    expect(screen.getByText(/^Settings changed under this session/)).toBeTruthy();
    expect(screen.queryByText(/^CodeWorks updated its hooks/)).toBeNull();
    expect(screen.queryByText(/^CLAUDE.md changed/)).toBeNull();
  });
});
