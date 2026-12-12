import { redact } from '../services/stepDetail.js';

/**
 * Text that leaves CodeWorks for a file, a journal, a packet or a browser is masked FIRST and cut AFTER, never the other way
 * round: a key cut in half no longer looks like a key to the masker, and the half that is left goes out. `redactThenCut` is the
 * one place that does it, for every feature (the feature contract, section 10: features never cut text before redacting it).
 *
 *   1. `pre` runs first (for example, stripping query strings from web addresses).
 *   2. A very long text is first cut at the end of a whole line (about `max * 4` characters in; the half line is dropped whole),
 *      so masking stays cheap; `redact` hides any single line over 1000 characters by itself.
 *   3. `redact` masks line by line.
 *   4. The masked text is cut to `max` on a line boundary. A line that is alone and longer than `max` is dropped whole
 *      (`lineCut: 'drop'`, the default) or cut inside, which is safe now that it is masked (`lineCut: 'ellipsis'`).
 *   5. The result is redacted once more: if that changes it, `stillSecret` is true and the result is the masked-again text.
 */
export interface RedactCutOptions {
  /** Runs on the text before it is masked. */
  pre?: (text: string) => string;
  /** What says that something was left out: on a line of its own after the kept lines ('drop'), or on the end of the last line ('ellipsis'). Default '…'. */
  mark?: string;
  lineCut?: 'drop' | 'ellipsis';
  /** The most of the text masked in one go (default four times `max`). */
  bound?: number;
}

export interface RedactCutResult {
  text: string;
  /** Something was left out (a very long text, or lines that did not fit). */
  cut: boolean;
  /** After masking and cutting, the text still changes when masked again: it still holds something that looks secret. */
  stillSecret: boolean;
  /** A whole line was hidden because it looked like a key or password (not just a value inside it masked). */
  hiddenLine: boolean;
}

export function redactThenCut(text: string, max: number, opts: RedactCutOptions = {}): RedactCutResult {
  const mark = opts.mark ?? '…';
  const lineCut = opts.lineCut ?? 'drop';
  const bound = Math.max(max, opts.bound ?? max * 4);
  let t = opts.pre ? opts.pre(text) : text;
  let cut = false;
  if (t.length > bound) {
    const i = t.lastIndexOf('\n', bound);
    t = i > 0 ? t.slice(0, i) : '';
    cut = true;
  }
  const masked = redact(t).trim();
  const hiddenLine = /^\[hidden: /m.test(masked) && !/^\[hidden: /m.test(t);
  let body = masked;
  if (masked.length > max) {
    cut = true;
    const out: string[] = [];
    let used = 0;
    for (const l of masked.split('\n')) {
      if (used + l.length + 1 > max) break;
      out.push(l);
      used += l.length + 1;
    }
    body = out.join('\n');
    if (!out.length && lineCut === 'ellipsis') { body = masked.split('\n')[0].slice(0, Math.max(0, max - mark.length)).trimEnd(); }
  }
  let result = body;
  if (cut) result = lineCut === 'ellipsis' ? `${body}${mark}` : `${body}${body ? '\n' : ''}${mark}`;
  const again = redact(result);
  return again === result ? { text: result, cut, stillSecret: false, hiddenLine } : { text: again, cut, stillSecret: true, hiddenLine };
}
