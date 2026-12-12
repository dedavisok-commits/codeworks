/**
 * Small text helpers the diagram model shares: lines with their exact
 * offsets, the preamble rules (front matter, directives, comments), label encoding, and a patch that applies several
 * replacements to the original text at once so every byte it doesn't touch stays as it was.
 */

/** A range of the text, by offset: start included, end not. */
export interface Span { start: number; end: number }

/** One line of the text. `end` stops before the line break; `next` is where the next line starts. */
export interface SrcLine { no: number; start: number; end: number; next: number; text: string; hasEol: boolean }

/** The text's lines with their offsets. A file ending in a line break has no empty last line. */
export function splitLines(text: string): SrcLine[] {
  const out: SrcLine[] = [];
  let pos = 0;
  let no = 1;
  while (pos < text.length) {
    const nl = text.indexOf('\n', pos);
    const stop = nl === -1 ? text.length : nl;
    const end = stop > pos && text[stop - 1] === '\r' ? stop - 1 : stop;
    out.push({ no, start: pos, end, next: nl === -1 ? text.length : nl + 1, text: text.slice(pos, end), hasEol: nl !== -1 });
    pos = nl === -1 ? text.length : nl + 1;
    no++;
  }
  return out;
}

/** The line break the file uses (Windows files keep theirs). */
export function eolOf(text: string): string {
  return text.includes('\r\n') ? '\r\n' : '\n';
}

/** A line's leading spaces and tabs. */
export function indentOf(line: SrcLine): string {
  return /^[ \t]*/.exec(line.text)![0];
}

/** What a line is before the diagram's own statements are read. */
export type LineRole = 'blank' | 'comment' | 'directive' | 'frontmatter' | 'content';

/**
 * Marks each line: the `---` front-matter block at the very top, `%%{...}%%` directives (over several lines too),
 * `%%` comments and blank lines. Everything else is content.
 */
export function lineRoles(lines: SrcLine[]): LineRole[] {
  const roles: LineRole[] = [];
  let i = 0;
  if (lines.length && lines[0].text.trim() === '---') {
    let close = -1;
    for (let j = 1; j < lines.length; j++) if (lines[j].text.trim() === '---') { close = j; break; }
    // An unclosed block is not front matter: Mermaid would fail on it, and the editor reads it as content.
    if (close !== -1) for (; i <= close; i++) roles.push('frontmatter');
  }
  for (; i < lines.length; i++) {
    const t = lines[i].text.trim();
    if (t === '') roles.push('blank');
    else if (t.startsWith('%%{')) {
      roles.push('directive');
      if (!t.includes('}%%')) {
        while (i + 1 < lines.length && !lines[i + 1].text.includes('}%%')) { i++; roles.push('directive'); }
        if (i + 1 < lines.length) { i++; roles.push('directive'); }
      }
    } else if (t.startsWith('%%')) roles.push('comment');
    else roles.push('content');
  }
  return roles;
}

const ENTITIES: Record<string, string> = { quot: '"', amp: '&', lt: '<', gt: '>', nbsp: ' ', apos: "'" };

/** Mermaid's `#quot;` style entities (named and numeric) turned back into characters. */
export function decodeEntities(s: string): string {
  return s.replace(/#([a-zA-Z]+|\d+|x[0-9a-fA-F]+);/g, (all, name: string) => {
    const code = /^\d+$/.test(name) ? Number(name) : /^x[0-9a-fA-F]+$/.test(name) ? parseInt(name.slice(1), 16) : -1;
    if (code >= 0) return code <= 0x10ffff ? String.fromCodePoint(code) : all;
    return ENTITIES[name] ?? all;
  });
}

/** Characters a label may use without quotes (anything else is written quoted). */
const SAFE_LABEL = /^[\p{L}\p{N}_ ,.'!?:]+$/u;

/** True when a label can be written as is, without quotes. */
export function isSafeLabel(label: string): boolean {
  return SAFE_LABEL.test(label) && label.trim() === label && !label.includes('  ');
}

/**
 * A label in quotes: `"` becomes `#quot;`, line breaks become `<br>` so it stays on one line. A `#` that would read as an
 * entity and a leading backtick (which would read as a markdown string) are escaped, so the label comes back as typed.
 */
export function quoteLabel(label: string): string {
  const body = label.replace(/\r?\n/g, '<br>').replace(/#(?=[a-zA-Z0-9]+;)/g, '#35;').replace(/"/g, '#quot;').replace(/^`/, '#96;');
  return `"${body}"`;
}

/** A label as a flowchart writes it: as is when that's safe, otherwise quoted. An empty label becomes `" "`. */
export function writeLabel(label: string): string {
  if (label === '') return '" "';
  return isSafeLabel(label) ? label : quoteLabel(label);
}

/** Several replacements of the original text, applied together. Inserts at the same place keep the order they were added. */
export class Patch {
  private reps: { start: number; end: number; text: string; seq: number }[] = [];

  replace(start: number, end: number, text: string): void {
    this.reps.push({ start, end, text, seq: this.reps.length });
  }

  insert(at: number, text: string): void {
    this.replace(at, at, text);
  }

  get empty(): boolean {
    return this.reps.length === 0;
  }

  apply(src: string): string {
    const reps = [...this.reps].sort((a, b) => a.start - b.start || a.end - b.end || a.seq - b.seq);
    for (let i = 1; i < reps.length; i++) {
      // Two replacements over the same characters would garble the text: refuse instead.
      if (reps[i].start < reps[i - 1].end) throw new Error('The editor tried to change the same part of the file twice; nothing was changed');
    }
    let out = '';
    let pos = 0;
    for (const r of reps) {
      out += src.slice(pos, r.start) + r.text;
      pos = r.end;
    }
    return out + src.slice(pos);
  }
}
