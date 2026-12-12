/**
 * Canvas changes as text edits. applyEdit rewrites only the statements an
 * edit needs; every other byte (comments, classDef, style, click, subgraph lines, directives, front matter, blank lines,
 * the author's spacing) stays as it was. It throws an Error with a plain message when it can't apply an edit.
 */
import type { ArrowStyle, DEdge, DNode, Diagram, Direction, EditOp, EditResult, ErEnd, ErLink } from './types';
import { STATE_END, STATE_START } from './types';
import { analyze, parseErAttribute, SHAPE_BRACKETS, type AnyStmt, type Analysis, type ErStmt, type FEdge, type FLink, type FNodes, type FVertex, type StateStmt } from './parse';
import { indentOf, isSafeLabel, Patch, quoteLabel, writeLabel, type SrcLine } from './text';

// ---------------------------------------------------------------------------------------------------------------------
// Ids.

const RESERVED = new Set([
  'end', 'subgraph', 'graph', 'flowchart', 'style', 'class', 'classdef', 'click', 'linkstyle', 'direction', 'state', 'note', 'as',
  'default', 'call', 'href', 'hide', 'scale', 'erdiagram', 'statediagram', 'acctitle', 'accdescr', 'pk', 'fk', 'uk',
]);

/**
 * Words Mermaid's database diagrams read as keywords, in any case: a table can't be named one and a label can't be one
 * without quotes. Checked against mermaid.parse (model/edit.test.ts keeps it honest).
 */
export const ER_WORDS = new Set(['class', 'classdef', 'end', 'erdiagram', 'many', 'one', 'style', 'subgraph', 'to']);

const ID_OK = {
  flow: /^[\p{L}\p{N}_](?:[\p{L}\p{N}_]|-(?=[\p{L}\p{N}_]))*$/u,
  state: /^[\p{L}\p{N}_]+$/u,
  er: /^[A-Za-z_][A-Za-z0-9_-]*$/,
};

/**
 * A new box id made from its label: the label's letters and digits run together (`Sign in` gives `SignIn`; database
 * tables upper-case with `_`, `Order item` gives `ORDER_ITEM`). When that is empty, taken or a Mermaid word: n1, n2...
 */
export function newNodeId(diagram: Diagram, label: string): string {
  const taken = new Set([...diagram.nodes.map((n) => n.id), ...diagram.groups.map((gr) => gr.id)]);
  const ascii = label.normalize('NFKD').replace(/[̀-ͯ]/g, '');
  let id: string;
  if (diagram.kind === 'er') id = ascii.toUpperCase().replace(/[^A-Z0-9]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 32).replace(/_+$/, '');
  else {
    const words = ascii.split(/[^A-Za-z0-9]+/).filter(Boolean);
    id = words.map((w, i) => (i ? w[0].toUpperCase() + w.slice(1) : w)).join('').slice(0, 32);
  }
  const word = id.toLowerCase();
  if (/^[A-Za-z]/.test(id) && !(id in Object.prototype) && !taken.has(id) && !RESERVED.has(word) && !(diagram.kind === 'er' && ER_WORDS.has(word))) return id;
  for (let n = 1; ; n++) if (!taken.has(`n${n}`)) return `n${n}`;
}

// ---------------------------------------------------------------------------------------------------------------------
// Shared helpers.

function nodeOf(a: Analysis, id: string): DNode {
  const n = a.diagram.nodes.find((x) => x.id === id);
  if (!n) throw new Error(`There is no box "${id}" in this diagram`);
  return n;
}

function edgeOf(a: Analysis, id: string): DEdge {
  const e = a.diagram.edges.find((x) => x.id === id);
  if (!e) throw new Error(`There is no arrow "${id}" in this diagram`);
  return e;
}

/** The indentation new lines get: the last top-level statement's (not the header's), else four spaces. */
function newIndent(a: Analysis): string {
  const header = a.header?.line;
  const tops = a.stmts.filter((s) => s.top && s.line !== header);
  return tops.length ? indentOf(tops[tops.length - 1].line) : '    ';
}

/** Adds lines after the last top-level statement (before trailing comments; never inside a subgraph). */
function appendLines(a: Analysis, patch: Patch, lines: string[], indent = newIndent(a)): void {
  const tops = a.stmts.filter((s) => s.top);
  const after: SrcLine = tops.length ? tops[tops.length - 1].last : a.lines[a.lines.length - 1];
  if (after.hasEol) patch.insert(after.next, lines.map((l) => indent + l + a.eol).join(''));
  else patch.insert(after.next, lines.map((l) => a.eol + indent + l).join(''));
}

/** Adds lines just before a line, with that line's indentation. */
function insertBefore(a: Analysis, patch: Patch, line: SrcLine, lines: string[]): void {
  const indent = indentOf(line);
  patch.insert(line.start, lines.map((l) => indent + l + a.eol).join(''));
}

function slice(a: Analysis, s: { start: number; end: number }): string {
  return a.text.slice(s.start, s.end);
}

