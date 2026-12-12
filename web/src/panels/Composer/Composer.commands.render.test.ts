import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import { createElement } from 'react';
import { render, cleanup, waitFor } from '@testing-library/react';
import type { SessionView } from '../../lib/types';

// Needs React's dev build:  cd web && NODE_ENV=test npx vitest run src/panels/Composer/Composer.commands.render.test.ts
const reactDevBuild = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env?.NODE_ENV !== 'production';

// Every request is recorded; `reply` answers it (or throws what it returns as an Error).
const calls: string[] = [];
let reply: (path: string) => unknown = () => ({});
vi.mock('../../lib/api', () => ({
  api: vi.fn(async (p: string) => { calls.push(p); const r = reply(p); if (r instanceof Error) throw r; return r; }),
}));
vi.mock('../../lib/channel', () => ({ publish: vi.fn() }));

const { default: ComposerPanel } = await import('./index');
const { useApp } = await import('../../store/app');

const boxSession = {
  id: '0b6c3c1e-1f0a-4c1e-9f7a-1a2b3c4d5e6f', tmux: 'cw-p-2', host: 'lab', project: 'lab:p', cwd: '/p', status: 'idle', since: 0, activity: '',
  subagents: [], tasks: [], startedAt: 0, lastEventAt: 0, source: 'codeworks',
} as unknown as SessionView;
const commandCalls = () => calls.filter((p) => p.startsWith('/api/commands'));

beforeEach(() => {
  calls.length = 0;
  localStorage.clear();
  useApp.setState({ sessions: [boxSession], activeTmux: 'cw-p-2', settings: null, saveSettings: async () => undefined } as never);
});
afterEach(() => { cleanup(); });

describe.skipIf(!reactDevBuild)('Prompt panel: the slash commands name the target session', () => {
  // The server answers a box session's lookup with an empty list only when it is told which session asks: the folder of a
  // session on a box can be the same path as one of this server's projects.
  it('asks with the folder and the target session', async () => {
    reply = (p) => (p === '/api/sessions' ? { tmux: [] } : p.startsWith('/api/commands') ? { commands: [] } : {});
    render(createElement(ComposerPanel));
    await waitFor(() => expect(commandCalls()).toEqual(['/api/commands?project=%2Fp&session=cw-p-2']));
  });

  it('the fallback (the folder is not a project) still names the session', async () => {
    reply = (p) => (p === '/api/sessions' ? { tmux: [] } : p.includes('project=') ? new Error('not a project') : p.startsWith('/api/commands') ? { commands: [] } : {});
    render(createElement(ComposerPanel));
    await waitFor(() => expect(commandCalls()).toEqual(['/api/commands?project=%2Fp&session=cw-p-2', '/api/commands?session=cw-p-2']));
  });
});
