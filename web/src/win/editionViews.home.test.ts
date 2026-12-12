import { describe, it, expect } from 'vitest';
import { VIEW_KINDS_AZ, viewInfo } from './workbook';
import { viewInEdition } from './editionViews';

// The home edition (the default test build) keeps every window kind, exactly as before.
describe('home edition: window kinds', () => {
  it('the Add window list holds the test phone and Android windows', () => {
    for (const k of ['phone', 'logcat', 'builds']) expect(VIEW_KINDS_AZ).toContain(k);
    expect(viewInEdition('phone')).toBe(true);
    expect(viewInfo('phone').label).toBe('Phone');
    expect(viewInfo('builds').label).toBe('Android builds');
  });
});
