import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import { createElement } from 'react';
import { render, screen, cleanup, waitFor, fireEvent } from '@testing-library/react';

// The Outbound ledger's web side (server/src/features/outbound-ledger/): the read-only section in Tools & connectors.
// Invented hosts only. Needs React's dev build:
//   cd web && NODE_ENV=test npx vitest run src/features/outbound-ledger/outbound-ledger.render.test.ts

const calls: string[] = [];
let reply: unknown = { rows: [], total: 0, source: 'browser' };
vi.mock('../../lib/api', async (orig) => {
  const real = await orig<typeof import('../../lib/api')>();
  return { ...real, api: vi.fn(async (p: string) => { calls.push(p); return reply; }) };
});

const { default: LedgerSection, hostLabel, OUTCOME_WORDS } = await import('./LedgerSection');
const { feature } = await import('./index');
const SESSION = { id: 's1', cwd: '/srv/projects/demo' } as never;
const row = (o: Record<string, unknown>) => ({ host: 'a.example', port: 443, first: 1, last: 2, reached: 1, refused: 0, failed: 0, lastOutcome: 'reached', ...o });

beforeEach(() => { calls.length = 0; reply = { rows: [], total: 0, source: 'browser' }; });
afterEach(() => cleanup());

describe('the Outbound ledger section', () => {
  it('plugs into Tools & connectors', () => {
    expect(feature.id).toBe('outbound-ledger');
    expect(feature.slots?.map((s) => s.slot)).toEqual(['tools.section']);
  });

  it('asks nothing until opened, then lists the sites newest first in plain words, never "safe"', async () => {
    reply = { rows: [row({ host: 'b.example', port: 8080, lastOutcome: 'refused', refused: 2, reached: 0 }), row({})], total: 2, source: 'browser' };
    render(createElement(LedgerSection, { session: SESSION }));
    expect(calls).toEqual([]);
    fireEvent.click(screen.getByTestId('outbound-ledger-toggle'));
    await waitFor(() => expect(screen.getByTestId('outbound-ledger-table')).toBeTruthy());
    expect(calls[0]).toBe('/api/outbound-ledger?limit=200');
    const text = screen.getByTestId('outbound-ledger').textContent ?? '';
    expect(text).toContain('b.example:8080');
    expect(text).toContain('refused by CodeWorks');
    expect(text).toContain('reached never means safe');
    expect(screen.getAllByRole('row')).toHaveLength(3);
  });

  it('says plainly when there is nothing yet, and shows an error\'s words', async () => {
    render(createElement(LedgerSection, { session: SESSION }));
    fireEvent.click(screen.getByTestId('outbound-ledger-toggle'));
    await waitFor(() => expect(screen.getByTestId('outbound-ledger-empty')).toBeTruthy());
    cleanup();
    reply = { nope: true };
    render(createElement(LedgerSection, { session: SESSION }));
    fireEvent.click(screen.getByTestId('outbound-ledger-toggle'));
    await waitFor(() => expect(screen.getByTestId('outbound-ledger-error').textContent).toMatch(/form this page does not know/));
  });

  it('hostLabel and the outcome words', () => {
    expect(hostLabel({ host: 'a.example', port: 443 })).toBe('a.example');
    expect(hostLabel({ host: 'a.example', port: 80 })).toBe('a.example');
    expect(hostLabel({ host: 'a.example', port: 8443 })).toBe('a.example:8443');
    expect(Object.values(OUTCOME_WORDS).join(' ')).not.toMatch(/safe/i);
  });
});
