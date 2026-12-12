import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import { createElement } from 'react';
import { render, screen, cleanup, waitFor, fireEvent } from '@testing-library/react';

// Where the usage went, web side (server/src/features/usage-where/): the Tools & connectors section and the Home card.
// Invented stand-ins only. Needs React's dev build:
//   cd web && NODE_ENV=test npx vitest run src/features/usage-where/usage-where.render.test.ts
const reactDevBuild = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env?.NODE_ENV !== 'production';

const calls: string[] = [];
let one: Record<string, unknown> = {};
let all: Record<string, unknown> = {};
let fail = '';
vi.mock('../../lib/api', async (orig) => {
  const real = await orig<typeof import('../../lib/api')>();
  return {
    ...real,
    api: vi.fn(async (p: string) => {
      calls.push(p);
      if (fail) throw new Error(fail);
      // Like the server: hidden sessions only come back when Show hidden asks for them.
      if (p.startsWith('/api/usage-where/all')) return p.includes('hidden=1') ? all : { ...all, sessions: (all.sessions as Array<{ hidden: boolean }>).filter((r) => !r.hidden) };
      if (p.startsWith('/api/usage-where')) return one;
      return {};
    }),
  };
});

const { WhereItWent } = await import('./Section');
const { AllSessions } = await import('./AllSessions');
const { feature } = await import('./index');
const { tokensText, shareText, versionText } = await import('./text');
const { useApp } = await import('../../store/app');

const row = (o: Record<string, unknown> = {}) => ({
  id: 'rules', kind: 'rules', title: 'Rules and memory files', text: 'Your rules and memory files take about 9,000 tokens on every request.', tokens: 9000, share: 18,
  basis: 'what is in the context window now', lookedBack: "this session's last /context reading", fix: { command: '/memory', note: 'Opens the files Claude loads.' }, ...o,
});
const session = { id: 's1', project: 'alpha', cwd: '/srv/projects/alpha', status: 'idle' };

beforeEach(() => {
  calls.length = 0; fail = '';
  one = { sessionId: 's1', rows: [row(), row({ id: 'plugin-unused:x', title: 'Plugin x', text: 'The plugin x did nothing.', tokens: null, share: null, fix: { command: null, note: 'Switch it off in /plugin.' } })], version: '2.1.316 (Claude Code)', note: 'approx', limits: ['No /context reading yet.'], at: 1 };
  all = { sessions: [{ sessionId: 's1', project: 'alpha', hidden: false, tokens: 123456, top: [row()] }, { sessionId: 's2', project: 'beta', hidden: true, tokens: 5, top: [] }], version: null, note: 'approx', at: 1 };
  useApp.setState({ projects: [], showHidden: false, sessions: [session] } as never);
});
afterEach(() => cleanup());

describe('the words', () => {
  it('round tokens, say the share of what, and label the version', () => {
    expect([tokensText(9000), tokensText(123_456), tokensText(840)]).toEqual(['about 9,000 tokens', 'about 123,000 tokens', 'about 840 tokens']);
    expect(shareText(row() as never)).toBe('about 18% of what is in the context window now');
    expect(shareText(row({ share: null }) as never)).toBe('');
    expect(versionText('2.1.316 (Claude Code)')).toBe("Approximate figures, read with this server's current Claude Code, 2.1.316. Shares can overlap.");
    expect(versionText(null)).toBe('Approximate figures. Shares can overlap.');
  });
  it('plugs into Tools & connectors and Home', () => {
    expect(feature.slots?.map((s) => s.slot)).toEqual(['tools.section', 'home.card']);
  });
});

describe.skipIf(!reactDevBuild)('the section and the card', () => {
  it('the section reads nothing until opened, then lists the rows with the command first, and says what it could not read', async () => {
    render(createElement(WhereItWent, { session: session as never }));
    expect(calls).toEqual([]);
    fireEvent.click(screen.getByRole('button', { name: /Where it went/ }));
    await screen.findAllByTestId('usage-row');
    expect(calls[0]).toBe('/api/usage-where?session=s1');
    expect(screen.getAllByTestId('usage-row')).toHaveLength(2);
    expect(screen.getByTestId('usage-command').textContent).toBe('/memory');
    const text = screen.getByTestId('usage-where').textContent ?? '';
    expect(text).toContain('about 18% of what is in the context window now');
    expect(text).toContain('No /context reading yet.');
    expect(text).toContain('current Claude Code, 2.1.316');
    expect(text).toContain('Nothing here runs by itself');
  });
  it("shows the server's error as it is", async () => {
    fail = 'Nope';
    render(createElement(WhereItWent, { session: session as never }));
    fireEvent.click(screen.getByRole('button', { name: /Where it went/ }));
    expect(await screen.findByText('Nope')).toBeTruthy();
  });
  it('the Home card lists sessions biggest first, leaves hidden ones out, and shows no fix buttons', async () => {
    render(createElement(AllSessions));
    expect(calls).toEqual([]);
    fireEvent.click(screen.getByRole('button', { name: /Where the usage went/ }));
    await waitFor(() => expect(screen.getAllByTestId('usage-session')).toHaveLength(1));
    expect(screen.getByTestId('usage-session').textContent).toContain('about 123,000 tokens of new tokens');
    expect(screen.queryByTestId('usage-command')).toBeNull();
    expect(calls).toEqual(['/api/usage-where/all']);
    useApp.setState({ showHidden: true } as never);
    await waitFor(() => expect(screen.getAllByTestId('usage-session')).toHaveLength(2));
    expect(calls).toContain('/api/usage-where/all?hidden=1');
  });
  it('the Home card says when sessions were cut from the list', async () => {
    all = { ...all, more: 4 };
    render(createElement(AllSessions));
    fireEvent.click(screen.getByRole('button', { name: /Where the usage went/ }));
    expect(await screen.findByText(/4 more sessions used tokens too/)).toBeTruthy();
  });
});
