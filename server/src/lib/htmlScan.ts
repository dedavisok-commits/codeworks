/**
 * A single-pass HTML scanner for untrusted pages (the Artifacts window: lib/artifactAssemble.ts and the page title in
 * services/artifacts.ts). It follows the main states of the HTML tokenizer closely enough to find start tags, their
 * attributes and the content of raw-text elements the way a browser would, and it never backs up: every character is
 * looked at a bounded number of times, so its time is linear in the page's length whatever the page holds (regular
 * expressions over tag soup can take minutes on a crafted page and block the server's one thread).
 *
 * Followed: text; `<` + letter starts a tag (its name runs to whitespace, `/` or `>`); attributes with double-quoted,
 * single-quoted and unquoted values (a quote that never closes runs to the end of the page, and a tag the page ends
 * inside is dropped, as in browsers); a repeated attribute name in one tag is dropped (the first stands); end tags
 * (their attributes are read and ignored); comments `<!--` … `-->` or `--!>`, including `<!-->` and `<!--->`; `<!…>`,
 * `<?…>` and `</` + non-letter as bogus comments to the next `>`; and raw-text elements whose content is not markup
 * (script, style, textarea, title, xmp, iframe, noembed, noframes, noscript run to their own end tag; plaintext to
 * the end of the page). Not followed: the tree builder (foreign content such as <svg><style> is treated like HTML) and
 * the script data escape states (`<!--` inside a script).
 */

export interface HtmlAttr {
  /** The name in lower case. */
  name: string;
  /** Where the value is in the page: [valueStart, valueEnd), without its quotes. */
  valueStart: number;
  valueEnd: number;
  /** '"' or "'" for a quoted value, '' for an unquoted one. */
  quote: '"' | "'" | '';
}

export interface HtmlScanOptions {
  /** The attribute names (lower case) to report on start tags; the rest are read past. */
  attrs?: ReadonlySet<string>;
  /**
   * A start tag that ended with '>': its name in lower case ('' when longer than 32 characters), where it is, and the
   * wanted attributes that have a value, in page order. Return false to stop the scan.
   */
  onTag?(name: string, start: number, end: number, attrs: HtmlAttr[]): boolean | void;
  /** The content of a raw-text element, [start, end). Return false to stop the scan. */
  onRawText?(name: string, start: number, end: number): boolean | void;
}

const RAW_TEXT = new Set(['script', 'style', 'textarea', 'title', 'xmp', 'iframe', 'noembed', 'noframes', 'noscript']);
const MAX_NAME = 32;

// Character codes
const GT = 62, SLASH = 47, BANG = 33, QMARK = 63, EQ = 61, DQ = 34, SQ = 39, DASH = 45;
const isWs = (c: number) => c === 32 || c === 9 || c === 10 || c === 12 || c === 13;
const isAlpha = (c: number) => (c >= 65 && c <= 90) || (c >= 97 && c <= 122);

/** Scan `html` once, calling the handlers in page order. */
export function scanHtml(html: string, opt: HtmlScanOptions): void {
  const len = html.length;
  const wanted = opt.attrs;
  let maxWanted = 0;
  if (wanted) for (const n of wanted) maxWanted = Math.max(maxWanted, n.length);
  let i = 0;

  while (i < len) {
    const lt = html.indexOf('<', i);
    if (lt < 0) return;
    i = lt + 1;
    if (i >= len) return;
    const c = html.charCodeAt(i);

    if (c === BANG) {
      if (html.startsWith('--', i + 1)) {
        // Comment: <!-- ... --> or --!>; <!--> and <!---> end at once.
        let j = i + 3;
        if (html.charCodeAt(j) === GT) { i = j + 1; continue; }
        if (html.charCodeAt(j) === DASH && html.charCodeAt(j + 1) === GT) { i = j + 2; continue; }
        let end = -1;
        while (j < len) {
          const d = html.indexOf('--', j);
          if (d < 0) break;
          const n = html.charCodeAt(d + 2);
          if (n === GT) { end = d + 3; break; }
          if (n === BANG && html.charCodeAt(d + 3) === GT) { end = d + 4; break; }
          j = d + 1;
        }
        if (end < 0) return; // runs to the end of the page
        i = end;
        continue;
      }
      // <!doctype ...>, <![CDATA[ ... and other bogus comments: to the next '>'.
      const gt = html.indexOf('>', i);
      if (gt < 0) return;
      i = gt + 1;
      continue;
    }
    if (c === QMARK) {
      const gt = html.indexOf('>', i);
      if (gt < 0) return;
      i = gt + 1;
      continue;
    }
    if (c === SLASH) {
      const n = html.charCodeAt(i + 1);
      if (i + 1 >= len) return; // '</' at the end is text
      if (n === GT) { i += 2; continue; } // '</>' is dropped
      if (!isAlpha(n)) {
        const gt = html.indexOf('>', i);
        if (gt < 0) return;
        i = gt + 1;
        continue;
      }
      // An end tag: its name and attributes are read the same way and ignored.
      const r = readTag(html, i + 1, null, 0);
      if (r.end < 0) return;
      i = r.end;
      continue;
    }
    if (!isAlpha(c)) continue; // '<' as text

    // A start tag.
    const start = lt;
    const r = readTag(html, i, wanted ?? null, maxWanted);
    if (r.end < 0) return; // the page ends inside the tag: it is dropped
    i = r.end;
    if (opt.onTag && opt.onTag(r.name, start, r.end, r.attrs) === false) return;

    if (r.name === 'plaintext') {
      if (opt.onRawText) opt.onRawText(r.name, i, len);
      return;
    }
    if (RAW_TEXT.has(r.name)) {
      const close = rawTextEnd(html, i, r.name);
      if (opt.onRawText && opt.onRawText(r.name, i, close) === false) return;
      i = close; // the end tag itself is read as an end tag by the loop
    }
  }
}

