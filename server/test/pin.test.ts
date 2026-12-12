import { describe, it, expect, afterAll, afterEach, beforeAll } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { checkPin, readPin } from '../src/services/control/pin.js';
import { patchProblem, OPENCLAW } from '../src/services/control/openclaw.js';
import { profile, setEditionForTests } from '../src/profile/index.js';
import { HOME_PROFILE } from '../src/profile/home.js';
import { CLEAN_PROFILE } from '../src/profile/clean.js';

// Invented OpenClaw values (the clean source carries none of the owner's): the release held and the phone pin's 3+3 bytes,
// put on the home profile for these tests only.
const realOpenclaw = { pinned: profile().openclaw.pinned, phonePin: profile().openclaw.phonePin };
const INVENTED = { pinned: { version: '2030.4.1', why: 'an invented reason' }, phonePin: { prefix: '1A:2B:3C', suffix: '4D:5E:6F' } };
beforeAll(() => { Object.assign(profile().openclaw, INVENTED); });
// In the clean source the home profile is the clean one (the same object), so the invented values sit on the clean profile
// too; the clean edition's own test takes them off while it runs.
const ONE_PROFILE = HOME_PROFILE === CLEAN_PROFILE;
afterAll(() => { Object.assign(profile().openclaw, realOpenclaw); });

const FP = '1A:2B:3C:00:11:22:33:44:55:66:77:88:99:AA:BB:CC:DD:EE:FF:00:11:22:33:44:55:66:77:88:99:4D:5E:6F';
const SAME_ENDS = '1A:2B:3C:FF:11:22:33:44:55:66:77:88:99:AA:BB:CC:DD:EE:FF:00:11:22:33:44:55:66:77:88:99:4D:5E:6F';
const OTHER = '9C:8D:7E:00:11:22:33:44:55:66:77:88:99:AA:BB:CC:DD:EE:FF:00:11:22:33:44:55:66:77:88:99:4D:5E:6F';

describe('OpenClaw TLS pin', () => {
  it('records the full fingerprint the first time it matches the 3+3 bytes, then checks every byte', () => {
    const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'cw-pin-')), 'openclaw-pin.json');
    expect(checkPin(OTHER, { file })).toEqual({ matches: false, full: false, recordedAt: null, pinned: null }); // never recorded
    expect(readPin(file)).toBeNull();
    expect(checkPin(FP.toLowerCase(), { file, now: () => 1000 })).toEqual({ matches: true, full: true, recordedAt: 1000, pinned: FP });
    expect(readPin(file)).toEqual({ fingerprint: FP, recordedAt: 1000 });
    expect(checkPin(FP, { file })).toMatchObject({ matches: true, full: true, recordedAt: 1000 });
    // Same first and last 3 bytes, different in the middle: a mismatch now.
    expect(checkPin(SAME_ENDS, { file })).toMatchObject({ matches: false, full: true, pinned: FP });
    expect(checkPin('AA:BB:CC', { file })).toMatchObject({ matches: false }); // not a SHA-256 fingerprint
    expect(checkPin(undefined, { file })).toMatchObject({ matches: null, full: true });
    expect((fs.statSync(file).mode & 0o777).toString(8)).toBe('600');
  });

  it('ignores a pin file that is a link, too big, or not a fingerprint', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cw-pin-'));
    const real = path.join(dir, 'real.json');
    fs.writeFileSync(real, JSON.stringify({ fingerprint: OTHER, recordedAt: 1 }));
    const link = path.join(dir, 'link.json');
    fs.symlinkSync(real, link);
    expect(readPin(link)).toBeNull();
    fs.writeFileSync(path.join(dir, 'junk.json'), JSON.stringify({ fingerprint: 'nope', recordedAt: 1 }));
    expect(readPin(path.join(dir, 'junk.json'))).toBeNull();
  });
});

describe('OpenClaw in the clean edition (its values are the profile\'s, none of the owner\'s)', () => {
  let restore: (() => void) | null = null;
  afterEach(() => { restore?.(); restore = null; });
  it('checks no phone pin, holds no release, and keeps no patches folder', () => {
    restore = setEditionForTests('clean');
    if (ONE_PROFILE) Object.assign(profile().openclaw, realOpenclaw);
    const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'cw-pin-')), 'openclaw-pin.json');
    expect(checkPin(FP, { file })).toEqual({ matches: null, full: false, recordedAt: null, pinned: null });
    expect(fs.existsSync(file)).toBe(false);
    expect(OPENCLAW.pinnedVersion).toBeNull();
    expect(OPENCLAW.patchesDir).toBe('');
    expect(OPENCLAW.entry).toBe(path.join(os.homedir(), '.npm-global', 'lib', 'node_modules', 'openclaw', 'dist', 'index.js'));
    // With no release held, an update setting is not refused for that reason.
    expect(patchProblem({ update: { channel: 'stable' } })).toBeNull();
    restore(); restore = null;
    if (ONE_PROFILE) Object.assign(profile().openclaw, INVENTED);
    expect(OPENCLAW.pinnedVersion).not.toBeNull(); // the home edition's own, from its profile
    expect(patchProblem({ update: { channel: 'stable' } })).toMatch(/pinned to/);
  });
});
