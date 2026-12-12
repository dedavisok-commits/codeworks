/**
 * Reads a Mermaid file into the diagram model. parseDiagram gives the
 * Diagram the window draws; analyze also keeps where every statement, node occurrence, label and link token sits in the
 * text, so model/edit.ts can change only what an edit needs and leave every other byte as it was.
 *
 * What each kind understands is listed in the contract; anything else in a canvas kind makes the file not editable
 * (the canvas shows the picture and the text only), with `why` naming the first such line.
 */
import type { ArrowStyle, DEdge, DGroup, DNode, Diagram, DiagramKind, Direction, ErAttribute, ErEnd, NodeShape } from './types';
import { STATE_END, STATE_START } from './types';
import { decodeEntities, eolOf, lineRoles, splitLines, type LineRole, type Span, type SrcLine } from './text';
import { detectKind, isScreenFlowMarker, kindOfHeader } from './detect';

// ---------------------------------------------------------------------------------------------------------------------
// The analysis: the Diagram plus where everything is.

/** What every statement has: its text range, its first and last line, and whether it is at the top level. */
export interface StmtBase { span: Span; line: SrcLine; last: SrcLine; top: boolean }

/** A flowchart node's bracket form: the whole bracket (opener to closer) and the text inside it. */
export interface VShape { shape: NodeShape; span: Span; raw: Span; label: string; open: string; close: string }

/** One mention of a node in a flowchart statement: `A`, `A[label]`, `A(label):::cls`. */
export interface FVertex { id: string; span: Span; idSpan: Span; shape?: VShape; cls?: Span; stmt: FNodes; subs: SubInfo[] }

/** `A & B[x]`: one side of a link (or the whole of a statement without links). */
export interface FGroup { vertices: FVertex[]; span: Span }

/** One link token in a flowchart statement, with its label (`-->`, `-->|yes|`, `-- yes -->`). */
export interface FLink {
  span: Span;
  form: 'plain' | 'pipe' | 'inline';
  /** The token as one plain link would write it (`-- yes -->` gives `-->`, `-. no .->` gives `-.->`). */
  token: string;
  arrow: ArrowStyle;
  label: string;
  /** plain and pipe: the token itself. */
  tok?: Span;
  /** pipe: the space between token and `|`, and the text between the pipes (quotes included). */
  gap?: string;
  raw?: Span;
  /** inline: the opening and closing tokens. raw is the text between them, trimmed. */
  open?: Span;
  close?: Span;
}

/** A link between two nodes as Mermaid counts it: one per start and end of a `&` group. */
export interface FEdge { edge: DEdge; index: number; stmt: FNodes; k: number; from: FVertex; to: FVertex }

export interface SubInfo { id: string; label: string; line: SrcLine; parent?: SubInfo; mentioned: Set<string>; given?: string }

export type FlowStmt =
  | (StmtBase & { t: 'header'; dir?: Span })
  | (StmtBase & { t: 'subgraph'; sub: SubInfo })
  | (StmtBase & { t: 'end' })
  | FNodes
  | (StmtBase & { t: 'style' | 'click'; target: string })
  | (StmtBase & { t: 'class'; ids: string[]; list: Span })
  | (StmtBase & { t: 'linkStyle'; nums: number[] | null; list: Span })
  | (StmtBase & { t: 'keep' });

export interface FNodes extends StmtBase { t: 'nodes'; groups: FGroup[]; links: FLink[]; edges: FEdge[] }

export type StateStmt =
  | (StmtBase & { t: 'header' })
  | (StmtBase & { t: 'direction'; dir: Span })
  | (StmtBase & { t: 'trans'; from: string; to: string; fromSpan: Span; toSpan: Span; label?: Span; colon?: number; edge?: DEdge })
  | (StmtBase & { t: 'name'; id: string; name: Span })
  | (StmtBase & { t: 'kind'; id: string; kind: Span; shape: 'choice' | 'fork' | 'join' })
  | (StmtBase & { t: 'decl'; id: string })
  | (StmtBase & { t: 'desc'; id: string; desc: Span })
  | (StmtBase & { t: 'note'; id: string })
  | (StmtBase & { t: 'class'; ids: string[]; list: Span })
  | (StmtBase & { t: 'style'; target: string })
  | (StmtBase & { t: 'keep' });

export type ErStmt =
  | (StmtBase & { t: 'header' })
  | (StmtBase & { t: 'direction'; dir: Span })
  | (StmtBase & { t: 'rel'; a: string; b: string; aSpan: Span; bSpan: Span; card: Span; label: Span; edge?: DEdge })
  | (StmtBase & { t: 'block'; id: string; idSpan: Span; attrs: SrcLine[]; oneLine: boolean })
  | (StmtBase & { t: 'bare'; id: string; idSpan: Span })
  | (StmtBase & { t: 'class'; ids: string[]; list: Span })
  | (StmtBase & { t: 'style'; target: string })
  | (StmtBase & { t: 'keep' });

export type AnyStmt = FlowStmt | StateStmt | ErStmt;

export interface Unknown { line: number; why: string }

export interface Analysis {
  text: string;
  eol: string;
  lines: SrcLine[];
  roles: LineRole[];
  kind: DiagramKind;
  diagram: Diagram;
  /** Statements in file order (empty for sequence and other kinds). */
  stmts: AnyStmt[];
  /** Single-line statements by line number, in line order (to rewrite lines that hold several). */
  byLine: Map<number, AnyStmt[]>;
  header?: AnyStmt;
  /** Flowcharts: every node mention, by id, in file order; every link in Mermaid's order. */
  occ: Map<string, FVertex[]>;
  fedges: FEdge[];
  subs: SubInfo[];
}