/**
 * A tag from its name's first character: its name (lower case, '' when over 32 characters), the wanted attributes, and
 * the index just past its '>' (-1 when the page ends first).
 */
function readTag(html: string, from: number, wanted: ReadonlySet<string> | null, maxWanted: number): { name: string; attrs: HtmlAttr[]; end: number } {
  const len = html.length;
  let j = from;
  while (j < len) {
    const c = html.charCodeAt(j);
    if (isWs(c) || c === SLASH || c === GT) break;
    j++;
  }
  const name = j - from <= MAX_NAME ? html.slice(from, j).toLowerCase() : '';
  const attrs: HtmlAttr[] = [];
  let seen: string[] | null = null; // wanted names met in this tag, valued or not (the first one stands)

  for (;;) {
    // Before an attribute name: whitespace and '/' are passed over.
    while (j < len) {
      const c = html.charCodeAt(j);
      if (!isWs(c) && c !== SLASH) break;
      j++;
    }
    if (j >= len) return { name, attrs, end: -1 };
    if (html.charCodeAt(j) === GT) return { name, attrs, end: j + 1 };

    // The attribute name: its first character may be anything ('=' included); then up to whitespace, '/', '>' or '='.
    const ns = j++;
    while (j < len) {
      const c = html.charCodeAt(j);
      if (isWs(c) || c === SLASH || c === GT || c === EQ) break;
      j++;
    }
    const ne = j;
    // After the name: whitespace, then '=' gives a value; anything else starts the next attribute.
    while (j < len && isWs(html.charCodeAt(j))) j++;
    let vs = -1, ve = -1;
    let quote: HtmlAttr['quote'] = '';
    if (j < len && html.charCodeAt(j) === EQ) {
      j++;
      while (j < len && isWs(html.charCodeAt(j))) j++;
      if (j >= len) return { name, attrs, end: -1 };
      const q = html.charCodeAt(j);
      if (q === DQ || q === SQ) {
        const close = html.indexOf(q === DQ ? '"' : "'", j + 1);
        if (close < 0) return { name, attrs, end: -1 }; // an unterminated quote runs to the end
        vs = j + 1; ve = close; quote = q === DQ ? '"' : "'";
        j = close + 1;
      } else if (q !== GT) {
        vs = j;
        while (j < len) {
          const c = html.charCodeAt(j);
          if (isWs(c) || c === GT) break;
          j++;
        }
        ve = j;
      } // '=' then '>': the value is missing and the tag ends next round
    }

    if (wanted && ne - ns <= maxWanted) {
      const an = html.slice(ns, ne).toLowerCase();
      if (wanted.has(an)) {
        if (!seen) seen = [];
        if (!seen.includes(an)) {
          seen.push(an);
          if (vs >= 0) attrs.push({ name: an, valueStart: vs, valueEnd: ve, quote });
        }
      }
    }
  }
}

/** Where a raw-text element's content ends: at its own end tag (`</name` + whitespace, '/' or '>'), else the page's end. */
function rawTextEnd(html: string, from: number, name: string): number {
  const len = html.length;
  let p = from;
  for (;;) {
    const k = html.indexOf('</', p);
    if (k < 0) return len;
    const after = k + 2 + name.length;
    if (after <= len && html.slice(k + 2, after).toLowerCase() === name) {
      if (after === len) return len; // '</title' at the very end: the tag never closes, the text runs to the end
      const c = html.charCodeAt(after);
      if (isWs(c) || c === SLASH || c === GT) return k;
    }
    p = k + 2;
  }
}
