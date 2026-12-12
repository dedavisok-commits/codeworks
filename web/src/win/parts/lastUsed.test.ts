import { describe, it, expect, beforeEach, vi } from 'vitest';

// Continue last asks the server for the session the owner last typed in (GET /api/sessions/last-used), overall or for one
// project; the tooltip says so. Invented stand-ins only.
const calls: string[] = [];
let reply: unknown = { session: null };
vi.mock('../../lib/api', async (orig) => {
  const real = await orig<typeof import('../../lib/api')>();
  return { ...real, api: vi.fn(async (p: string) => { calls.push(p); if (reply instanceof Error) throw reply; return reply; }) };
});
vi.mock('../workbook', () => ({ useWorkbook: { getState: () => ({ open: async () => undefined }) } }));
vi.mock('../nav', () => ({ go: () => undefined }));

const { lastUsedSession, lastUsedAll, CONTINUE_LAST_TITLE, confirmOutsideRunning } = await import('./actions');

beforeEach(() => { calls.length = 0; reply = { session: null }; });

describe('lastUsedSession', () => {
  it('asks for the overall one with no project, and for a project by its name', async () => {
    reply = { session: { id: 'S1', cwd: '/srv/www/shop', project: 'shop', title: 'x', lastActivity: 1, messageCount: 2 } };
    expect((await lastUsedSession())?.id).toBe('S1');
    expect(await lastUsedSession('my shop')).toMatchObject({ id: 'S1' });
    expect(calls).toEqual(['/api/sessions/last-used', '/api/sessions/last-used?project=my%20shop']);
  });

  it('is null when there is none, or when the server cannot be asked', async () => {
    expect(await lastUsedSession()).toBeNull();
    reply = new Error('down');
    expect(await lastUsedSession('shop')).toBeNull();
  });

  it('lastUsedAll makes one request for every project, and is null when the server cannot be asked', async () => {
    reply = { overall: null, byProject: { shop: { id: 'S1' }, blog: null } };
    expect(await lastUsedAll()).toEqual({ shop: { id: 'S1' }, blog: null });
    expect(calls).toEqual(['/api/sessions/last-used?all=1']);
    reply = new Error('down');
    expect(await lastUsedAll()).toBeNull();
  });

  it('the tooltip says it opens the last session you typed in', () => {
    expect(CONTINUE_LAST_TITLE).toMatch(/last session you typed in/);
  });

  it('asks before continuing a conversation still running outside CodeWorks', async () => {
    const asked: string[] = [];
    window.confirm = (m?: string) => { asked.push(String(m)); return false; };
    expect(await confirmOutsideRunning()).toBe(false);
    expect(asked[0]).toMatch(/still running somewhere else/);
  });
});