// ---------------------------------------------------------------------------------------------------------------------
// Shared bits.

const DIRS = new Set(['TB', 'TD', 'BT', 'LR', 'RL']);
const ARROWS: Record<string, ArrowStyle> = {
  '-->': 'arrow', '---': 'line', '-.->': 'dotted', '-.-': 'dottedLine', '==>': 'thick', '===': 'thickLine', '~~~': 'invisible',
};

/** The arrow style a plain link token names (`other` for the ones the menu can't pick). */
export function arrowOf(token: string): ArrowStyle {
  return ARROWS[token] ?? 'other';
}

function quoteSnippet(s: string): string {
  const t = s.trim();
  return t.length > 60 ? t.slice(0, 57) + '...' : t;
}

function lineWhy(line: SrcLine, reason: string): string {
  return `Line ${line.no} ("${quoteSnippet(line.text)}") ${reason}`;
}

function span(start: number, end: number): Span {
  return { start, end };
}

/** The indices of a regexp group (match made with the `d` flag), moved by `base`. */
function g(m: RegExpExecArray, n: number, base: number): Span {
  const ix = m.indices![n]!;
  return span(base + ix[0], base + ix[1]);
}

/** How many characters come before a line's statement: its indentation, and a byte-order mark on a Windows file's first line. */
function leadOf(line: SrcLine): number {
  return /^[ \t\uFEFF]*/.exec(line.text)![0].length;
}

/** A line's text with its indentation and one trailing `;` taken off, and where that text starts. */
function trimmed(line: SrcLine, dropSemi: boolean): { t: string; at: number } {
  const lead = leadOf(line);
  let t = line.text.slice(lead).replace(/[ \t]+$/, '');
  if (dropSemi && t.endsWith(';')) t = t.slice(0, -1).replace(/[ \t]+$/, '');
  return { t, at: line.start + lead };
}

function base(line: SrcLine, at: number, len: number, top = true): StmtBase {
  return { span: span(at, at + len), line, last: line, top };
}

function emptyDiagram(kind: DiagramKind, header: string, why: string): Diagram {
  return { kind, header, nodes: [], edges: [], groups: [], editable: false, why, unknownLines: [] };
}

function kindName(kind: DiagramKind): string {
  return kind === 'sequence' ? 'Sequence diagrams' : 'This kind of diagram';
}

// ---------------------------------------------------------------------------------------------------------------------

export function parseDiagram(text: string): Diagram {
  // Whatever a file holds, this answers: it runs while the window draws, and a throw there would take the Sessions tab down,
  // again on every reload, because the window reopens the same diagram.
  try { return analyze(text).diagram; } catch {
    return { kind: detectKind(text), header: '', nodes: [], edges: [], groups: [], editable: false, why: "Something in this file can't be read by the drag-and-drop editor", unknownLines: [] };
  }
}

export function analyze(text: string): Analysis {
  const lines = splitLines(text);
  const roles = lineRoles(lines);
  const a: Analysis = {
    text, eol: eolOf(text), lines, roles, kind: 'other', diagram: emptyDiagram('other', '', ''), stmts: [], byLine: new Map(),
    occ: new Map(), fedges: [], subs: [],
  };
  const first = roles.indexOf('content');
  if (first === -1) {
    a.diagram = emptyDiagram('other', '', 'This file has no diagram in it yet');
    return a;
  }
  const headerText = lines[first].text.trim();
  let kind = kindOfHeader(headerText);
  if (kind === 'flowchart') {
    const firstComment = roles.indexOf('comment');
    if (firstComment !== -1 && isScreenFlowMarker(lines[firstComment].text)) kind = 'screenflow';
  }
  a.kind = kind;
  if (kind === 'sequence' || kind === 'other') {
    const word = headerText.split(/[\s;]/)[0];
    a.diagram = emptyDiagram(kind, word, `${kindName(kind)} are edited as text, with the picture beside it`);
    if (kind === 'other') a.diagram.why = `This kind of diagram ("${quoteSnippet(word)}") is edited as text, with the picture beside it`;
    return a;
  }
  if (kind === 'state') parseState(a, first);
  else if (kind === 'er') parseEr(a, first);
  else parseFlow(a, first);
  for (const s of a.stmts) {
    if (s.line !== s.last) continue;
    const list = a.byLine.get(s.line.no) ?? [];
    list.push(s);
    a.byLine.set(s.line.no, list);
  }
  return a;
}

function finish(a: Analysis, d: Omit<Diagram, 'editable' | 'why' | 'unknownLines'>, unknown: Unknown[]): void {
  unknown.sort((x, y) => x.line - y.line);
  const lines = [...new Set(unknown.map((u) => u.line))];
  a.diagram = { ...d, editable: unknown.length === 0, unknownLines: lines };
  // Ids are keys of plain objects all through the window (positions, marks); `constructor` or `__proto__` would answer as
  // something they aren't. Mermaid takes them, so the file still draws and the text still edits.
  const odd = !unknown.length ? [...d.nodes, ...d.groups].find((n) => n.id in Object.prototype) : undefined;
  if (odd) a.diagram = { ...a.diagram, editable: false, why: `A box is called "${odd.id}", a name the drag-and-drop editor can't use. Rename it in the Text tab to edit it here.` };
  if (unknown.length) a.diagram.why = unknown[0].why + (lines.length > 1 ? ` (and ${lines.length - 1} more line${lines.length > 2 ? 's' : ''})` : '');
}

// ---------------------------------------------------------------------------------------------------------------------
// Flowcharts and screen flows.

