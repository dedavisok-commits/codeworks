import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createElement } from 'react';
import { act, cleanup, render, waitFor } from '@testing-library/react';
import { FluentProvider, webLightTheme } from '@fluentui/react-components';

// The Memory headroom card, drawn. Needs React's dev build:
//   cd web && NODE_ENV=test npx vitest run src/features/memory-headroom
const reactDevBuild = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env?.NODE_ENV !== 'production';

const h = vi.hoisted(() => ({ answer: null as unknown, fail: false }));
vi.mock('../../lib/api', () => ({ api: async () => { if (h.fail) throw new Error('gone'); return h.answer; } }));

const { default: HeadroomCard } = await import('./HeadroomCard');
const { drawAndScan } = await import('../../test/a11y/harness');
const wrap = (el: unknown) => render(createElement(FluentProvider, { theme: webLightTheme }, el as never));
const reading = (verdict: string, sentence: string | null, ok = true) => ({ at: 1, ok, totalMb: 4096, freeMb: 700, swapPercent: 0, items: [{ what: 'browser', label: 'Chrome', verdict, freeMb: 700, needMb: 1000, sentence }] });

describe.skipIf(!reactDevBuild)('the Memory headroom card', () => {
  beforeEach(() => { h.fail = false; });
  afterEach(() => cleanup());
  it('says how much is free and the warning sentence when short; says there is room when ok', async () => {
    h.answer = reading('short', 'About 0.7 GB is free right now and Chrome needs about 1 GB. It may slow the server to a crawl. If it does, close this window or a session.');
    wrap(createElement(HeadroomCard));
    await waitFor(() => expect(document.body.textContent).toMatch(/About 0\.7 GB of 4 GB is free right now/));
    expect(document.querySelector('[data-testid="headroom-chrome"]')?.textContent).toMatch(/close this window or a session/);
    cleanup();
    h.answer = reading('ok', null);
    wrap(createElement(HeadroomCard));
    await waitFor(() => expect(document.querySelector('[data-testid="headroom-chrome"]')?.textContent).toMatch(/Enough room for the Browser window/));
  });
  // The card shows "can't be read" before its first answer arrives, so each case first draws a good reading, then makes the
  // card's next 30-second look get the bad answer, and checks the good reading is replaced (not left standing, not a crash).
  for (const [what, bad] of [
    ['an odd answer that claims ok', () => { h.answer = { ok: true, freeMb: 1 }; }],
    ['an answer of another shape', () => { h.answer = { odd: true }; }],
    ['a failed call', () => { h.fail = true; }],
  ] as Array<[string, () => void]>) {
    it(`${what} reads as "can't be read", not a crash`, async () => {
      let tick: (() => void) | null = null;
      const real = globalThis.setInterval;
      const spy = vi.spyOn(globalThis, 'setInterval').mockImplementation(((fn: () => void, ms?: number) => { if (ms === 30_000) tick = fn; return real(() => undefined, 1_000_000); }) as never);
      try {
        h.answer = reading('ok', null);
        wrap(createElement(HeadroomCard));
        await waitFor(() => expect(document.body.textContent).toMatch(/is free right now/));
        expect(tick).not.toBeNull();
        bad();
        await act(async () => { tick!(); await new Promise((r) => setTimeout(r, 0)); });
        await waitFor(() => expect(document.body.textContent).toMatch(/can't be read/));
        expect(document.body.textContent).not.toMatch(/is free right now/);
      } finally { spy.mockRestore(); }
    });
  }
  it('passes the accessibility scan', async () => {
    h.answer = reading('ok', null);
    const run = await drawAndScan(createElement(HeadroomCard));
    expect(run.why ?? '').toBe('');
    expect(run.checked).toBe(true);
    expect(run.problems).toEqual([]);
  }, 45_000);
});
