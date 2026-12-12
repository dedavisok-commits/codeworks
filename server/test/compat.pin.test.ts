import { afterEach, describe, expect, it } from 'vitest';
import { setEditionForTests } from '../src/profile/index.js';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DATA_DIR } from '../src/config.js';
import { SHIPPED_PIN, VERSION_RE, PinError, bindPinRecord, compareVersions, compatOf, loadPin, parsePin, pinRecord, versionIn } from '../src/services/compat/pin.js';

// The pin (the Claude Code version this CodeWorks was tested with) and the installed version against it.

const GOOD = { version: '2.1.316', testedOn: '2026-11-01', expires: '2026-12-15', channel: 'stable', note: 'n' };
const dirs: string[] = [];
const tmp = () => { const d = fs.mkdtempSync(path.join(os.tmpdir(), 'cwpin-')); dirs.push(d); return d; };
afterEach(() => { for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true }); });

describe('versions', () => {
  it('reads the numbers out of `claude --version` and compares them as numbers', () => {
    expect(versionIn('2.1.316 (Claude Code)')).toBe('2.1.316');
    expect(versionIn('claude 2.1.9')).toBe('2.1.9');
    expect(versionIn('no numbers')).toBeNull();
    expect(versionIn(null)).toBeNull();
    expect(compareVersions('2.1.9', '2.1.316')).toBe(-1);
    expect(compareVersions('2.1.316', '2.1.316')).toBe(0);
    expect(compareVersions('2.10.0', '2.9.999')).toBe(1);
  });

  it('an exact version is three plain numbers: nothing that could go into a command', () => {
    for (const ok of ['2.1.316', '0.0.1', '12.34.5678']) expect(VERSION_RE.test(ok), ok).toBe(true);
    for (const bad of ['2.1', '2.1.316 ', ' 2.1.316', '2.1.316; id', '2.1.316\n', 'latest', '$(id)', '2.1.31a', '2.1.3-beta', '']) expect(VERSION_RE.test(bad), JSON.stringify(bad)).toBe(false);
  });
});

describe('the pin file', () => {
  it('the one that ships loads, with an exact version, a day it passed and a day it goes stale', () => {
    const { pin, source } = loadPin(SHIPPED_PIN, null);
    expect(source).toBe('shipped');
    expect(pin.version).toMatch(VERSION_RE);
    expect(Date.parse(`${pin.expires}T00:00:00Z`)).toBeGreaterThan(Date.parse(`${pin.testedOn}T00:00:00Z`));
  });

  it('a shipped pin file that cannot be read throws (callers that must not fall over catch it)', () => {
    expect(() => loadPin('/nonexistent/claude-code.json', null)).toThrow(PinError);
  });

  it('every field is checked', () => {
    expect(parsePin(GOOD)).toMatchObject({ version: '2.1.316', channel: 'stable' });
    for (const bad of [null, [], 'x', { ...GOOD, version: 'latest' }, { ...GOOD, version: '2.1' }, { ...GOOD, testedOn: 'yesterday' }, { ...GOOD, expires: '2026-13-45' },
      { ...GOOD, expires: '2026-10-01' }, { ...GOOD, expires: GOOD.testedOn }, { ...GOOD, channel: 'beta' }, { ...GOOD, version: undefined }]) {
      expect(() => parsePin(bad), JSON.stringify(bad)).toThrow(PinError);
    }
    expect(parsePin({ ...GOOD, note: 'x'.repeat(2000) }).note).toHaveLength(600);
  });

  it('the owner\'s recorded pin is the one in force; with no record, or none bound, the shipped one', () => {
    const d = tmp();
    const shipped = path.join(d, 'shipped.json');
    fs.writeFileSync(shipped, JSON.stringify(GOOD));
    const mine = { ...GOOD, version: '2.1.400', testedOn: '2026-11-20', expires: '2027-01-19' };
    expect(loadPin(shipped, null)).toMatchObject({ source: 'shipped', pin: { version: '2.1.316' } });
    expect(loadPin(shipped, mine)).toMatchObject({ source: 'owner', pin: { version: '2.1.400' } });
    expect(loadPin(shipped, mine).problem).toBeUndefined();
    expect(loadPin(shipped).source).toBe('shipped'); // nothing bound
    bindPinRecord(() => mine);
    try { expect(loadPin(shipped)).toMatchObject({ source: 'owner', pin: { version: '2.1.400' } }); } finally { bindPinRecord(null); }
    // the record is what the press stored, whole
    expect(pinRecord(parsePin(mine))).toEqual({ ...mine, note: 'n' });
  });

  it('a damaged record is ignored and said so; the shipped version stands, and whatever uses a pin refuses while there is a problem', () => {
    const d = tmp();
    const shipped = path.join(d, 'shipped.json');
    fs.writeFileSync(shipped, JSON.stringify(GOOD));
    for (const bad of ['garbage', 7, [], { ...GOOD, version: '2.1.400; id' }, { ...GOOD, expires: '2026-10-01' }, { version: '2.1.400' }]) {
      const l = loadPin(shipped, bad);
      expect(l.source, JSON.stringify(bad)).toBe('shipped');
      expect(l.pin.version).toBe('2.1.316');
      expect(l.problem, JSON.stringify(bad)).toMatch(/The tested version you passed was ignored, so nothing will be installed from it/);
    }
  });

  it('a file in the data folder is nothing: no program can set the pin by writing one', () => {
    // The pin used to be a file there; now only the press\'s record in the database counts, so a file (or deleting one) changes nothing.
    const d = tmp();
    const shipped = path.join(d, 'shipped.json');
    fs.writeFileSync(shipped, JSON.stringify(GOOD));
    const own = path.join(DATA_DIR, 'compat', 'pin.json');
    fs.mkdirSync(path.dirname(own), { recursive: true });
    fs.writeFileSync(own, JSON.stringify({ ...GOOD, version: '2.9.999' }));
    try { expect(loadPin(shipped, null)).toEqual({ pin: parsePin(GOOD, 'x'), source: 'shipped' }); } finally { fs.rmSync(path.dirname(own), { recursive: true, force: true }); }
  });
});

describe('the installed Claude Code against the pin', () => {
  const loaded = { pin: parsePin(GOOD), source: 'shipped' as const };
  const at = (installed: string | null, now = Date.UTC(2026, 10, 2)) => compatOf(installed, now, loaded);

  it('tested, newer, older and unknown', () => {
    expect(at('2.1.316 (Claude Code)')).toMatchObject({ state: 'tested', installed: '2.1.316', tested: '2.1.316', testedOn: '2026-11-01' });
    expect(at('2.1.317').state).toBe('newer');
    expect(at('2.2.0').state).toBe('newer');
    expect(at('2.1.200').state).toBe('older');
    expect(at(null)).toMatchObject({ state: 'unknown', installed: null });
    expect(at('garbage').state).toBe('unknown');
  });

  it('the pin goes stale the day after its date, at home; a clean install has no such date (it follows the stable channel)', () => {
    expect(at('2.1.316', Date.UTC(2026, 11, 15, 23, 0)).expired).toBe(false);
    expect(at('2.1.316', Date.UTC(2026, 11, 16, 0, 0, 1)).expired).toBe(true);
    const back = setEditionForTests('clean');
    try { expect(at('2.1.316', Date.UTC(2027, 5, 1)).expired).toBe(false); } finally { back(); }
  });
});
