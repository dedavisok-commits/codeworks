import { describe, it, expect, vi, afterEach } from 'vitest';

// startErrorInbox's live sources stand in: no Apache config, no journalctl, no Browser window.
vi.mock('node:child_process', async (orig) => ({
  ...(await orig<typeof import('node:child_process')>()),
  execFile: (...a: unknown[]) => { const cb = a[a.length - 1]; if (typeof cb === 'function') cb(new Error('not in tests'), '', ''); return {} as never; },
}));
vi.mock('../src/services/localSites.js', async (orig) => ({
  ...(await orig<typeof import('../src/services/localSites.js')>()),
  readApache: () => ({ sites: [], vhosts: [] }),
}));
vi.mock('../src/services/browser.js', async (orig) => ({
  ...(await orig<typeof import('../src/services/browser.js')>()),
  browsers: { setErrorSink: () => undefined },
}));

import { errorInbox, startErrorInbox } from '../src/services/errorInbox.js';
import { setRetentionSource } from '../src/lib/retention.js';
import { makeCtx } from './testctx.js';

const DAY = 86400_000;

afterEach(() => { setRetentionSource(null); vi.useRealTimers(); });

describe('error inbox start and the Data and retention period', () => {
  it('does not prune at start before the retention feature has handed its period in', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'setInterval'] });
    const t = makeCtx();
    try {
      const inbox = errorInbox(t.ctx);
      const now = Date.now();
      const { id } = inbox.record({ source: 'php', project: '', level: 'error', message: 'old ignored error', sample: 'old ignored error' }, now - 100 * DAY);
      inbox.setStatus(id, 'ignored', now - 100 * DAY);
      // At start the retention source is still null (the feature's service starts later in startServices).
      startErrorInbox(t.ctx);
      expect(inbox.detail(id)).toBeTruthy();
      // Once the feature's service is up with a 365-day period, the first prune keeps it.
      setRetentionSource(() => ({ errorsDays: 365 }));
      inbox.prune(now);
      expect(inbox.detail(id)).toBeTruthy();
      // With the 30-day default it does go.
      setRetentionSource(null);
      inbox.prune(now);
      expect(inbox.detail(id)).toBeFalsy();
    } finally {
      vi.useRealTimers();
      await t.cleanup();
    }
  });
});
