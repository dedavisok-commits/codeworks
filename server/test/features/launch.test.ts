import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildLaunch, PART_OFF, type LaunchPartsInput } from '../../src/features/launch.js';
import { loadFeatures, setFeatureOn, stopFeatures } from '../../src/features/loader.js';
import { setEditionForTests } from '../../src/profile/index.js';
import { makeCtx, type TestCtx } from '../testctx.js';

// buildLaunch with the real loader (lanes 1A and 1C): only features that are on take part, the switch reaches the next
// launch at once, and a feature with no launch part keeps its New session value but adds nothing. Fixtures:
// test/fixtures/launchTree (lp-alpha on, lp-beta off at home, lp-gamma always on without a launch part).
const TREE = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'fixtures', 'launchTree');

let t: TestCtx;
let restoreEdition: () => void;
beforeAll(async () => { restoreEdition = setEditionForTests('home'); t = makeCtx(); await loadFeatures(t.ctx, { root: TREE }); });
afterAll(async () => { await stopFeatures(); restoreEdition(); await t.cleanup(); });

const input = (parts: LaunchPartsInput['parts'] = {}, restart = false): LaunchPartsInput => ({
  sessionId: '2aaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee', cwd: '/srv/p', project: '/srv/p', kind: 'project', account: '1', resume: restart, restart, coordinator: false, parts,
});

describe('buildLaunch with the loader', () => {
  it('runs the parts of the features that are on, and quietly drops the values of those that are off', async () => {
    const r = await buildLaunch(t.ctx, input({ 'lp-alpha': { options: 7 }, 'lp-beta': { options: 'b' }, 'lp-gamma': { options: true } }));
    expect(r.args).toEqual(['--alpha', 'a']);
    expect(JSON.parse(r.env.LP_ALPHA)).toEqual({ options: 7, restart: false, on: true });
    expect(r.parts).toEqual({ 'lp-alpha': { options: 7, carry: 'a' }, 'lp-gamma': { options: true } });
    expect(r.skipped).toEqual([]); // dropped quietly on a start; a restart names it (below)
    expect(r.settingsFile).toBeNull();
  });

  it('turning a feature on or off reaches the next launch; a restart gets restart: true', async () => {
    await setFeatureOn('lp-beta', true);
    await setFeatureOn('lp-alpha', false);
    const r = await buildLaunch(t.ctx, input({ 'lp-alpha': { options: 7, carry: 'a' } }, true));
    expect(r.args).toEqual(['--beta=b']);
    expect(r.env).toEqual({});
    expect(r.skipped).toEqual([{ id: 'lp-alpha', why: PART_OFF }]);
    await setFeatureOn('lp-alpha', true);
    const again = await buildLaunch(t.ctx, input({ 'lp-alpha': { options: 7, carry: 'a' } }, true));
    expect(again.args).toEqual(['--alpha', 'a', '--beta=b']);
    expect(JSON.parse(again.env.LP_ALPHA)).toMatchObject({ restart: true });
  });
});