/**
 * Applies statement rewrites: each statement gets its new pieces (an empty list removes it). A statement alone on its
 * line is replaced in place (pieces on lines of their own, same indentation) or its whole line goes; a line holding
 * several `;`-separated statements is rebuilt keeping the separators the author wrote.
 */
function applyPlan(a: Analysis, patch: Patch, plan: Map<AnyStmt, string[]>): void {
  const doneLines = new Set<number>();
  for (const [st, pieces] of plan) {
    if (st.line !== st.last) {
      if (!pieces.length) patch.replace(st.line.start, st.last.next, '');
      else patch.replace(st.span.start, st.span.end, pieces.join(a.eol + indentOf(st.line)));
      continue;
    }
    const onLine = a.byLine.get(st.line.no) ?? [st];
    if (onLine.length === 1) {
      if (!pieces.length) patch.replace(st.line.start, st.line.next, '');
      else patch.replace(st.span.start, st.span.end, pieces.join(a.eol + indentOf(st.line)));
      continue;
    }
    if (doneLines.has(st.line.no)) continue;
    doneLines.add(st.line.no);
    const parts: { text: string; k: number }[] = [];
    onLine.forEach((s, k) => {
      const text = plan.has(s) ? plan.get(s)!.join('; ') : slice(a, s.span);
      if (text) parts.push({ text, k });
    });
    if (!parts.length) { patch.replace(st.line.start, st.line.next, ''); continue; }
    let out = a.text.slice(st.line.start, onLine[0].span.start);
    parts.forEach((p, i) => {
      out += p.text;
      if (i < parts.length - 1) out += a.text.slice(onLine[p.k].span.end, onLine[p.k + 1].span.start);
    });
    if (parts[parts.length - 1].k === onLine.length - 1) out += a.text.slice(onLine[onLine.length - 1].span.end, st.line.end);
    patch.replace(st.line.start, st.line.end, out);
  }
}

/** A `class a,b name` list without the deleted ids (or the whole statement removed when none is left). */
function dropFromClassList(a: Analysis, patch: Patch, plan: Map<AnyStmt, string[]>, st: { ids: string[]; list: { start: number; end: number } } & AnyStmt, gone: Set<string>): void {
  if (!st.ids.some((id) => gone.has(id))) return;
  const kept = st.ids.filter((id) => !gone.has(id));
  if (!kept.length) plan.set(st, []);
  else patch.replace(st.list.start, st.list.end, kept.join(','));
}

function done(a: Analysis, patch: Patch, plan?: Map<AnyStmt, string[]>, newId?: string): EditResult {
  if (plan) applyPlan(a, patch, plan);
  const r: EditResult = { text: patch.apply(a.text) };
  if (newId !== undefined) r.newId = newId;
  return r;
}

function unchanged(a: Analysis): EditResult {
  return { text: a.text };
}

function checkNewId(a: Analysis, id: string, re: RegExp): void {
  if (!re.test(id)) throw new Error(`"${id}" can't be used as an id (use letters, digits and _)`);
  if (RESERVED.has(id.toLowerCase())) throw new Error(`"${id}" is a word Mermaid keeps for itself; pick another id`);
  if (a.diagram.nodes.some((n) => n.id === id) || a.diagram.groups.some((gr) => gr.id === id)) throw new Error(`There is already a box with the id "${id}"`);
}

// ---------------------------------------------------------------------------------------------------------------------

export function applyEdit(text: string, op: EditOp): EditResult {
  const a = analyze(text);
  const d = a.diagram;
  if (d.kind === 'sequence' || d.kind === 'other') throw new Error(`The canvas can't change this diagram: ${d.why ?? 'it is edited as text'}`);
  if (!d.editable) throw new Error(`The canvas can't change this diagram: ${d.why}`);
  if (d.kind === 'state') return stateEdit(a, op);
  if (d.kind === 'er') return erEdit(a, op);
  return flowEdit(a, op);
}

function notFor(kind: string, op: EditOp): never {
  throw new Error(`"${op.op}" isn't something a ${kind} can do`);
}

// ---------------------------------------------------------------------------------------------------------------------
// Flowcharts and screen flows.

const TOKEN: Record<Exclude<ArrowStyle, 'other'>, string> = {
  arrow: '-->', line: '---', dotted: '-.->', dottedLine: '-.-', thick: '==>', thickLine: '===', invisible: '~~~',
};
const INLINE: Partial<Record<ArrowStyle, [string, string]>> = {
  arrow: ['--', '-->'], line: ['--', '---'], dotted: ['-.', '.->'], dottedLine: ['-.', '.-'], thick: ['==', '==>'], thickLine: ['==', '==='],
};

