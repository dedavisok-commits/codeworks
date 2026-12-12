import { describe, it, expect } from 'vitest';
import { offerToMessageBox, claimDelivery } from '../src/services/deliver.js';
import { makeCtx } from './testctx.js';

describe('offering text to a Conversation message box', () => {
  it('the first window to claim it gets it; later claims are refused', async () => {
    const t = makeCtx();
    const offers: Array<{ id: string; sessionId: string; text: string }> = [];
    t.ctx.bus.on('broadcast', (m: { t: string; id: string; sessionId: string; text: string }) => { if (m.t === 'deliver') offers.push(m); });
    const p = offerToMessageBox(t.ctx, 's1', '/x/shot.png ');
    expect(offers).toEqual([{ t: 'deliver', id: expect.any(String), sessionId: 's1', text: '/x/shot.png ' }]);
    expect(claimDelivery(offers[0].id)).toBe(true);
    expect(claimDelivery(offers[0].id)).toBe(false);
    expect(await p).toBe(true);
    await t.cleanup();
  });

  it('nobody claims it: false after the wait (the caller then uses the terminal)', async () => {
    const t = makeCtx();
    expect(await offerToMessageBox(t.ctx, 's1', 'x', 50)).toBe(false);
    expect(claimDelivery('nope')).toBe(false);
    await t.cleanup();
  });
});
