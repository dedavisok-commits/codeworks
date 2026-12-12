import { describe, expect, it } from 'vitest';
import { isCodeworksPage } from '../src/services/errorInbox.js';

// The Browser window blocks CodeWorks's own ports on purpose; the error inbox must not report those 403s.
describe('isCodeworksPage', () => {
  it('CodeWorks ports are skipped', () => {
    for (const u of ['http://127.0.0.1:7600/api/health', 'https://serverhost:7443/', 'https://localhost:7444/x', 'http://127.0.0.1:7699/'])
      expect(isCodeworksPage(new URL(u))).toBe(true);
  });
  it('real local sites are still reported', () => {
    for (const u of ['http://127.0.0.1:5173/', 'https://buildbox.tail0000.ts.net/notes/dashboard/', 'http://localhost/'])
      expect(isCodeworksPage(new URL(u))).toBe(false);
  });
});
