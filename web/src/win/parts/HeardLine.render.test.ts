import { describe, it, expect, afterEach, vi } from 'vitest';
import { createElement } from 'react';
import { render, screen, cleanup, waitFor } from '@testing-library/react';
import type { SessionHearing } from '../../lib/types';

// Needs React's dev build:  cd web && NODE_ENV=test npx vitest run src/win/parts/HeardLine.render.test.ts
const reactDevBuild = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env?.NODE_ENV !== 'production';

const h = vi.hoisted(() => ({ reply: null as unknown, asked: [] as string[] }));
vi.mock('../../lib/api', () => ({ api: vi.fn(async (path: string) => { h.asked.push(path); return h.reply; }) }));

const { default: HeardLine } = await import('./HeardLine');
afterEach(() => { cleanup(); h.asked.length = 0; });

const none: SessionHearing = { hookAt: null, bridgeAt: null, hookRefusedAt: null, bridgeRefusedAt: null, flag: null };

describe.skipIf(!reactDevBuild)('Status & helpers › Heard', () => {
  it("asks for this session's heard times and shows both; no red line while both are fine", async () => {
    h.reply = { ...none, hookAt: Date.now() - 4_000, bridgeAt: Date.now() - 12_000 };
    render(createElement('div', null, createElement(HeardLine, { sessionId: 'abc 1' })));
    const line = await screen.findByTestId('heard-line');
    expect(line.textContent).toMatch(/^hooks heard \d s ago · bridge 1\d s ago$/);
    expect(h.asked[0]).toBe('/api/hearing/sessions/abc%201');
    expect(screen.queryByTestId('heard-flag')).toBeNull();
  });

  it('flags a session whose bridge is refused, in red', async () => {
    h.reply = { ...none, hookAt: Date.now() - 2_000, bridgeRefusedAt: Date.now() - 1_000, flag: { which: 'bridge', why: 'refused', text: 'Its bridge calls are refused for a wrong key.' } };
    render(createElement(HeardLine, { sessionId: 's2' }));
    const flag = await screen.findByTestId('heard-flag');
    expect(flag.textContent).toBe('Its bridge calls are refused for a wrong key.');
    expect(screen.getByTestId('heard-line').textContent).toContain('bridge not heard yet');
  });

  it('shows nothing when the server sends no heard times (an older CodeWorks)', async () => {
    h.reply = { ok: true };
    render(createElement(HeardLine, { sessionId: 's3' }));
    await waitFor(() => expect(h.asked.length).toBeGreaterThan(0));
    expect(screen.queryByTestId('heard-line')).toBeNull();
  });
});
