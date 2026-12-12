import { describe, it, expect } from 'vitest';
import { modeSwitchBlock } from '../src/lib/modeRules.js';

describe('mode switch rules', () => {
  it('idle: anything the session offers', () => {
    for (const t of ['manual', 'acceptEdits', 'plan', 'auto']) expect(modeSwitchBlock({ target: t, current: 'auto', working: false, bypassAvailable: false })).toBeNull();
    expect(modeSwitchBlock({ target: 'bypassPermissions', current: 'auto', working: false, bypassAvailable: true })).toBeNull();
  });
  it('Bypass needs to have been allowed at launch', () => {
    expect(modeSwitchBlock({ target: 'bypassPermissions', current: 'auto', working: false, bypassAvailable: false })).toMatch(/started without Bypass/);
  });
  it('working: only the most permissive mode (nothing riskier on the way)', () => {
    expect(modeSwitchBlock({ target: 'bypassPermissions', current: 'auto', working: true, bypassAvailable: true })).toBeNull();
    expect(modeSwitchBlock({ target: 'auto', current: 'manual', working: true, bypassAvailable: false })).toBeNull();
    expect(modeSwitchBlock({ target: 'auto', current: 'manual', working: true, bypassAvailable: true })).toMatch(/idle/);
    expect(modeSwitchBlock({ target: 'manual', current: 'auto', working: true, bypassAvailable: false })).toMatch(/idle/);
    expect(modeSwitchBlock({ target: 'plan', current: 'manual', working: true, bypassAvailable: false })).toMatch(/idle/);
  });
});