/** A link's text with a new label and/or arrow, keeping every part that doesn't change as the file wrote it. */
function linkWith(a: Analysis, l: FLink, ch: { label?: string; arrow?: Exclude<ArrowStyle, 'other'> }): string {
  const arrowChanged = ch.arrow !== undefined && ch.arrow !== l.arrow;
  const label = ch.label ?? l.label;
  const labelChanged = ch.label !== undefined && ch.label !== l.label;
  const plainTok = arrowChanged ? TOKEN[ch.arrow!] : l.form === 'inline' ? l.token : slice(a, l.tok!);
  if (label === '') return plainTok;
  if (l.form === 'inline' && !(arrowChanged && ch.arrow === 'invisible')) {
    const [o, c] = arrowChanged ? INLINE[ch.arrow!]! : [slice(a, l.open!), slice(a, l.close!)];
    const ws1 = a.text.slice(l.open!.end, l.raw!.start) || ' ';
    const ws2 = a.text.slice(l.raw!.end, l.close!.start) || ' ';
    return o + ws1 + (labelChanged ? writeLabel(label) : slice(a, l.raw!)) + ws2 + c;
  }
  if (l.form === 'pipe') return plainTok + l.gap + '|' + (labelChanged ? writeLabel(label) : slice(a, l.raw!)) + '|';
  return plainTok + '|' + writeLabel(label) + '|';
}

/** The space between a link and the node after it. Mermaid takes any amount after `-->`, but only one space after `|label|`. */
function gapAfter(a: Analysis, st: FNodes, k: number, linkText: string): string {
  const gap = a.text.slice(st.links[k].span.end, st.groups[k + 1].span.start);
  return linkText.endsWith('|') && gap.length > 1 ? ' ' : gap;
}

/**
 * Rewrites the node statements a change touches: links to deleted nodes and removed links go, `&` groups lose deleted
 * nodes, and a link whose group can't stay whole is written out one link per line (`a --> b`), in Mermaid's order, so
 * link numbers (linkStyle) only shift by the links removed. Nodes keep their labels and their subgraph: a mention that
 * declares a node (has a label, shape or class) stays; a bare mention stays when the node would otherwise vanish or leave
 * its subgraph.
 */
function planNodes(a: Analysis, deleted: Set<string>, removed: Set<FEdge>, override: Map<FEdge, string>): Map<AnyStmt, string[]> {
  type Item = { text: string } | { v: FVertex; keep: boolean | null };
  const touched = new Map<FNodes, Item[]>();
  const survivors = new Map<string, FVertex[]>();
  const survive = (v: FVertex) => {
    const list = survivors.get(v.id) ?? [];
    list.push(v);
    survivors.set(v.id, list);
  };
  const isTouched = (st: FNodes) =>
    st.groups.some((gr) => gr.vertices.some((v) => deleted.has(v.id))) || st.edges.some((e) => removed.has(e) || override.has(e));
  for (const st of a.stmts) {
    if (st.t !== 'nodes') continue;
    if (!isTouched(st)) {
      for (const gr of st.groups) gr.vertices.forEach(survive);
      continue;
    }
    const items: Item[] = [];
    const m = st.links.length;
    const kept = st.groups.map((gr) => gr.vertices.filter((v) => !deleted.has(v.id)));
    const edgesOf = (k: number) => st.edges.filter((e) => e.k === k);
    // Links lost only because a node is deleted don't break their link: the group just shrinks.
    const asked = (e: FEdge) => override.has(e) || (removed.has(e) && !deleted.has(e.from.id) && !deleted.has(e.to.id));
    const broken = st.links.map((_, k) => edgesOf(k).some(asked) || !kept[k].length || !kept[k + 1].length);
    const groupText = (gi: number) =>
      kept[gi].length === st.groups[gi].vertices.length ? slice(a, st.groups[gi].span) : kept[gi].map((v) => slice(a, v.span)).join(' & ');
    let fragStart = 0;
    for (let gi = 0; gi <= m; gi++) {
      if (gi < m && !broken[gi]) continue;
      if (fragStart === gi) {
        for (const v of kept[gi]) {
          const declares = !!(v.shape || v.cls);
          items.push({ v, keep: declares ? true : null });
          if (declares) survive(v);
        }
      } else {
        let text = groupText(fragStart);
        for (let k = fragStart; k < gi; k++) text += a.text.slice(st.groups[k].span.end, st.groups[k + 1].span.start) + groupText(k + 1);
        items.push({ text });
        for (let k = fragStart; k <= gi; k++) kept[k].forEach(survive);
      }
      if (gi < m) {
        const l = st.links[gi];
        const left = a.text.slice(st.groups[gi].span.end, l.span.start);
        for (const e of edgesOf(gi)) {
          if (removed.has(e) || deleted.has(e.from.id) || deleted.has(e.to.id)) continue;
          const text = override.get(e) ?? slice(a, l.span);
          items.push({ text: e.from.id + left + text + gapAfter(a, st, gi, text) + e.to.id });
          survive(e.from);
          survive(e.to);
        }
      }
      fragStart = gi + 1;
    }
    touched.set(st, items);
  }
  // Bare mentions that must stay: the node would vanish, or leave the subgraph Mermaid put it in.
  const groupOf = new Map(a.diagram.nodes.map((n) => [n.id, n.group]));
  const tentative = new Map<string, { v: FVertex; keep: boolean | null }[]>();
  for (const items of touched.values()) {
    for (const it of items) {
      if ('v' in it && it.keep === null) {
        const list = tentative.get(it.v.id) ?? [];
        list.push(it);
        tentative.set(it.v.id, list);
      }
    }
  }
  for (const [id, list] of tentative) {
    const alive = survivors.get(id) ?? [];
    if (!alive.length) {
      list[0].keep = true;
      alive.push(list[0].v);
    }
    const grp = groupOf.get(id);
    if (grp && !alive.some((v) => v.subs.some((s) => s.id === grp))) {
      const inGroup = list.find((it) => it.v.subs.some((s) => s.id === grp));
      if (inGroup) inGroup.keep = true;
    }
  }
  const plan = new Map<AnyStmt, string[]>();
  for (const [st, items] of touched) {
    const pieces: string[] = [];
    for (const it of items) {
      if ('text' in it) pieces.push(it.text);
      else if (it.keep) pieces.push(slice(a, it.v.span));
    }
    plan.set(st, pieces);
  }
  return plan;
}