const ID_RE = /[\p{L}\p{N}_](?:[\p{L}\p{N}_]|-(?=[\p{L}\p{N}_]))*/uy;
const CLASS_RE = /:::[\p{L}\p{N}_-]+/uy;

const SHAPES: { open: string; closes: [string, NodeShape][] }[] = [
  { open: '(((', closes: [[')))', 'doublecircle']] },
  { open: '((', closes: [['))', 'circle']] },
  { open: '([', closes: [['])', 'stadium']] },
  { open: '[[', closes: [[']]', 'subroutine']] },
  { open: '[(', closes: [[')]', 'cylinder']] },
  { open: '{{', closes: [['}}', 'hexagon']] },
  { open: '[/', closes: [['/]', 'parallelogram'], ['\\]', 'trapezoid']] },
  { open: '[\\', closes: [['\\]', 'parallelogramAlt'], ['/]', 'trapezoidAlt']] },
  { open: '>', closes: [[']', 'asymmetric']] },
  { open: '(', closes: [[')', 'round']] },
  { open: '[', closes: [[']', 'rect']] },
  { open: '{', closes: [['}', 'diamond']] },
];

/** The opener and closer each flowchart shape is written with. */
export const SHAPE_BRACKETS: Partial<Record<NodeShape, [string, string]>> = {};
for (const s of SHAPES) for (const [close, shape] of s.closes) SHAPE_BRACKETS[shape] = [s.open, close];

