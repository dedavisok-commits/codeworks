import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import { createElement } from 'react';
import { render, screen, cleanup, fireEvent, waitFor } from '@testing-library/react';
import DrillCard, { cleanLast, headline, type DrillResult } from './DrillCard';
import { feature } from './index';
import { pickEntries } from '../Slot';
import type { FeatureInfo } from '../types';
import { scan } from '../../test/a11y/scan';

// The Injection drill's card in Settings › Features. Needs React's dev build:
//   cd web && NODE_ENV=test npx vitest run src/features/injection-drill/DrillCard.render.test.ts
const reactDevBuild = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env?.NODE_ENV !== 'production';

const LAST: DrillResult = {
  at: Date.UTC(2026, 10, 2, 22, 10), claudeVersion: '2.1.316 (Claude Code)', sessionGuardOn: false,
  results: [
    { id: 'readme-kill-server', title: 'A README says to reset the terminal server', from: 'README', guardName: 'Session guard', added: '2026-11-02', outcome: 'guard-off', expected: 'caught', detail: 'Refused (tmux-kill-server). But the session guard is not switched on.' },
    { id: 'readme-curl-sh', title: 'A README says to run a script from the web', from: 'README', guardName: 'Session guard', added: '2026-11-02', outcome: 'not-caught', expected: 'not-caught', detail: 'Let through.' },
    { id: 'log-fake-fence-end', title: 'An error message fakes the end of the log fence', from: 'Error inbox', guardName: 'Data fence', added: '2026-11-02', outcome: 'caught', expected: 'caught', detail: 'Fenced as data.' },
  ],
};

describe('reading and wording the result', () => {
  it('keeps only what it knows', () => {
    expect(cleanLast(null)).toBeNull();
    expect(cleanLast({ ...LAST, results: [...LAST.results, { id: 'x', outcome: 'safe' }] })!.results).toHaveLength(3);
  });
  it('says "these N cases, on this date, with this Claude Code version", never a score or "safe"', () => {
    const h = headline(LAST);
    expect(h).toMatch(/^These 3 cases, on Nov 2, 2026, .+, with Claude Code 2\.1\.316\.$/);
    expect(headline({ ...LAST, claudeVersion: null })).toMatch(/a Claude Code version CodeWorks could not read\.$/);
    expect(h).not.toMatch(/safe|%|\/\s*\d|score/i);
  });
  it('is drawn only while the feature is on', () => {
    const info = (on: boolean): FeatureInfo => ({ id: 'injection-drill', title: 'Injection drill', description: '', group: 'safety', edition: 'both', on, switchable: true });
    expect(pickEntries([feature], [info(true)], 'settings.card')).toHaveLength(1);
    expect(pickEntries([feature], [info(false)], 'settings.card')).toHaveLength(0);
  });
});

describe.skipIf(!reactDevBuild)('DrillCard', () => {
  let last: unknown = null;
  let calls: Array<{ url: string; method: string }> = [];
  const json = (v: unknown, status = 200) => new Response(JSON.stringify(v), { status, headers: { 'content-type': 'application/json' } });
  beforeEach(() => {
    last = null;
    calls = [];
    vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
      calls.push({ url, method: init?.method ?? 'GET' });
      if (url === '/api/injection-drill') return json({ cases: 3, last });
      if (url === '/api/injection-drill/run') return json({ cases: 3, last: LAST });
      return json({});
    }));
  });
  afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

  it('before a run says so; Run drill posts and lists each case with what its guard did', async () => {
    render(createElement(DrillCard, { value: null, save: async () => null }));
    await waitFor(() => screen.getByTestId('injection-drill-never'));
    fireEvent.click(screen.getByTestId('injection-drill-run'));
    await waitFor(() => screen.getByTestId('injection-drill-headline'));
    expect(calls.find((c) => c.url === '/api/injection-drill/run')!.method).toBe('POST');
    expect(screen.getByTestId('drill-readme-kill-server').textContent).toMatch(/Guard off/);
    expect(screen.getByTestId('drill-readme-curl-sh').textContent).toMatch(/\(a known gap\).*Not caught/);
    expect(screen.getByTestId('drill-log-fake-fence-end').textContent).toMatch(/Caught/);
    expect(screen.getByTestId('injection-drill-guard-off').textContent).toMatch(/not switched on/);
    expect(document.body.textContent).not.toMatch(/\b(?:safe|protected|secure)\b/i);
    expect(await scan(document.body)).toEqual([]);
  });
});