/** linkStyle numbers after links are removed: a removed link's number goes, later ones move down, an emptied line goes. */
function renumberLinkStyles(a: Analysis, patch: Patch, plan: Map<AnyStmt, string[]>, gone: Set<FEdge>): void {
  if (!gone.size) return;
  const map = new Map<number, number>();
  let n = 0;
  for (const e of a.fedges) if (!gone.has(e)) map.set(e.index, n++);
  for (const st of a.stmts) {
    if (st.t !== 'linkStyle' || !st.nums) continue;
    // Numbers past the last link were already wrong; they are kept as written, never guessed at.
    const nums = st.nums.flatMap((x) => (x >= a.fedges.length ? [x] : map.has(x) ? [map.get(x)!] : []));
    if (nums.length === st.nums.length && nums.every((x, i) => x === st.nums![i])) continue;
    if (!nums.length) plan.set(st, []);
    else patch.replace(st.list.start, st.list.end, nums.join(','));
  }
}

function fedgeOf(a: Analysis, id: string): FEdge {
  edgeOf(a, id);
  return a.fedges.find((e) => e.edge.id === id)!;
}

/** A new label text inside an existing bracket: as the file wrote it when that still fits, else written fresh. */
function rawFor(a: Analysis, v: FVertex): string {
  const raw = slice(a, v.shape!.raw);
  return raw.trim().startsWith('"') || isSafeLabel(raw) ? raw : writeLabel(v.shape!.label);
}

function flowEdit(a: Analysis, op: EditOp): EditResult {
  const d = a.diagram;
  const patch = new Patch();
  switch (op.op) {
    case 'addNode': {
      const shape = op.shape ?? (d.kind === 'screenflow' ? 'round' : 'rect');
      const br = SHAPE_BRACKETS[shape];
      if (!br) throw new Error(`A flowchart box can't be a "${shape}"`);
      const id = op.id ?? newNodeId(d, op.label);
      if (op.id !== undefined) checkNewId(a, id, ID_OK.flow);
      appendLines(a, patch, [`${id}${br[0]}${writeLabel(op.label)}${br[1]}`]);
      return done(a, patch, undefined, id);
    }
    case 'setLabel': {
      const n = nodeOf(a, op.id);
      if (n.label === op.label && (!n.bareId || op.label === n.id)) return unchanged(a);
      const occs = a.occ.get(op.id)!;
      const labelled = occs.filter((v) => v.shape);
      if (labelled.length) for (const v of labelled) patch.replace(v.shape!.raw.start, v.shape!.raw.end, writeLabel(op.label));
      else patch.insert(occs[0].idSpan.end, `[${writeLabel(op.label)}]`);
      return done(a, patch);
    }
    case 'setShape': {
      const n = nodeOf(a, op.id);
      const br = SHAPE_BRACKETS[op.shape];
      if (!br) throw new Error(`A flowchart box can't be a "${op.shape}"`);
      if (n.shape === op.shape) return unchanged(a);
      const occs = a.occ.get(op.id)!;
      const labelled = occs.filter((v) => v.shape);
      if (labelled.length) for (const v of labelled) patch.replace(v.shape!.span.start, v.shape!.span.end, br[0] + rawFor(a, v) + br[1]);
      else patch.insert(occs[0].idSpan.end, br[0] + writeLabel(n.id) + br[1]);
      return done(a, patch);
    }
    case 'addEdge': {
      nodeOf(a, op.from);
      nodeOf(a, op.to);
      const arrow = !op.arrow || op.arrow === 'other' ? 'arrow' : op.arrow;
      const label = op.label ? `|${writeLabel(op.label)}|` : '';
      appendLines(a, patch, [`${op.from} ${TOKEN[arrow]}${label} ${op.to}`]);
      return done(a, patch);
    }
    case 'setEdgeLabel':
    case 'setEdgeArrow': {
      const fe = fedgeOf(a, op.edge);
      const ch = op.op === 'setEdgeLabel' ? { label: op.label.replace(/\r?\n/g, ' ') } : { arrow: op.arrow };
      if (op.op === 'setEdgeLabel' ? fe.edge.label === ch.label : fe.edge.arrow === op.arrow) return unchanged(a);
      const l = fe.stmt.links[fe.k];
      const text = linkWith(a, l, ch);
      if (fe.stmt.edges.filter((e) => e.k === fe.k).length === 1) {
        patch.replace(l.span.start, fe.stmt.groups[fe.k + 1].span.start, text + gapAfter(a, fe.stmt, fe.k, text));
        return done(a, patch);
      }
      // One link of a `&` group: that group's links are written out one per line, this one with its change.
      return done(a, patch, planNodes(a, new Set(), new Set(), new Map([[fe, text]])));
    }
    case 'deleteEdges': {
      const gone = new Set(op.edges.map((id) => fedgeOf(a, id)));
      if (!gone.size) return unchanged(a);
      const plan = planNodes(a, new Set(), gone, new Map());
      renumberLinkStyles(a, patch, plan, gone);
      return done(a, patch, plan);
    }
    case 'deleteNodes': {
      const ids = new Set(op.ids);
      for (const id of ids) nodeOf(a, id);
      if (!ids.size) return unchanged(a);
      const gone = new Set(a.fedges.filter((e) => ids.has(e.from.id) || ids.has(e.to.id)));
      const plan = planNodes(a, ids, gone, new Map());
      for (const st of a.stmts) {
        if ((st.t === 'style' || st.t === 'click') && ids.has(st.target)) plan.set(st, []);
        else if (st.t === 'class') dropFromClassList(a, patch, plan, st, ids);
      }
      renumberLinkStyles(a, patch, plan, gone);
      return done(a, patch, plan);
    }
    case 'setDirection': {
      if (d.direction === op.direction) return unchanged(a);
      const h = a.header as AnyStmt & { dir?: { start: number; end: number } };
      if (h.dir) patch.replace(h.dir.start, h.dir.end, op.direction);
      else patch.insert(h.span.end, ` ${op.direction}`);
      return done(a, patch);
    }
    default:
      return notFor('flowchart', op);
  }
}