const FLOW_KEYWORD = /^(subgraph|classDef|class|style|linkStyle|click|accTitle|accDescr|direction)(?=$|[\s:{])/;

/** The keyword a statement starts with. `direction --> B` is a node that happens to be called direction, not the statement. */
function flowKeyword(t: string): string | undefined {
  const word = FLOW_KEYWORD.exec(t)?.[1];
  return word === 'direction' && !/^direction\s+(TB|TD|BT|LR|RL)$/.test(t) ? undefined : word;
}

/** A label as the box shows it: quotes, markdown-string backticks and `#quot;` style entities taken off. */
function labelOf(raw: string): string {
  let t = raw.trim();
  if (t.length >= 2 && t.startsWith('"') && t.endsWith('"')) {
    t = t.slice(1, -1);
    if (t.length >= 2 && t.startsWith('`') && t.endsWith('`')) t = t.slice(1, -1);
  }
  return decodeEntities(t);
}

class FlowScanner {
  p: number;
  constructor(private src: string, start: number, private e: number) { this.p = start; }

  ws(): void {
    while (this.p < this.e && (this.src[this.p] === ' ' || this.src[this.p] === '\t')) this.p++;
  }

  sticky(re: RegExp): string | null {
    re.lastIndex = this.p;
    const m = re.exec(this.src);
    if (!m || m.index !== this.p || this.p + m[0].length > this.e) return null;
    return m[0];
  }

  /** Throws a plain reason when the statement isn't a form the editor reads. */
  vertex(stmt: FNodes): FVertex {
    const id = this.sticky(ID_RE);
    if (!id) throw new Error('isn\'t a form the editor reads');
    const start = this.p;
    this.p += id.length;
    const v: FVertex = { id, span: span(start, this.p), idSpan: span(start, this.p), stmt, subs: [] };
    if (this.src.startsWith('@{', this.p)) throw new Error('uses Mermaid\'s newer shape syntax (@{ ... }), which the canvas can\'t edit yet');
    if (this.src.startsWith('@', this.p)) throw new Error('uses a link id (e1@-->), which the canvas can\'t edit yet');
    v.shape = this.shape();
    const cls = this.sticky(CLASS_RE);
    if (cls) {
      v.cls = span(this.p, this.p + cls.length);
      this.p += cls.length;
    }
    v.span = span(start, this.p);
    return v;
  }

  shape(): VShape | undefined {
    const src = this.src;
    for (const s of SHAPES) {
      if (!src.startsWith(s.open, this.p)) continue;
      const open = this.p;
      const inner = open + s.open.length;
      // Quoted text first: `A["Pay (card)"]`.
      if (src[inner] === '"') {
        const q = src.indexOf('"', inner + 1);
        if (q !== -1 && q < this.e) {
          for (const [close, shape] of s.closes) {
            if (src.startsWith(close, q + 1) && q + 1 + close.length <= this.e) {
              this.p = q + 1 + close.length;
              return { shape, span: span(open, this.p), raw: span(inner, q + 1), label: labelOf(src.slice(inner, q + 1)), open: s.open, close };
            }
          }
        }
      }
      let best = -1;
      let pick: [string, NodeShape] | undefined;
      for (const c of s.closes) {
        const at = src.indexOf(c[0], inner);
        if (at !== -1 && at + c[0].length <= this.e && (best === -1 || at < best)) { best = at; pick = c; }
      }
      if (!pick) throw new Error('has a box whose bracket is never closed');
      this.p = best + pick[0].length;
      return { shape: pick[1], span: span(open, this.p), raw: span(inner, best), label: labelOf(src.slice(inner, best)), open: s.open, close: pick[0] };
    }
    return undefined;
  }

  group(stmt: FNodes): FGroup {
    const vs = [this.vertex(stmt)];
    for (;;) {
      const save = this.p;
      this.ws();
      if (this.src[this.p] !== '&') { this.p = save; break; }
      this.p++;
      this.ws();
      vs.push(this.vertex(stmt));
    }
    return { vertices: vs, span: span(vs[0].span.start, vs[vs.length - 1].span.end) };
  }

  link(): FLink {
    const src = this.src;
    const start = this.p;
    let t: string | null;
    if ((t = this.sticky(/~~~+/y)) || (t = this.sticky(/[xo<]?==+[=xo>]/y)) || (t = this.sticky(/[xo<]?--+[-xo>]/y)) || (t = this.sticky(/[xo<]?-?\.+-[xo>]?/y))) {
      this.p += t.length;
      const tok = span(start, this.p);
      const save = this.p;
      this.ws();
      if (src[this.p] === '|') {
        const open = this.p;
        let close: number;
        if (src[open + 1] === '"') {
          const q = src.indexOf('"', open + 2);
          close = q !== -1 && src[q + 1] === '|' ? q + 1 : src.indexOf('|', open + 1);
        } else close = src.indexOf('|', open + 1);
        if (close === -1 || close >= this.e) throw new Error('has a link label whose | is never closed');
        this.p = close + 1;
        const raw = span(open + 1, close);
        return { span: span(start, this.p), form: 'pipe', token: t, arrow: arrowOf(t), label: labelOf(src.slice(raw.start, raw.end)), tok, gap: src.slice(tok.end, open), raw };
      }
      this.p = save;
      return { span: tok, form: 'plain', token: t, arrow: arrowOf(t), label: '', tok };
    }
    // `-- text -->`, `== text ==>`, `-. text .->`.
    const st = this.sticky(/[xo<]?(--|==|-\.)/y);
    if (!st) throw new Error('isn\'t a form the editor reads');
    const prefix = /^[xo<]/.test(st) ? st[0] : '';
    const kind = st.slice(prefix.length);
    this.p += st.length;
    const open = span(start, this.p);
    const endRe = kind === '--' ? /--+[-xo>]/g : kind === '==' ? /==+[=xo>]/g : /\.+-[xo>]?/g;
    this.ws();
    let from = this.p;
    if (src[this.p] === '"') {
      const q = src.indexOf('"', this.p + 1);
      if (q !== -1 && q < this.e) from = q + 1;
    }
    endRe.lastIndex = from;
    const m = endRe.exec(src);
    if (!m || m.index + m[0].length > this.e) throw new Error('has a link label that never ends with an arrow');
    let rawEnd = m.index;
    while (rawEnd > this.p && (src[rawEnd - 1] === ' ' || src[rawEnd - 1] === '\t')) rawEnd--;
    const raw = span(this.p, rawEnd);
    const close = span(m.index, m.index + m[0].length);
    this.p = close.end;
    const token = prefix + (kind === '-.' ? '-' + m[0] : m[0]);
    return { span: span(start, this.p), form: 'inline', token, arrow: arrowOf(token), label: labelOf(src.slice(raw.start, raw.end)), open, close, raw };
  }
}

/** Splits a line's text into `;`-separated statements (never inside quotes, brackets or pipes). */
function segments(src: string, from: number, to: number): { segs: Span[]; comment: boolean } {
  const segs: Span[] = [];
  let quote = false;
  let pipe = false;
  let depth = 0;
  let segStart = from;
  let comment = false;
  let i = from;
  for (; i < to; i++) {
    const c = src[i];
    if (quote) { if (c === '"') quote = false; continue; }
    if (c === '"') quote = true;
    else if (c === '[' || c === '(' || c === '{') depth++;
    else if (c === ']' || c === ')' || c === '}') depth = Math.max(0, depth - 1);
    else if (c === '|' && depth === 0) pipe = !pipe;
    else if (c === '%' && src[i + 1] === '%' && depth === 0 && !pipe) { comment = true; break; }
    else if (c === ';' && depth === 0 && !pipe) { segs.push(span(segStart, i)); segStart = i + 1; }
  }
  segs.push(span(segStart, i));
  const out: Span[] = [];
  for (const s of segs) {
    let a = s.start;
    let b = s.end;
    while (a < b && /\s/.test(src[a])) a++;
    while (b > a && /\s/.test(src[b - 1])) b--;
    if (b > a) out.push(span(a, b));
  }
  return { segs: out, comment };
}

function parseFlow(a: Analysis, first: number): void {
  const src = a.text;
  const unknown: Unknown[] = [];
  const stack: SubInfo[] = [];
  const closed: SubInfo[] = [];
  const groupOf = new Map<string, SubInfo>();
  let subCount = 0;
  let direction: Direction | undefined;
  let header = '';
  const bad = (line: SrcLine, why: string) => unknown.push({ line: line.no, why: lineWhy(line, why) });

  const nodeStmt = (line: SrcLine, s: Span): void => {
    const st: FNodes = { ...base(line, s.start, s.end - s.start, stack.length === 0), t: 'nodes', groups: [], links: [], edges: [] };
    const sc = new FlowScanner(src, s.start, s.end);
    try {
      for (;;) {
        st.groups.push(sc.group(st));
        sc.ws();
        if (sc.p >= s.end) break;
        st.links.push(sc.link());
        sc.ws();
      }
    } catch (e) {
      bad(line, (e as Error).message);
      return;
    }
    for (const gr of st.groups) {
      for (const v of gr.vertices) {
        v.subs = [...stack];
        for (const sub of stack) sub.mentioned.add(v.id);
        const list = a.occ.get(v.id) ?? [];
        list.push(v);
        a.occ.set(v.id, list);
      }
    }
    a.stmts.push(st);
  };

  for (let i = first; i < a.lines.length; i++) {
    const line = a.lines[i];
    if (a.roles[i] !== 'content') continue;
    const lead = leadOf(line);
    const at = line.start + lead;
    const t = line.text.slice(lead).replace(/\s+$/, '');
    if (i === first) {
      const m = /^(graph|flowchart)(?:[ \t]+([^\s;]+))?[ \t]*/d.exec(t)!;
      header = m[1];
      const hs: FlowStmt = { ...base(line, at, m[0].replace(/\s+$/, '').length), t: 'header' };
      if (m[2]) {
        const d = m[2];
        if (!DIRS.has(d)) { bad(line, 'uses a direction the editor doesn\'t know (use TB, TD, BT, LR or RL)'); continue; }
        direction = d as Direction;
        hs.dir = g(m, 2, at);
        hs.span.end = hs.dir.end;
        header = src.slice(at, hs.dir.end);
      }
      a.stmts.push(hs);
      a.header = hs;
      const rest = hs.span.end;
      if (rest < line.end) {
        const after = src.slice(rest, line.end).trim();
        if (after && !after.startsWith(';')) { bad(line, 'isn\'t a form the editor reads'); continue; }
        const { segs, comment } = segments(src, rest, line.end);
        if (comment) { bad(line, 'has a %% comment after a statement (put comments on their own line)'); continue; }
        for (const s of segs) nodeStmt(line, s);
      }
      continue;
    }
    const body = t.replace(/;$/, '');
    const word = flowKeyword(body);
    if (word || /^end;?$/.test(t)) {
      const b0 = base(line, at, body.length, stack.length === 0);
      if (!word) {
        const sub = stack.pop();
        if (!sub) { bad(line, 'closes a subgraph that was never opened'); continue; }
        sub.id = sub.given ?? `subGraph${subCount}`;
        subCount++;
        for (const id of sub.mentioned) if (!groupOf.has(id)) groupOf.set(id, sub);
        closed.push(sub);
        a.stmts.push({ ...b0, top: stack.length === 0, t: 'end' });
        continue;
      }
      if (word === 'subgraph') {
        const rest = body.slice(8).trim();
        const sub: SubInfo = { id: '', label: '', line, parent: stack[stack.length - 1], mentioned: new Set() };
        const m = /^([\p{L}\p{N}_-]+)\s*\[(.*)\]$/u.exec(rest);
        if (m) { sub.given = m[1]; sub.label = labelOf(m[2]); }
        else if (/^".*"$/.test(rest)) sub.label = labelOf(rest);
        else if (/^[\p{L}\p{N}_-]+$/u.test(rest)) { sub.given = rest; sub.label = rest; }
        else sub.label = labelOf(rest);
        a.stmts.push({ ...b0, t: 'subgraph', sub });
        stack.push(sub);
        continue;
      }
      if (word === 'accDescr' && /^accDescr\s*\{/.test(t) && !t.includes('}')) {
        let j = i + 1;
        while (j < a.lines.length && !a.lines[j].text.includes('}')) j++;
        if (j >= a.lines.length) { bad(line, 'opens an accDescr { block that never closes'); continue; }
        a.stmts.push({ span: span(at, a.lines[j].end), line, last: a.lines[j], top: stack.length === 0, t: 'keep' });
        i = j;
        continue;
      }
      if (word === 'style' || word === 'click') {
        const m = /^(?:style|click)\s+([^\s,]+)\s+\S/.exec(body);
        if (m) a.stmts.push({ ...b0, t: word, target: m[1] });
        else bad(line, 'isn\'t a form the editor reads');
        continue;
      }
      if (word === 'class') {
        const m = /^class\s+(\S+)\s+\S+$/d.exec(body);
        if (m) a.stmts.push({ ...b0, t: 'class', ids: m[1].split(','), list: g(m, 1, at) });
        else bad(line, 'isn\'t a form the editor reads');
        continue;
      }
      if (word === 'linkStyle') {
        const m = /^linkStyle\s+(default|\d+(?:\s*,\s*\d+)*)\s+\S/d.exec(body);
        if (m) a.stmts.push({ ...b0, t: 'linkStyle', nums: m[1] === 'default' ? null : m[1].split(',').map((n) => Number(n.trim())), list: g(m, 1, at) });
        else bad(line, 'isn\'t a form the editor reads');
        continue;
      }
      if (word === 'classDef' && !/^classDef\s+\S+\s+\S/.test(body)) { bad(line, 'isn\'t a form the editor reads'); continue; }
      a.stmts.push({ ...b0, t: 'keep' });
      continue;
    }
    const { segs, comment } = segments(src, at, line.end);
    if (comment) { bad(line, 'has a %% comment after a statement (put comments on their own line)'); continue; }
    for (const s of segs) {
      const st = src.slice(s.start, s.end);
      if (flowKeyword(st) || st === 'end') { bad(line, 'puts a subgraph, style or class statement after a ; (give it its own line)'); break; }
      nodeStmt(line, s);
    }
  }
  for (const sub of stack) bad(sub.line, 'opens a subgraph that never ends');

  // Node and link tables, in Mermaid's order.
  const nodes: DNode[] = [];
  const subIds = new Set(closed.map((s) => s.id));
  for (const [id, occs] of a.occ) {
    if (subIds.has(id)) {
      for (const v of occs) bad(v.stmt.line, `links to the subgraph "${id}" (links to a group can't be drawn on the canvas yet)`);
      continue;
    }
    const labelled = occs.filter((v) => v.shape);
    // Mermaid draws the last label it reads, so the model shows that one too; edits change every labelled mention.
    const last = labelled[labelled.length - 1];
    const n: DNode = last ? { id, label: last.shape!.label, shape: last.shape!.shape } : { id, label: id, bareId: true, shape: 'rect' };
    const sub = groupOf.get(id);
    if (sub) n.group = sub.id;
    nodes.push(n);
  }
  const edges: DEdge[] = [];
  const pairCount = new Map<string, number>();
  for (const st of a.stmts) {
    if (st.t !== 'nodes') continue;
    st.links.forEach((l, k) => {
      for (const from of st.groups[k].vertices) {
        for (const to of st.groups[k + 1].vertices) {
          const key = `${from.id}->${to.id}`;
          const n = pairCount.get(key) ?? 0;
          pairCount.set(key, n + 1);
          const edge: DEdge = { id: `${key}#${n}`, from: from.id, to: to.id, label: l.label, arrow: l.arrow, rawArrow: l.token };
          const fe: FEdge = { edge, index: edges.length, stmt: st, k, from, to };
          edges.push(edge);
          st.edges.push(fe);
          a.fedges.push(fe);
        }
      }
    });
  }
  a.subs = closed;
  const groups: DGroup[] = [];
  // Groups in file order (where each subgraph opens), each with the nodes Mermaid puts in it.
  for (const sub of [...closed].sort((x, y) => x.line.start - y.line.start)) {
    const gr: DGroup = { id: sub.id, label: sub.label, members: nodes.filter((n) => n.group === sub.id).map((n) => n.id) };
    if (sub.parent) gr.parent = sub.parent.id;
    groups.push(gr);
  }
  finish(a, { kind: a.kind, header, direction, nodes, edges, groups }, unknown);
}

// ---------------------------------------------------------------------------------------------------------------------
// State diagrams.

const SID = '[\\p{L}\\p{N}_]+';
const STATE_TRANS = new RegExp(`^(\\[\\*\\]|${SID})(\\s*)-->(\\s*)(\\[\\*\\]|${SID})(?:(\\s*):\\s*(.*?))?$`, 'du');
const STATE_NAME = new RegExp(`^state\\s+"([^"]*)"\\s+as\\s+(${SID})$`, 'du');
const STATE_KIND = new RegExp(`^state\\s+(${SID})\\s*(<<(choice|fork|join)>>)$`, 'du');
const STATE_DECL = new RegExp(`^state\\s+(${SID})$`, 'du');
const STATE_DESC = new RegExp(`^(${SID})\\s*:\\s*(.*)$`, 'du');
const STATE_BARE = new RegExp(`^(${SID})$`, 'du');
const STATE_NOTE1 = new RegExp(`^note\\s+(?:left|right)\\s+of\\s+(${SID})\\s*:`, 'u');
const STATE_NOTE = new RegExp(`^note\\s+(?:left|right)\\s+of\\s+(${SID})\\s*$`, 'u');
const STATE_WORDS = new Set(['state', 'note', 'direction', 'classDef', 'class', 'style', 'end', 'hide', 'scale', 'as']);

function parseState(a: Analysis, first: number): void {
  const unknown: Unknown[] = [];
  const bad = (line: SrcLine, why: string) => unknown.push({ line: line.no, why: lineWhy(line, why) });
  const order: string[] = [];
  const info = new Map<string, DNode>();
  const touch = (id: string, shape: NodeShape = 'state') => {
    let n = info.get(id);
    if (!n) {
      n = { id, label: id, bareId: true, shape };
      info.set(id, n);
      order.push(id);
    }
    return n;
  };
  const descs = new Map<string, string[]>();
  let direction: Direction | undefined;
  let header = '';
  const trans: (StateStmt & { t: 'trans' })[] = [];
  for (let i = first; i < a.lines.length; i++) {
    const line = a.lines[i];
    if (a.roles[i] !== 'content') continue;
    const { t, at } = trimmed(line, true);
    const b0 = base(line, at, t.length);
    if (i === first) {
      header = t.split(/\s/)[0];
      if (t !== header) { bad(line, 'isn\'t a form the editor reads'); continue; }
      a.header = { ...b0, t: 'header' };
      a.stmts.push(a.header);
      continue;
    }
    let m: RegExpExecArray | null;
    if ((m = STATE_TRANS.exec(t))) {
      const st: StateStmt & { t: 'trans' } = { ...b0, t: 'trans', from: m[1], to: m[4], fromSpan: g(m, 1, at), toSpan: g(m, 4, at) };
      if (m[6] !== undefined) { st.label = g(m, 6, at); st.colon = g(m, 5, at).start; }
      const from = m[1] === '[*]' ? STATE_START : m[1];
      const to = m[4] === '[*]' ? STATE_END : m[4];
      if (STATE_WORDS.has(from) || STATE_WORDS.has(to)) { bad(line, 'uses a word Mermaid keeps for itself as a state name'); continue; }
      touch(from, from === STATE_START ? 'start' : 'state');
      touch(to, to === STATE_END ? 'end' : 'state');
      a.stmts.push(st);
      trans.push(st);
    } else if ((m = STATE_NAME.exec(t))) {
      const n = touch(m[2]);
      n.label = decodeEntities(m[1]);
      n.bareId = false;
      a.stmts.push({ ...b0, t: 'name', id: m[2], name: g(m, 1, at) });
    } else if ((m = STATE_KIND.exec(t))) {
      touch(m[1]).shape = m[3] as NodeShape;
      a.stmts.push({ ...b0, t: 'kind', id: m[1], kind: g(m, 2, at), shape: m[3] as 'choice' | 'fork' | 'join' });
    } else if (/^state\s.*\{\s*$/.test(t) || t === '}') {
      bad(line, 'uses a composite state (a state with states inside it), which the canvas can\'t edit yet');
    } else if (t === '--') {
      bad(line, 'splits a state into parallel parts (--), which the canvas can\'t edit yet');
    } else if ((m = STATE_DECL.exec(t))) {
      touch(m[1]);
      a.stmts.push({ ...b0, t: 'decl', id: m[1] });
    } else if ((m = STATE_NOTE1.exec(t))) {
      a.stmts.push({ ...b0, t: 'note', id: m[1] });
    } else if ((m = STATE_NOTE.exec(t))) {
      let j = i + 1;
      while (j < a.lines.length && a.lines[j].text.trim() !== 'end note') j++;
      if (j >= a.lines.length) { bad(line, 'opens a note that never ends (end note)'); continue; }
      a.stmts.push({ span: span(at, a.lines[j].end), line, last: a.lines[j], top: true, t: 'note', id: m[1] });
      i = j;
    } else if ((m = /^direction\s+(\S+)$/d.exec(t))) {
      if (!DIRS.has(m[1])) { bad(line, 'uses a direction the editor doesn\'t know (use TB, TD, BT, LR or RL)'); continue; }
      direction = m[1] as Direction;
      a.stmts.push({ ...b0, t: 'direction', dir: g(m, 1, at) });
    } else if ((m = /^class\s+(\S+)\s+\S+$/d.exec(t))) {
      a.stmts.push({ ...b0, t: 'class', ids: m[1].split(','), list: g(m, 1, at) });
    } else if ((m = /^style\s+([^\s,]+)\s/.exec(t))) {
      a.stmts.push({ ...b0, t: 'style', target: m[1] });
    } else if (/^(classDef|accTitle|accDescr|hide empty description$)/.test(t)) {
      if (/^accDescr\s*\{/.test(t) && !t.includes('}')) {
        let j = i + 1;
        while (j < a.lines.length && !a.lines[j].text.includes('}')) j++;
        if (j >= a.lines.length) { bad(line, 'opens an accDescr { block that never closes'); continue; }
        a.stmts.push({ span: span(at, a.lines[j].end), line, last: a.lines[j], top: true, t: 'keep' });
        i = j;
        continue;
      }
      a.stmts.push({ ...b0, t: 'keep' });
    } else if ((m = STATE_DESC.exec(t)) && !STATE_WORDS.has(m[1])) {
      touch(m[1]);
      const list = descs.get(m[1]) ?? [];
      list.push(m[2]);
      descs.set(m[1], list);
      a.stmts.push({ ...b0, t: 'desc', id: m[1], desc: g(m, 2, at) });
    } else if ((m = STATE_BARE.exec(t)) && !STATE_WORDS.has(m[1])) {
      touch(m[1]);
      a.stmts.push({ ...b0, t: 'decl', id: m[1] });
    } else {
      bad(line, 'isn\'t a form the editor reads');
    }
  }
  for (const [id, list] of descs) info.get(id)!.description = list.join('\n');
  const edges: DEdge[] = [];
  const pairCount = new Map<string, number>();
  for (const st of trans) {
    const from = st.from === '[*]' ? STATE_START : st.from;
    const to = st.to === '[*]' ? STATE_END : st.to;
    const key = `${from}->${to}`;
    const n = pairCount.get(key) ?? 0;
    pairCount.set(key, n + 1);
    st.edge = { id: `${key}#${n}`, from, to, label: st.label ? a.text.slice(st.label.start, st.label.end) : '', arrow: 'arrow', rawArrow: '-->' };
    edges.push(st.edge);
  }
  const nodes = order.map((id) => info.get(id)!);
  for (const n of nodes) if (n.shape === 'start' || n.shape === 'end') { n.label = ''; n.bareId = true; }
  finish(a, { kind: 'state', header, direction, nodes, edges, groups: [] }, unknown);
}

// ---------------------------------------------------------------------------------------------------------------------
// Database layouts (erDiagram).

const EID = '[A-Za-z_][A-Za-z0-9_-]*';
const CARD = '\\|o|\\|\\||\\}o|\\}\\||o\\||o\\{|\\|\\{';
const ER_REL = new RegExp(`^(${EID})(\\s*)((?:${CARD})(?:--|\\.\\.)(?:${CARD}))(\\s*)(${EID})\\s*:\\s*("[^"]*"|[^"]*?)$`, 'd');
const ER_ATTR = /^([A-Za-z_][\w\-[\]()~,]*)\s+([A-Za-z_*][\w\-[\]()]*)(?:\s+((?:PK|FK|UK)(?:\s*,\s*(?:PK|FK|UK))*))?(?:\s+"([^"]*)")?$/;
const END_OF: Record<string, ErEnd> = {
  '||': 'exactlyOne', '|o': 'zeroOrOne', 'o|': 'zeroOrOne', '}o': 'zeroOrMore', 'o{': 'zeroOrMore', '}|': 'oneOrMore', '|{': 'oneOrMore',
};

/** One column line of a table (`string name PK "comment"`), or null when it isn't one. */
export function parseErAttribute(line: string): ErAttribute | null {
  const m = ER_ATTR.exec(line.trim());
  if (!m) return null;
  const at: ErAttribute = { type: m[1], name: m[2], keys: m[3] ? m[3].split(',').map((k) => k.trim()) : [] };
  if (m[4] !== undefined) at.comment = m[4];
  return at;
}

/** A relationship token's two ends (`||--o{`). */
export function erEnds(card: string): { fromEnd: ErEnd; toEnd: ErEnd; identifying: boolean } {
  return { fromEnd: END_OF[card.slice(0, 2)], toEnd: END_OF[card.slice(4, 6)], identifying: card.slice(2, 4) === '--' };
}

function parseEr(a: Analysis, first: number): void {
  const unknown: Unknown[] = [];
  const bad = (line: SrcLine, why: string) => unknown.push({ line: line.no, why: lineWhy(line, why) });
  const order: string[] = [];
  const info = new Map<string, DNode>();
  const touch = (id: string) => {
    let n = info.get(id);
    if (!n) {
      n = { id, label: id, bareId: true, shape: 'entity', attributes: [] };
      info.set(id, n);
      order.push(id);
    }
    return n;
  };
  let direction: Direction | undefined;
  let header = '';
  const rels: (ErStmt & { t: 'rel' })[] = [];
  for (let i = first; i < a.lines.length; i++) {
    const line = a.lines[i];
    if (a.roles[i] !== 'content') continue;
    const { t, at } = trimmed(line, false);
    const b0 = base(line, at, t.length);
    if (i === first) {
      header = t.split(/\s/)[0];
      if (t !== header) { bad(line, 'isn\'t a form the editor reads'); continue; }
      a.header = { ...b0, t: 'header' };
      a.stmts.push(a.header);
      continue;
    }
    let m: RegExpExecArray | null;
    if ((m = ER_REL.exec(t))) {
      if (m[6].trim() === '') { bad(line, 'has a relationship without a label (database links need one)'); continue; }
      const st: ErStmt & { t: 'rel' } = { ...b0, t: 'rel', a: m[1], b: m[5], aSpan: g(m, 1, at), bSpan: g(m, 5, at), card: g(m, 3, at), label: g(m, 6, at) };
      touch(m[1]);
      touch(m[5]);
      a.stmts.push(st);
      rels.push(st);
    } else if ((m = new RegExp(`^(${EID})\\s*\\{$`, 'd').exec(t))) {
      const id = m[1];
      const attrs: SrcLine[] = [];
      let j = i + 1;
      let ok = true;
      for (; j < a.lines.length; j++) {
        if (a.roles[j] !== 'content') continue;
        const tt = a.lines[j].text.trim();
        if (tt === '}') break;
        if (!parseErAttribute(tt)) { bad(a.lines[j], 'isn\'t a column the editor reads (type name, then PK, FK or UK, then a "comment")'); ok = false; continue; }
        attrs.push(a.lines[j]);
      }
      if (j >= a.lines.length) { bad(line, 'opens a table block that never closes with }'); break; }
      const n = touch(id);
      if (ok) for (const l of attrs) n.attributes!.push(parseErAttribute(l.text)!);
      a.stmts.push({ span: span(at, a.lines[j].end), line, last: a.lines[j], top: true, t: 'block', id, idSpan: g(m, 1, at), attrs, oneLine: false });
      i = j;
    } else if ((m = new RegExp(`^(${EID})\\s*\\{(.*)\\}$`, 'd').exec(t))) {
      const inner = m[2].trim();
      const attr = inner ? parseErAttribute(inner) : null;
      if (inner && !attr) { bad(line, 'puts several columns on one line (give each column its own line)'); continue; }
      const n = touch(m[1]);
      if (attr) n.attributes!.push(attr);
      a.stmts.push({ ...b0, t: 'block', id: m[1], idSpan: g(m, 1, at), attrs: [], oneLine: true });
    } else if ((m = new RegExp(`^(${EID})$`, 'd').exec(t)) && !['direction', 'style', 'class', 'classDef'].includes(m[1])) {
      touch(m[1]);
      a.stmts.push({ ...b0, t: 'bare', id: m[1], idSpan: g(m, 1, at) });
    } else if (new RegExp(`^${EID}\\s*\\[`).test(t)) {
      bad(line, 'gives a table a display name (an alias like A["Name"]), which the canvas can\'t edit yet');
    } else if (/\bto\b/.test(t) && /\b(one|zero|only|many|more)\b|\b[01]\+?\s/.test(t)) {
      bad(line, 'writes a relationship in words ("one or more"), which the canvas can\'t edit yet (use symbols like ||--o{)');
    } else if ((m = /^direction\s+(\S+)$/d.exec(t))) {
      if (!DIRS.has(m[1])) { bad(line, 'uses a direction the editor doesn\'t know (use TB, TD, BT, LR or RL)'); continue; }
      direction = m[1] as Direction;
      a.stmts.push({ ...b0, t: 'direction', dir: g(m, 1, at) });
    } else if ((m = /^class\s+(\S+)\s+\S+$/d.exec(t))) {
      a.stmts.push({ ...b0, t: 'class', ids: m[1].split(','), list: g(m, 1, at) });
    } else if ((m = /^style\s+([^\s,]+)\s/.exec(t))) {
      a.stmts.push({ ...b0, t: 'style', target: m[1] });
    } else if (/^(classDef|accTitle|accDescr)/.test(t)) {
      if (/^accDescr\s*\{/.test(t) && !t.includes('}')) {
        let j = i + 1;
        while (j < a.lines.length && !a.lines[j].text.includes('}')) j++;
        if (j >= a.lines.length) { bad(line, 'opens an accDescr { block that never closes'); continue; }
        a.stmts.push({ span: span(at, a.lines[j].end), line, last: a.lines[j], top: true, t: 'keep' });
        i = j;
        continue;
      }
      a.stmts.push({ ...b0, t: 'keep' });
    } else {
      bad(line, 'isn\'t a form the editor reads');
    }
  }
  const edges: DEdge[] = [];
  const pairCount = new Map<string, number>();
  for (const st of rels) {
    const key = `${st.a}->${st.b}`;
    const n = pairCount.get(key) ?? 0;
    pairCount.set(key, n + 1);
    const card = a.text.slice(st.card.start, st.card.end);
    const er = erEnds(card);
    const raw = a.text.slice(st.label.start, st.label.end);
    st.edge = { id: `${key}#${n}`, from: st.a, to: st.b, label: labelOf(raw), arrow: er.identifying ? 'line' : 'dottedLine', rawArrow: card, er };
    edges.push(st.edge);
  }
  finish(a, { kind: 'er', header, direction, nodes: order.map((id) => info.get(id)!), edges, groups: [] }, unknown);
}
