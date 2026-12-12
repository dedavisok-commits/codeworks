import { looksSecret } from '../../lib/secretish.js';
import { keyHit, plain, tooBigToCheck } from '../../lib/secretLine.js';

/**
 * Key ring: the check that keeps a key's value off a card. `cardHit` (broad): a card's fields one by one and
 * word by word through looksSecret (lib/secretish.ts, which also catches a bare password), then the fields together
 * through keyHit (lib/secretLine.ts; as written, and run together, so a value split over two fields is caught). Every
 * field is checked as `plain` (NFKC, no invisible characters), and kept that way. Over-hiding is accepted on a card: a
 * field is a few words, and an odd one can be reworded. Returns null when nothing trips, else what tripped (never the
 * text itself). The always-on checks for a console job's own text are in lib/secretLine.ts.
 */

/** The broad check for a card's fields (see the top of the file). */
export function cardHit(fields: readonly string[]): string | null {
  // Too big to check is refused before any regex runs (each field is short once cleaned; this is for what was sent).
  for (const f of fields) { const big = tooBigToCheck(f); if (big) return big; }
  const texts = fields.map(plain).filter(Boolean);
  for (const t of texts) {
    if (looksSecret(t)) return keyHit(t) ?? 'something that reads like a key or a password';
    // Each different word of 8 or more characters (a password or a piece of a key is at least that long).
    for (const w of new Set(t.split(/\s+/))) if (w.length >= 8 && looksSecret(w)) return keyHit(w) ?? 'a word that reads like a password';
  }
  return keyHit(texts.join(' ')) ?? keyHit(texts.join(''));
}