// ---------------------------------------------------------------------------------------------------------------------
// State diagrams.

type SS<T extends StateStmt['t']> = Extract<StateStmt, { t: T }>;

const stateRef = (id: string) => (id === STATE_START || id === STATE_END ? '[*]' : id);
const stateText = (s: string) => s.replace(/\r?\n/g, ' ').trim();
const stateName = (s: string) => stateText(s).replace(/"/g, '#quot;');

function stateStmts(a: Analysis): StateStmt[] {
  return a.stmts as StateStmt[];
}

function transIds(st: SS<'trans'>): [string, string] {
  return [st.from === '[*]' ? STATE_START : st.from, st.to === '[*]' ? STATE_END : st.to];
}

/** Statements that make a state exist (transitions, its name, kind, declaration and description lines). */
function stateMentions(st: StateStmt, id: string): boolean {
  if (st.t === 'trans') return transIds(st).includes(id);
  return (st.t === 'name' || st.t === 'kind' || st.t === 'decl' || st.t === 'desc') && st.id === id;
}

/**
 * Removes transitions (and, for deleteNodes, everything about the deleted states). A state left with no line at all is
 * declared on its own (`S2`) where its last transition was, so deleting an arrow never deletes a box.
 */
function stateRemove(a: Analysis, patch: Patch, gone: Set<StateStmt>, deleted: Set<string>): EditResult {
  const plan = new Map<AnyStmt, string[]>();
  const all = stateStmts(a);
  for (const st of all) {
    if (gone.has(st)) continue;
    if (st.t === 'trans' && transIds(st).some((id) => deleted.has(id))) gone.add(st);
    else if ((st.t === 'name' || st.t === 'kind' || st.t === 'decl' || st.t === 'desc' || st.t === 'note') && deleted.has(st.id)) gone.add(st);
    else if (st.t === 'style' && deleted.has(st.target)) gone.add(st);
    else if (st.t === 'class') dropFromClassList(a, patch, plan, st, deleted);
  }
  for (const st of gone) plan.set(st, []);
  for (const st of gone) {
    if (st.t !== 'trans') continue;
    for (const id of transIds(st)) {
      if (deleted.has(id) || id === STATE_START || id === STATE_END) continue;
      if (all.some((s) => !gone.has(s) && stateMentions(s, id))) continue;
      if ([...plan.values()].some((p) => p.includes(id))) continue;
      plan.get(st)!.push(id);
    }
  }
  return done(a, patch, plan);
}

function stateEdit(a: Analysis, op: EditOp): EditResult {
  const d = a.diagram;
  const patch = new Patch();
  const all = stateStmts(a);
  const firstMention = (id: string) => all.find((s) => stateMentions(s, id))!;
  switch (op.op) {
    case 'addNode': {
      const shape = op.shape ?? 'state';
      if (shape === 'start' || shape === 'end') {
        throw new Error('A start or end dot appears with its first arrow: add an arrow from the start (or to the end) instead');
      }
      if (!['state', 'choice', 'fork', 'join'].includes(shape)) throw new Error(`A state diagram box can't be a "${shape}"`);
      const id = op.id ?? newNodeId(d, op.label);
      if (op.id !== undefined) checkNewId(a, id, ID_OK.state);
      const label = stateName(op.label);
      const line = shape !== 'state' ? `state ${id} <<${shape}>>` : label && label !== id ? `state "${label}" as ${id}` : id;
      appendLines(a, patch, [line]);
      return done(a, patch, undefined, id);
    }
    case 'setLabel': {
      const n = nodeOf(a, op.id);
      if (n.shape === 'start' || n.shape === 'end') throw new Error('The start and end dots have no label');
      if (n.shape !== 'state') throw new Error(`A ${n.shape} point has no label`);
      const label = stateName(op.label);
      if (n.label === op.label || (n.bareId && (label === n.id || label === ''))) return unchanged(a);
      const named = all.find((s): s is SS<'name'> => s.t === 'name' && s.id === op.id);
      if (named) {
        if (label === '') throw new Error('A state needs a name; type one, or its id');
        patch.replace(named.name.start, named.name.end, label);
      } else insertBefore(a, patch, firstMention(op.id).line, [`state "${label}" as ${op.id}`]);
      return done(a, patch);
    }
    case 'setShape': {
      const n = nodeOf(a, op.id);
      if (n.shape === op.shape) return unchanged(a);
      if (n.shape === 'start' || n.shape === 'end' || op.shape === 'start' || op.shape === 'end') {
        throw new Error('The start and end dots can\'t change shape, and a state can\'t become one: draw an arrow from the start or to the end instead');
      }
      if (!['state', 'choice', 'fork', 'join'].includes(op.shape)) throw new Error(`A state diagram box can't be a "${op.shape}"`);
      const kind = all.find((s): s is SS<'kind'> => s.t === 'kind' && s.id === op.id);
      if (op.shape === 'state') {
        // `state X <<choice>>` becomes `state X`: the state keeps a line of its own.
        patch.replace(kind!.span.start, kind!.span.end, `state ${op.id}`);
        return done(a, patch);
      }
      // A decision point has no name of its own in Mermaid: the name line becomes its `state X <<choice>>` line.
      const named = all.find((s): s is SS<'name'> => s.t === 'name' && s.id === op.id);
      if (named && !kind) {
        patch.replace(named.span.start, named.span.end, `state ${op.id} <<${op.shape}>>`);
        return done(a, patch);
      }
      if (kind) patch.replace(kind.kind.start, kind.kind.end, `<<${op.shape}>>`);
      else insertBefore(a, patch, firstMention(op.id).line, [`state ${op.id} <<${op.shape}>>`]);
      return done(a, patch);
    }
    case 'addEdge': {
      if (op.from === STATE_END) throw new Error('An arrow can\'t start at the end dot');
      if (op.to === STATE_START) throw new Error('An arrow can\'t go into the start dot');
      if (op.from !== STATE_START) nodeOf(a, op.from);
      if (op.to !== STATE_END) nodeOf(a, op.to);
      const label = op.label ? stateText(op.label) : '';
      appendLines(a, patch, [`${stateRef(op.from)} --> ${stateRef(op.to)}${label ? ` : ${label}` : ''}`]);
      return done(a, patch);
    }
    case 'setEdgeLabel': {
      const e = edgeOf(a, op.edge);
      const st = all.find((s): s is SS<'trans'> => s.t === 'trans' && s.edge === e)!;
      const label = stateText(op.label);
      if (e.label === label) return unchanged(a);
      if (st.label) {
        if (label) patch.replace(st.label.start, st.label.end, label);
        else patch.replace(st.colon!, st.label.end, '');
      } else patch.insert(st.toSpan.end, ` : ${label}`);
      return done(a, patch);
    }
    case 'setEdgeArrow':
      if (op.arrow === 'arrow') return unchanged(a);
      throw new Error('State diagrams have one kind of arrow');
    case 'setDescription': {
      const n = nodeOf(a, op.id);
      if (n.shape !== 'state') throw new Error('Only a state can have a description');
      const lines = op.description.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
      if (lines.join('\n') === (n.description ?? '')) return unchanged(a);
      const descs = all.filter((s): s is SS<'desc'> => s.t === 'desc' && s.id === op.id);
      const plan = new Map<AnyStmt, string[]>();
      if (descs.length) descs.forEach((s, i) => plan.set(s, i ? [] : lines.map((l) => `${op.id} : ${l}`)));
      else appendLines(a, patch, lines.map((l) => `${op.id} : ${l}`));
      return done(a, patch, plan);
    }
    case 'deleteEdges': {
      const gone = new Set<StateStmt>();
      for (const id of op.edges) {
        const e = edgeOf(a, id);
        gone.add(all.find((s) => s.t === 'trans' && s.edge === e)!);
      }
      return stateRemove(a, patch, gone, new Set());
    }
    case 'deleteNodes': {
      for (const id of op.ids) nodeOf(a, id);
      return stateRemove(a, patch, new Set(), new Set(op.ids));
    }
    case 'setDirection':
      return setDirLine(a, patch, op.direction);
    default:
      return notFor('state diagram', op);
  }
}

/** State diagrams and database layouts: the `direction LR` line, rewritten or added under the header. */
function setDirLine(a: Analysis, patch: Patch, dir: Direction): EditResult {
  if (a.diagram.direction === dir) return unchanged(a);
  const st = (a.stmts as (StateStmt | ErStmt)[]).find((s): s is Extract<StateStmt, { t: 'direction' }> => s.t === 'direction' && s.top);
  if (st) patch.replace(st.dir.start, st.dir.end, dir);
  else {
    const h = a.header!.line;
    const line = `${newIndent(a)}direction ${dir}`;
    patch.insert(h.next, h.hasEol ? line + a.eol : a.eol + line);
  }
  return done(a, patch);
}

// ---------------------------------------------------------------------------------------------------------------------
// Database layouts.

type ES<T extends ErStmt['t']> = Extract<ErStmt, { t: T }>;

const LEFT: Record<ErEnd, string> = { exactlyOne: '||', zeroOrOne: '|o', zeroOrMore: '}o', oneOrMore: '}|' };
const RIGHT: Record<ErEnd, string> = { exactlyOne: '||', zeroOrOne: 'o|', zeroOrMore: 'o{', oneOrMore: '|{' };

function cardOf(er: ErLink): string {
  return LEFT[er.fromEnd] + (er.identifying ? '--' : '..') + RIGHT[er.toEnd];
}

/** A relationship label: one word as is, anything else quoted (`""` when empty). */
function erLabel(label: string): string {
  const t = label.replace(/\r?\n/g, ' ').trim();
  return /^[A-Za-z_][\w-]*$/.test(t) && !ER_WORDS.has(t.toLowerCase()) ? t : quoteLabel(t);
}

function erStmts(a: Analysis): ErStmt[] {
  return a.stmts as ErStmt[];
}

function erMentions(st: ErStmt, id: string): boolean {
  if (st.t === 'rel') return st.a === id || st.b === id;
  return (st.t === 'block' || st.t === 'bare') && st.id === id;
}

function erRemove(a: Analysis, patch: Patch, gone: Set<ErStmt>, deleted: Set<string>): EditResult {
  const plan = new Map<AnyStmt, string[]>();
  const all = erStmts(a);
  for (const st of all) {
    if (gone.has(st)) continue;
    if (st.t === 'rel' && (deleted.has(st.a) || deleted.has(st.b))) gone.add(st);
    else if ((st.t === 'block' || st.t === 'bare') && deleted.has(st.id)) gone.add(st);
    else if (st.t === 'style' && deleted.has(st.target)) gone.add(st);
    else if (st.t === 'class') dropFromClassList(a, patch, plan, st, deleted);
  }
  for (const st of gone) plan.set(st, []);
  for (const st of gone) {
    if (st.t !== 'rel') continue;
    for (const id of [st.a, st.b]) {
      if (deleted.has(id)) continue;
      if (all.some((s) => !gone.has(s) && erMentions(s, id))) continue;
      if ([...plan.values()].some((p) => p.includes(id))) continue;
      plan.get(st)!.push(id);
    }
  }
  return done(a, patch, plan);
}

function erEdit(a: Analysis, op: EditOp): EditResult {
  const d = a.diagram;
  const patch = new Patch();
  const all = erStmts(a);
  const relOf = (id: string) => {
    const e = edgeOf(a, id);
    return all.find((s): s is ES<'rel'> => s.t === 'rel' && s.edge === e)!;
  };
  switch (op.op) {
    case 'addNode': {
      if (op.shape && op.shape !== 'entity') throw new Error(`A database table can't be a "${op.shape}"`);
      const id = op.id ?? newNodeId(d, op.label);
      if (op.id !== undefined) {
        checkNewId(a, id, ID_OK.er);
        if (ER_WORDS.has(id.toLowerCase())) throw new Error(`"${id}" is a word Mermaid keeps for itself; pick another name`);
      }
      appendLines(a, patch, [id]);
      return done(a, patch, undefined, id);
    }
    case 'setLabel': {
      // A table's name is its id: renaming rewrites every mention, and newId says the new id.
      nodeOf(a, op.id);
      const to = ID_OK.er.test(op.label) ? op.label : newNodeId(d, op.label);
      if (to === op.id) return unchanged(a);
      if (d.nodes.some((n) => n.id === to)) throw new Error(`There is already a table named "${to}"`);
      if (RESERVED.has(to.toLowerCase()) || ER_WORDS.has(to.toLowerCase()) || to in Object.prototype) throw new Error(`"${to}" is a word Mermaid keeps for itself; pick another name`);
      for (const st of all) {
        if (st.t === 'rel') {
          if (st.a === op.id) patch.replace(st.aSpan.start, st.aSpan.end, to);
          if (st.b === op.id) patch.replace(st.bSpan.start, st.bSpan.end, to);
        } else if ((st.t === 'block' || st.t === 'bare') && st.id === op.id) patch.replace(st.idSpan.start, st.idSpan.end, to);
        else if (st.t === 'class' && st.ids.includes(op.id)) patch.replace(st.list.start, st.list.end, st.ids.map((x) => (x === op.id ? to : x)).join(','));
        else if (st.t === 'style' && st.target === op.id) {
          const m = /^(\s*style\s+)/.exec(st.line.text)!;
          patch.replace(st.line.start + m[1].length, st.line.start + m[1].length + op.id.length, to);
        }
      }
      return done(a, patch, undefined, to);
    }
    case 'setShape':
      nodeOf(a, op.id);
      if (op.shape === 'entity') return unchanged(a);
      throw new Error('A database table is always a table');
    case 'addEdge': {
      nodeOf(a, op.from);
      nodeOf(a, op.to);
      const er = op.er ?? { fromEnd: 'exactlyOne', toEnd: 'zeroOrMore', identifying: true };
      appendLines(a, patch, [`${op.from} ${cardOf(er)} ${op.to} : ${erLabel(op.label || 'has')}`]);
      return done(a, patch);
    }
    case 'setEdgeLabel': {
      const st = relOf(op.edge);
      if (st.edge!.label === op.label.replace(/\r?\n/g, ' ').trim()) return unchanged(a);
      patch.replace(st.label.start, st.label.end, erLabel(op.label));
      return done(a, patch);
    }
    case 'setEdgeArrow': {
      const st = relOf(op.edge);
      if (op.arrow === 'invisible') throw new Error('A database link can\'t be invisible');
      const identifying = !op.arrow.startsWith('dotted');
      if (st.edge!.er!.identifying === identifying) return unchanged(a);
      patch.replace(st.card.start + 2, st.card.start + 4, identifying ? '--' : '..');
      return done(a, patch);
    }
    case 'setErEnds': {
      const st = relOf(op.edge);
      const card = cardOf(op.er);
      if (slice(a, st.card) === card) return unchanged(a);
      patch.replace(st.card.start, st.card.end, card);
      return done(a, patch);
    }
    case 'setAttributes': {
      nodeOf(a, op.id);
      const lines = op.lines.map((l) => l.trim()).filter(Boolean);
      for (const l of lines) {
        if (!parseErAttribute(l)) throw new Error(`The column line "${l}" isn't in the form: type name, then PK, FK or UK, then a "comment"`);
      }
      const blocks = all.filter((s): s is ES<'block'> => s.t === 'block' && s.id === op.id);
      const oneLineInner = (b: ES<'block'>) => /\{(.*)\}/.exec(slice(a, b.span))![1].trim();
      const current = blocks.flatMap((b) => (b.oneLine ? [oneLineInner(b)].filter(Boolean) : b.attrs.map((l) => l.text.trim())));
      if (current.join('\n') === lines.join('\n')) return unchanged(a);
      // Every column goes in the table's first block; later blocks of the same table keep their braces, and comment
      // lines inside a block stay where they are.
      blocks.forEach((b, i) => {
        if (b.oneLine) {
          if (i === 0) patch.replace(b.span.start, b.span.end, blockLines(op.id, lines, indentOf(b.line), a.eol));
          else patch.replace(b.span.start, b.span.end, `${op.id} {}`);
          return;
        }
        const inner = b.attrs.length ? indentOf(b.attrs[0]) : indentOf(b.line) + '    ';
        if (i === 0) {
          const text = lines.map((l) => inner + l + a.eol).join('');
          if (b.attrs.length) patch.replace(b.attrs[0].start, b.attrs[0].next, text);
          else patch.insert(b.last.start, text);
        } else if (b.attrs.length) patch.replace(b.attrs[0].start, b.attrs[0].next, '');
        for (const l of b.attrs.slice(1)) patch.replace(l.start, l.next, '');
      });
      if (!blocks.length) {
        const bare = all.find((s): s is ES<'bare'> => s.t === 'bare' && s.id === op.id);
        if (bare) patch.replace(bare.span.start, bare.span.end, blockLines(op.id, lines, indentOf(bare.line), a.eol));
        else appendLines(a, patch, [`${op.id} {`, ...lines.map((l) => `    ${l}`), '}']);
      }
      return done(a, patch);
    }
    case 'deleteEdges': {
      const gone = new Set<ErStmt>(op.edges.map(relOf));
      return erRemove(a, patch, gone, new Set());
    }
    case 'deleteNodes': {
      for (const id of op.ids) nodeOf(a, id);
      return erRemove(a, patch, new Set(), new Set(op.ids));
    }
    case 'setDirection':
      return setDirLine(a, patch, op.direction);
    default:
      return notFor('database layout', op);
  }
}

/** A table block written at `indent`: `ID {`, one column per line four spaces in, `}`. Starts at the id (no indent). */
function blockLines(id: string, lines: string[], indent: string, eol: string): string {
  return [`${id} {`, ...lines.map((l) => `${indent}    ${l}`), `${indent}}`].join(eol);
}

