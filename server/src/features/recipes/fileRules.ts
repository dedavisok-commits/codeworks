import { isMap, isScalar, parseAllDocuments, visit, type Document } from 'yaml';
import { TREE_LIMITS, treePathProblem } from '../../lib/safeTree.js';
import { looksSecret } from '../../lib/secretish.js';
import type { MemoryEntry } from '../../services/newProject.js';

/**
 * What a recipe may carry, decided in ONE place (the design is in docs/pending/p2-new-project.md, "Recipes security
 * design"). The checklist (collect.ts), save (gather), the recipe's test (check.ts), the start (apply.ts) and the skills and
 * Plan writer (skillsPlan.ts) call `fileWhy` for every file and `memoryWhy` for every memory entry; nothing else decides.
 *
 * A file goes only when:
 *  1. its path is of an allowed kind (`pathVerdict`: an allowlist; everything else is refused);
 *  2. a skill, command or agent has no header key that changes what a session may run or reach (`headerWhy`, read by the yaml
 *     package, strict);
 *  3. a markdown file has no shell line Claude Code would run (`shellLine`, a linear scanner);
 *  4. no `@` path in it leaves the project (`leavingAt`, a linear reader of Claude Code's own token rule);
 *  5. it is not a database dump and holds no database password, key or password (`textWhy`, linear scanners).
 * Every reader here is linear in the text, and a text over a recipe file's size limit is refused before any is run.
 */

export type FileKind = 'claudeMd' | 'plan' | 'skill' | 'command' | 'agent' | 'text';

export const PLAN_FILES: readonly string[] = ['.codeworks/plan/board.md', '.codeworks/plan/requirements.md'];

/** Extensions of plain text and source files a recipe may carry (lower case, without the dot). */
export const TEXT_EXT = new Set([
  // writing and data
  'md', 'markdown', 'txt', 'text', 'rst', 'adoc', 'csv', 'tsv', 'json', 'jsonc', 'json5', 'yaml', 'yml', 'toml', 'xml', 'ini', 'cfg', 'conf', 'properties',
  // the web
  'html', 'htm', 'xhtml', 'css', 'scss', 'sass', 'less', 'styl', 'svg', 'js', 'mjs', 'cjs', 'jsx', 'ts', 'mts', 'cts', 'tsx', 'vue', 'svelte', 'astro',
  'php', 'phtml', 'twig', 'ejs', 'hbs', 'handlebars', 'mustache', 'njk', 'liquid', 'pug', 'haml', 'tpl', 'j2', 'jinja',
  // programming languages and build files
  'py', 'pyi', 'rb', 'erb', 'go', 'rs', 'java', 'kt', 'kts', 'scala', 'groovy', 'gradle', 'swift', 'c', 'h', 'cc', 'cpp', 'cxx', 'hpp', 'hh', 'cs', 'fs', 'vb',
  'm', 'mm', 'dart', 'lua', 'pl', 'pm', 'r', 'ex', 'exs', 'erl', 'hrl', 'hs', 'elm', 'clj', 'cljs', 'edn', 'ml', 'mli', 'nim', 'zig', 'sh', 'bash', 'zsh', 'fish',
  'ps1', 'bat', 'sql', 'graphql', 'gql', 'proto', 'tf', 'hcl', 'mk', 'cmake',
]);
/** Plain names without an extension a recipe may carry (compared in lower case). */
const PLAIN_NAMES = new Set(['makefile', 'dockerfile', 'license', 'licence', 'readme', 'changelog', 'authors', 'contributing', 'copying', 'notice', 'procfile', 'gemfile', 'rakefile']);
/** The only names starting with a dot a recipe may carry, and only as the file itself (never a dot folder). */
const DOT_FILES = new Set(['.gitignore', '.editorconfig', '.prettierignore', '.eslintignore', '.nvmrc', '.node-version', '.python-version', '.dockerignore', '.browserslistrc']);
/** Dependency, build and cache folders, at any depth (the checklist doesn't go in; a recipe holding one is refused). */
export const SKIP_DIRS = new Set(['node_modules', 'vendor', 'dist', 'build', 'out', 'target', '__pycache__', 'venv', 'coverage', 'bower_components']);
/** A name that holds a key, a password, a login or a database. */
export const PRIVATE_NAME = /^(\.env(\..*)?|.*\.(pem|key|p12|pfx|jks|keystore|crt|cer|kdbx)|id_(rsa|dsa|ecdsa|ed25519)(\.pub)?|.*credentials.*|.*secrets?\..*|\.npmrc|\.netrc|\.pgpass|\.htpasswd|.*\.(sqlite3?|db|ldb|mdb|dump|bak|backup|sql\.(gz|zip|bz2|xz)))$/i;

export const WHY = {
  settings: 'Claude Code or git reads settings, filters or private instructions from it, so a recipe never brings it',
  place: 'a recipe can\'t bring a file there (settings, hooks and private instructions are never part of a new project; under .claude only skills, commands and agents, as markdown)',
  hidden: 'it is in a folder or file whose name starts with a dot: those hold settings for editors, git, CI and shells, some of which run programs, so a recipe doesn\'t bring them',
  deps: 'it is in a dependency or build folder',
  private: 'the name says it holds a key, a password or a database',
  kind: 'it isn\'t a kind of file a recipe carries (plain text and source files of known kinds only)',
} as const;

/** What a path is, or why a recipe can't carry it. `quiet`: refused only for its kind (a picture, an archive): not worth a line. */
export type PathVerdict = { kind: FileKind } | { why: string; quiet?: true };

/** The allowlist: what kind of file this path from the project's top is, or why a recipe can't carry it. */
export function pathVerdict(rel: string): PathVerdict {
  const bad = treePathProblem(rel);
  if (bad) return { why: `its path can't be kept in a recipe (${bad})` };
  const parts = rel.split('/');
  const base = parts[parts.length - 1];
  const low = base.toLowerCase();
  if (low === 'claude.local.md' || low === '.mcp.json' || low === '.gitattributes') return { why: WHY.settings };
  if (PLAN_FILES.includes(rel)) return { kind: 'plan' };
  const top = parts[0].toLowerCase();
  if (top === '.claude' || top === '.codeworks') {
    // Only the exact `.claude` folder, markdown files (lower-case .md), no dot part inside.
    if (parts[0] === '.claude' && base.endsWith('.md') && parts.every((p, i) => i === 0 || !p.startsWith('.'))) {
      if (parts[1] === 'skills' && parts.length >= 4) return { kind: 'skill' };
      if (parts[1] === 'commands' && parts.length === 3) return { kind: 'command' };
      if (parts[1] === 'agents' && parts.length === 3) return { kind: 'agent' };
    }
    return { why: WHY.place };
  }
  const folders = parts.slice(0, -1);
  if (folders.some((p) => p.startsWith('.'))) return { why: WHY.hidden };
  if (folders.some((p) => SKIP_DIRS.has(p.toLowerCase()))) return { why: WHY.deps };
  if (PRIVATE_NAME.test(base)) return { why: WHY.private };
  if (base.startsWith('.')) return DOT_FILES.has(low) ? { kind: 'text' } : { why: WHY.hidden };
  if (low === 'claude.md') return { kind: 'claudeMd' };
  const dot = low.lastIndexOf('.');
  if ((dot > 0 && TEXT_EXT.has(low.slice(dot + 1))) || (dot < 0 && PLAIN_NAMES.has(low))) return { kind: 'text' };
  return { why: WHY.kind, quiet: true };
}

/** The kind of an allowed path, or null. */
export const kindOf = (rel: string): FileKind | null => { const v = pathVerdict(rel); return 'kind' in v ? v.kind : null; };
/** Skills, commands and agents: the files Claude Code loads as instructions it may act on, and whose header it reads. */
export const isClaudeKind = (k: FileKind | null) => k === 'skill' || k === 'command' || k === 'agent';
/** The kinds a recipe writes itself after the project is made (they live under .claude and .codeworks, which a tree never writes). */
export const isAfterKind = (k: FileKind | null) => isClaudeKind(k) || k === 'plan';
const isMarkdown = (rel: string, k: FileKind) => k !== 'text' || /\.(md|markdown)$/i.test(rel);

/* ------------------------------------------------------ The one check ------------------------------------------------------ */

/** Why this file can't be part of a recipe, or null. Every step calls this for every file. */
export function fileWhy(rel: string, text: string): string | null {
  const v = pathVerdict(rel);
  if ('why' in v) return v.why;
  if (typeof text !== 'string') return 'it isn\'t text';
  if (text.length > TREE_LIMITS.fileBytes || Buffer.byteLength(text, 'utf8') > TREE_LIMITS.fileBytes) return `it is more than the ${TREE_LIMITS.fileBytes / 1024} KB one file may be`;
  if (isClaudeKind(v.kind)) { const h = headerWhy(text); if (h) return h; }
  if (isMarkdown(rel, v.kind) && shellLine(text)) return 'it has a shell line (!`command`, a ```! block, or one an empty argument would make), which Claude Code would run when the file is used';
  // @ paths: skills, commands and agents are read from the session's folder (the project's top); every other file from its own folder.
  const at = leavingAt(text, isClaudeKind(v.kind) ? 0 : rel.split('/').length - 1, !isMarkdown(rel, v.kind));
  if (at !== null) return atWords(at);
  return textWhy(text, rel);
}

/** Why a memory entry can't be part of a recipe, or null. Memory files sit in Claude Code's memory folder: an @ path is read from there. */
export function memoryWhy(m: Pick<MemoryEntry, 'name' | 'description' | 'body'>): string | null {
  const text = `${m.name}\n${m.description}\n${m.body}`;
  if (text.length > TREE_LIMITS.fileBytes) return 'it is too long';
  const at = leavingAt(text, 0, false);
  return at !== null ? atWords(at) : textWhy(text, 'memory.md');
}

const atWords = (tok: string) => `it has "@${tok.length > 60 ? `${tok.slice(0, 60)}…` : tok}", which Claude Code could read as a file outside the project or a private one (an @ path starting with ~ or /, climbing out with .., going into a dot folder or file, or naming a key, password or database file)`;

/* --------------------------------------------------------- Headers --------------------------------------------------------- */

/**
 * Frontmatter keys a skill, command or agent file may have. Anything else is refused: `hooks`, `mcpServers`, `allowed-tools`,
 * `tools`, `permissionMode`, `model` and the like change what a session in the new project may run or reach.
 */
export const FRONTMATTER_ALLOWED = new Set(['name', 'description', 'argument-hint', 'argument_hint', 'license', 'version', 'metadata', 'compatibility']);
/** Line breaks other than LF: YAML reads some as line ends (CR, NEL, LS, PS), text tools others (VT, FF). Refused outright. */
const NON_LF_BREAK = /[\r\u000b\u000c\u0085\u2028\u2029]/;
export const HEADER_MAX = 16 * 1024;

type Header = { none: true } | { why: string } | { doc: Document.Parsed };

/**
 * Read a file's header the strict way. A file that starts with a `---` line has a header (up to the next `---` line); one that
 * doesn't, has none. It must not be over 16 KB, hold a non-LF line break, or hold `---` anywhere inside (Claude Code ends a
 * header at the first one); it is parsed by the yaml package, YAML 1.2 core schema, strict, unique keys, no merge, one
 * document, no error or warning. Something that looks like a header but doesn't start exactly `---` + LF is not trusted.
 */
function readHeader(text: string): Header {
  const t = text.replace(/^\uFEFF/, '');
  const unsure = (why: string) => ({ why: `its header ${why}, so it is not applied` });
  if (!/^---[ \t]*\n/.test(t)) return /^\s*---/.test(t) ? unsure('does not start the way a header must (a line with only ---)') : { none: true };
  const close = /\n---[ \t]*(?=\n|$)/.exec(t);
  if (!close) return unsure('is not closed by a line with only ---');
  const header = t.slice(0, close.index);
  if (header.length > HEADER_MAX) return unsure(`is longer than ${HEADER_MAX / 1024} KB`);
  if (NON_LF_BREAK.test(header)) return unsure('has a line break other than a plain newline');
  if (header.slice(3).includes('---')) return unsure('has --- inside it, where Claude Code would end it');
  let docs: Document.Parsed[];
  try {
    const d = parseAllDocuments(header, { schema: 'core', version: '1.2', strict: true, uniqueKeys: true, merge: false, prettyErrors: false });
    docs = (Array.isArray(d) ? d : [d]) as Document.Parsed[];
  } catch { return unsure('can\'t be read as YAML'); }
  if (docs.length !== 1) return unsure('holds more than one YAML document');
  const doc = docs[0];
  if (doc.errors.length || doc.warnings.length) return unsure(`can't be read as YAML (${(doc.errors[0] ?? doc.warnings[0]).code})`);
  return { doc };
}

/** Why a skill's, command's or agent's header can't come with a recipe, or null (no header, or only allowed keys). */
export function headerWhy(text: string): string | null {
  const h = readHeader(text);
  if ('none' in h) return null;
  if ('why' in h) return h.why;
  const unsure = (why: string) => `its header ${why}, so it is not applied`;
  const root = h.doc.contents;
  if (root === null || (isScalar(root) && root.value === null && !root.anchor && !root.tag)) return null; // an empty header
  if (!isMap(root)) return unsure('is not a list of keys and values');
  let refused: string | null = null;
  visit(h.doc, {
    Alias: () => { refused ??= 'uses an alias (*name)'; return visit.BREAK; },
    Node: (_k, n) => {
      if ((n as { anchor?: string }).anchor) { refused ??= 'uses an anchor (&name)'; return visit.BREAK; }
      const tag = (n as { tag?: string }).tag;
      if (tag && !/^tag:yaml\.org,2002:(str|map|seq|int|float|bool|null)$/.test(tag)) { refused ??= 'uses a tag (!name)'; return visit.BREAK; }
      return undefined;
    },
    Pair: (_k, p) => { if (isScalar(p.key) && p.key.value === '<<') { refused ??= 'uses a merge key (<<)'; return visit.BREAK; } return undefined; },
  });
  if (refused) return unsure(refused);
  for (const pair of root.items) {
    const k = pair.key;
    if (!isScalar(k) || typeof k.value !== 'string') return unsure('has a key that is not plain text');
    if (!FRONTMATTER_ALLOWED.has(k.value)) return `its header sets "${k.value}", which changes what a session may run or reach (a recipe's files may set only ${[...FRONTMATTER_ALLOWED].join(', ')})`;
  }
  return null;
}

/** A header's top-level text values (name, description ...), or null when there is none or it can't be read. For the recipe's test. */
export function headerFields(text: string): Record<string, string> | null {
  const h = readHeader(text);
  if (!('doc' in h)) return null;
  const root = h.doc.contents;
  if (!isMap(root)) return null;
  const out: Record<string, string> = Object.create(null);
  for (const p of root.items) if (isScalar(p.key) && typeof p.key.value === 'string' && isScalar(p.value) && typeof p.value.value === 'string') out[p.key.value] = p.value.value;
  return out;
}

/* ------------------------------------------------------- Shell lines ------------------------------------------------------- */

/** An argument Claude Code fills in when a command or skill is used ($ARGUMENTS, $ARGUMENTS[0], $1, ${1}, ${CLAUDE_SKILL_DIR}, $name). */
const ARG_REF = /\$(?:ARGUMENTS(?:\[\d{1,6}\])?|\{[^}\s]{0,64}\}|\d{1,6}|[A-Za-z_]\w{0,64})/g;

/** `` !` `` anywhere, or a run of three or more backticks followed (after spaces or tabs) by `!`. One pass. */
function shellIn(t: string): boolean {
  if (t.includes('!`')) return true;
  let i = t.indexOf('```');
  while (i !== -1) {
    let j = i;
    while (j < t.length && t.charCodeAt(j) === 96) j++;
    let k = j;
    while (k < t.length && (t[k] === ' ' || t[k] === '\t')) k++;
    if (t[k] === '!') return true;
    i = t.indexOf('```', j);
  }
  return false;
}

/**
 * Would Claude Code run a shell line from this text when it is used as a command or skill? Its own rules (read from its
 * program) are `` (?<=^|\s)!`…` `` and ```` ```!…``` ````; this is wider on purpose: any `` !` `` (no space or closing backtick
 * needed) and a fence with spaces before the `!`, on the text as written AND with every argument taken out, since an argument
 * that is empty when the command is used turns `$1!`x``, `!$1`x`` and ```` ```$1! ```` into one. Linear.
 */
export function shellLine(text: string): boolean {
  if (!text.includes('!')) return false;
  if (shellIn(text)) return true;
  if (!text.includes('$')) return false;
  const bare = text.replace(ARG_REF, '');
  return bare !== text && shellIn(bare);
}

/* -------------------------------------------------------- @ paths -------------------------------------------------------- */

/** JavaScript's \s, as Claude Code's token rule uses it. */
function isWs(c: number): boolean {
  return (c >= 9 && c <= 13) || c === 32 || c === 0xa0 || c === 0x1680 || (c >= 0x2000 && c <= 0x200a) || c === 0x2028 || c === 0x2029 || c === 0x202f || c === 0x205f || c === 0x3000 || c === 0xfeff;
}
/** Characters stripped from the front of a token for a second reading (Claude Code may drop some of them; any doubt is a refusal). */
const LEAD_PUNCT = new Set('#%^&*()"\'<>[]{}!,;:=+?`|'.split(''));
const QUOTED_MAX = 1024;

/** How deep a walk must start so that these path parts never climb above it ('..' up one, '.' and '' stay, any other down one). */
const needOf = (part: string, after: number) => (part === '..' ? after + 1 : part === '.' || part === '' ? after : Math.max(0, after - 1));

/** A path part that names a dot folder or file ('.' and '..' are not). */
const dotPart = (part: string) => part.startsWith('.') && part !== '.' && part !== '..';
/** Trailing punctuation a sentence may put after a name (`@.env.`, `(@x.pem)`). */
const TRAIL = /[)\]}>.,;:!?'"`]+$/;
const SSH_KEY = /^id_(rsa|dsa|ecdsa|ed25519)(\.pub)?$/i;
/** Does a last path part name a key, password or database file? Names over 255 characters can't be files, so aren't read.
 *  Every private name has a dot in it, "credentials" or starts with id_: anything else is answered without the regex. */
const privateLast = (part: string) => part.length <= 255 && (part.includes('.') || /credential|^id_/i.test(part)) && (PRIVATE_NAME.test(part) || PRIVATE_NAME.test(part.replace(TRAIL, '')) || dotPart(part.replace(TRAIL, '')));

/**
 * Does this path, read from a folder `depth` below the top, leave it (starts with ~ or /, or climbs above), or go where a
 * recipe never points Claude (a dot folder or file, a key or database file)? For short texts.
 */
function pathLeaves(p: string, depth: number): boolean {
  if (p.startsWith('~') || p.startsWith('/')) return true;
  const parts = p.split('/');
  if (parts.some(dotPart) || privateLast(parts[parts.length - 1])) return true;
  let need = 0;
  for (let i = parts.length - 1; i >= 1; i--) need = needOf(parts[i], need);
  if (parts[0].includes('$') && need > 0) return true; // a variable first part: the rest is read from the top
  return needOf(parts[0], need) > depth;
}

/**
 * The first `@` path in the text that leaves the folder it is read from, or null. Claude Code's token rule, read out of its
 * program, is `(?:^|\s)@((?:[^\s\\]|\\ )+)`: after an `@`, characters up to unescaped whitespace, where `\ ` is a space and a
 * bare backslash ends it. Here ANY `@` starts one (markdown starts a new text piece after `**x**`, a link or a code span, so
 * "after whitespace" can follow almost anything), and each is read three ways: as written, with leading punctuation dropped,
 * and as a quoted path (`@"a b/../../x"`). A reading leaves when it starts with `~` or `/`, or its `..` parts climb above
 * `depth` (the folder's depth below the project's top). `source`: in a non-markdown file, an `@` right after an unescaped
 * quote is not a start (markdown never begins a text piece there), so `import x from '@/x'` stays.
 *
 * Linear: the text is read once into runs of token characters; within a run, what each suffix needs is worked out once from
 * the right, so a run of many `@`s costs no more than its length.
 */
export function leavingAt(text: string, depth: number, source: boolean): string | null {
  if (!text.includes('@')) return null;
  const n = text.length;
  let i = 0;
  while (i < n) {
    // Skip to the start of a run of token characters.
    const c = text.charCodeAt(i);
    if (isWs(c) || (c === 92 && text.charCodeAt(i + 1) !== 32)) { i++; continue; }
    // Find the run's end first; only a run holding an @ is read into decoded characters (and where each came from).
    const runStart = i;
    let hasAt = false;
    while (i < n) {
      const d = text.charCodeAt(i);
      if (d === 92) { if (text.charCodeAt(i + 1) === 32) { i += 2; continue; } break; }
      if (isWs(d)) break;
      if (d === 64) hasAt = true;
      i++;
    }
    if (!hasAt) continue;
    const codes = new Uint16Array(i - runStart);
    const from = new Int32Array(i - runStart);
    let L = 0;
    for (let j = runStart; j < i;) {
      from[L] = j;
      if (text.charCodeAt(j) === 92) { codes[L++] = 32; j += 2; } else { codes[L++] = text.charCodeAt(j); j++; }
    }
    const bad = runLeaves(text, codes.subarray(0, L), from.subarray(0, L), depth, source);
    if (bad !== null) return bad;
  }
  return null;
}

const SLASH = 47, DOT = 46, AT = 64, TILDE = 126;
/** Characters stripped from the front of a token for a second reading, as char codes. */
const LEAD = new Set([...LEAD_PUNCT].map((c) => c.charCodeAt(0)));

function runLeaves(text: string, codes: Uint16Array, from: Int32Array, depth: number, source: boolean): string | null {
  const L = codes.length;
  /** What the part [s, e) is to a path walk: '..', '.', '' or any other name ('x'). */
  const partKind = (s: number, e: number) => (e - s === 2 && codes[s] === DOT && codes[s + 1] === DOT ? '..' : e - s === 1 && codes[s] === DOT ? '.' : e === s ? '' : 'x');
  // For every position k: segEnd[k], where its path part ends (the next '/' or the run's end), and needAfter[k], the need of
  // the parts after that one. One pass from the right: at each '/', the part just passed is folded into `after`.
  const segEnd = new Int32Array(L);
  const needAfter = new Int32Array(L);
  let end = L;
  let after = 0;
  // dollar[k]: a '$' between k and the end of its part. A first part holding one may be an argument or a variable Claude Code
  // fills in with a full path (${CLAUDE_SKILL_DIR}): the parts after it are then read from the top, so their '..' must not climb.
  const dollar = new Uint8Array(L + 1);
  // dotAfter[k]: a part after the one holding k starts with a dot (and isn't '.' or '..').
  const dotAfter = new Uint8Array(L);
  let dotSeen = 0;
  for (let k = L - 1; k >= 0; k--) {
    if (codes[k] === SLASH) {
      const kind = partKind(k + 1, end);
      if (kind === 'x' && codes[k + 1] === DOT) dotSeen = 1;
      after = needOf(kind, after); end = k;
    }
    segEnd[k] = end;
    needAfter[k] = after;
    dotAfter[k] = dotSeen;
    dollar[k] = codes[k] === 36 || (k + 1 < end && dollar[k + 1]) ? 1 : 0;
  }
  // The run's last part (after its last '/'), the name every suffix ends in, checked ONCE for a private name: its last 255
  // characters (a longer name can't be a file). A suffix's own name is a tail of it, and the private patterns that hold for a
  // tail (a key or database ending, "credentials", "secrets.") hold for the whole tail too; the ones anchored at the start
  // are dot names (refused as dot parts) and the id_rsa family, checked per suffix below on at most 24 characters.
  let lastStart = L;
  while (lastStart > 0 && codes[lastStart - 1] !== SLASH) lastStart--;
  const lastPrivate = privateLast(String.fromCharCode(...codes.subarray(Math.max(lastStart, L - 255), L)));
  /** Does the suffix starting at s leave? */
  const leaves = (s: number) => {
    if (s >= L) return false;
    if (codes[s] === TILDE || codes[s] === SLASH) return true;
    if (dollar[s] && needAfter[s] > 0) return true;
    const kind = partKind(s, segEnd[s]);
    // A dot folder or file on the way (@.env, @.git/config, @a/.ssh/id), or a private name at the end (@secrets/x.pem).
    if ((kind === 'x' && codes[s] === DOT) || dotAfter[s]) return true;
    if (lastPrivate && (s < lastStart || L - s <= 255)) return true;
    if (s >= lastStart && L - s <= 24 && SSH_KEY.test(String.fromCharCode(...codes.subarray(s, L)).replace(TRAIL, ''))) return true;
    return needOf(kind, needAfter[s]) > depth;
  };
  const tok = (s: number) => String.fromCharCode(...codes.subarray(s, Math.min(L, s + 80)));
  for (let a = 0; a < L; a++) {
    if (codes[a] !== AT) continue;
    const at = from[a];
    if (source && at > 0) {
      const q = text[at - 1];
      if ((q === '"' || q === '\'') && (at < 2 || text[at - 2] !== '\\')) continue;
    }
    const s = a + 1;
    if (s >= L) continue;
    if (leaves(s)) return tok(s);
    // Leading punctuation dropped: never crosses a '/', so it is a suffix within the same part.
    let p = s;
    while (p < L && LEAD.has(codes[p])) p++;
    if (p > s && leaves(p)) return tok(s);
    // A quoted path, read in the text as written (spaces allowed), up to its closing quote, a line end or 1024 characters.
    const q = codes[s];
    if (q === 34 || q === 39) {
      const start = from[s] + 1;
      let e = start;
      while (e < text.length && e - start < QUOTED_MAX && text.charCodeAt(e) !== q && text.charCodeAt(e) !== 10) e++;
      if (pathLeaves(text.slice(start, e), depth)) return tok(s);
    }
  }
  return null;
}

/* ------------------------------------------------- Dumps, passwords, keys ------------------------------------------------- */

/** In a .sql file, any of these is a dump. */
const SQL_DATA = /\bINSERT\s+INTO\b|\bCOPY\s{1,10}\S{1,100}(?:\s{1,10}\([^)]{0,2000}\))?\s{1,10}FROM\s{1,10}stdin\b|\bLOCK\s+TABLES\b/i;
/** The dump tools' own marks, in any file. Every repeat is bounded and next to a class it doesn't overlap. */
const DUMP_MARK = /--[ \t]{0,10}(?:MySQL|MariaDB|PostgreSQL) (?:database )?dump|\/\*!\d{5}|\bLOCK\s{1,10}TABLES\b|\bCOPY\s{1,10}\S{1,100}(?:\s{1,10}\([^)]{0,2000}\))?\s{1,10}FROM\s{1,10}stdin\b/i;
const INSERT_AT = /\bINSERT\s{1,10}INTO\b/gi;
/** 20 or more INSERT statements that aren't prepared ones (no "?" before the next one, within 300 characters) are a dump. */
export const MANY_INSERTS = 20;
/** A line this long holding INSERT INTO in its first 8 KB is a dump (one-line dumps run to megabytes). */
const LONG_LINE = 8192;

const isSpace = (c: number) => c === 32 || (c >= 9 && c <= 13);
const skipSpace = (t: string, i: number, limit: number) => { while (i < limit && isSpace(t.charCodeAt(i))) i++; return i; };
const isDigit = (c: number) => c >= 48 && c <= 57;
const isWordChar = (c: number) => isDigit(c) || (c >= 65 && c <= 90) || (c >= 97 && c <= 122) || c === 95;

/**
 * Read one row `( … )` from i (at the "("), not past `limit`, minding quotes (backslash escapes, doubled quotes) and nested
 * brackets. Its end, whether it holds a literal (a quoted string or a number) and whether it holds a placeholder (?, $1, :name).
 */
function readRow(t: string, i: number, limit: number): { end: number; literal: boolean; placeholder: boolean } | null {
  let depth = 0;
  let quote = 0;
  let literal = false;
  let placeholder = false;
  for (let j = i; j < limit; j++) {
    const c = t.charCodeAt(j);
    if (quote) {
      if (c === 92) j++;
      else if (c === quote) { if (t.charCodeAt(j + 1) === quote) j++; else quote = 0; }
      continue;
    }
    if (c === 39 || c === 34) { quote = c; literal = true; } else if (c === 63) placeholder = true;
    else if ((c === 36 && isDigit(t.charCodeAt(j + 1))) || (c === 58 && /[A-Za-z_]/.test(t[j + 1] ?? ''))) { placeholder = true; j++; while (j + 1 < limit && isWordChar(t.charCodeAt(j + 1))) j++; }
    else if (isDigit(c) && !isWordChar(t.charCodeAt(j - 1))) literal = true;
    else if (c === 40) depth++;
    else if (c === 41) { depth--; if (depth === 0) return { end: j + 1, literal, placeholder }; }
  }
  return null;
}

/** After an INSERT INTO ending at `from`: a multi-row insert of literal values, `VALUES (…), (`, read before `limit`. */
function multiRow(t: string, from: number, limit: number): boolean {
  const head = t.slice(from, Math.min(limit, from + 1200)); // the table name and a column list
  const v = /\bVALUES?\s{0,200}\(/i.exec(head);
  if (!v) return false;
  const open = from + v.index + v[0].length - 1;
  const row = readRow(t, open, limit);
  if (!row || !row.literal || row.placeholder) return false;
  let i = skipSpace(t, row.end, limit);
  if (t[i] !== ',') return false;
  i = skipSpace(t, i + 1, limit);
  return t[i] === '(';
}

function insertDump(t: string): boolean {
  const starts: Array<[number, number]> = [];
  INSERT_AT.lastIndex = 0;
  let m: RegExpExecArray | null;
  let plain = 0;
  // Each statement is read only up to the next one, so the whole text is read about once.
  const check = (k: number, next: number) => {
    const [, end] = starts[k];
    if (!t.slice(end, Math.min(next, end + 300)).includes('?') && ++plain >= MANY_INSERTS) return true;
    return multiRow(t, end, next);
  };
  while ((m = INSERT_AT.exec(t))) {
    starts.push([m.index, m.index + m[0].length]);
    if (starts.length > 1 && check(starts.length - 2, m.index)) return true;
  }
  if (starts.length && check(starts.length - 1, t.length)) return true;
  if (!starts.length) return false;
  let lineStart = 0;
  while (lineStart < t.length) {
    let e = t.indexOf('\n', lineStart);
    if (e === -1) e = t.length;
    if (e - lineStart > LONG_LINE && /\bINSERT\s{1,10}INTO\b/i.test(t.slice(lineStart, lineStart + LONG_LINE))) return true;
    lineStart = e + 1;
  }
  return false;
}

/** A database or login password written in a call or a setting. Bounded; neighbouring classes don't overlap. */
const DB_PASSWORD = new RegExp([
  String.raw`new\s{1,10}PDO\s{0,10}\([^),]{0,300},[^),]{0,300},\s{0,10}['"][^'"]{1,200}['"]`,
  // mysqli_connect(host, user, 'pass'), mysqli_real_connect($link, host, user, 'pass'), new mysqli(host, user, 'pass')
  String.raw`(?:mysqli_connect|mysqli_real_connect|new\s{1,10}mysqli|pg_connect)\s{0,10}\((?:[^,)]{0,200},){2,3}\s{0,10}['"][^'"\s][^'"]{0,200}['"]`,
  String.raw`\bpassword=[^\s'";&]{3,200}`,
  String.raw`\b(?:password|passwd|pwd)['"]?\s{0,10}(?:=>|[=:])\s{0,10}['"][^'"\s]{3,200}['"]`,
].join('|'), 'i');
const DB_WORDS = ['DATABASE', 'MARIADB', 'POSTGRES', 'MYSQL', 'PGSQL', 'PDO', 'SQL', 'DB', 'PG'];
const IDENT = /\w+/g;
/** What follows a password setting's name: an optional quote, =, =>, : or a comma (define('X', 'y')), then a value of 3+. */
const VALUE_AFTER = /['"]?\s{0,10}(?:=>|[=:,])\s{0,10}['"]?[^\s'";)]{3}/y;

/** Does a name say it is a database password (APP_DB_PASSWORD, dbPassword, MYSQL_ROOT_PWD, DBPWD)? Split into words, never a regex over the text. */
function dbPasswordName(id: string): boolean {
  const words = id.split('_').flatMap((p) => p.split(/(?<=[a-z0-9])(?=[A-Z])/)).filter(Boolean).map((w) => w.toUpperCase());
  for (let i = 0; i < words.length; i++) {
    const db = DB_WORDS.find((d) => words[i].startsWith(d));
    if (!db) continue;
    if (/PASS|PWD|SECRET/.test(words[i].slice(db.length))) return true;
    for (let j = i + 1; j < words.length; j++) if (/PASS|PWD|SECRET/.test(words[j])) return true;
  }
  return false;
}

function dbVarPassword(t: string): boolean {
  if (!/pass|pwd|secret/i.test(t)) return false;
  IDENT.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = IDENT.exec(t))) {
    const id = m[0];
    if (id.length > 120 || !/pass|pwd|secret/i.test(id)) continue;
    VALUE_AFTER.lastIndex = m.index + id.length;
    if (VALUE_AFTER.test(t) && dbPasswordName(id)) return true;
  }
  return false;
}

/** Why a text looks like a database dump or holds a database login, or null. */
export function dbWhy(text: string, rel: string): string | null {
  if (/\.sql$/i.test(rel)) { if (SQL_DATA.test(text)) return 'it looks like a database dump'; }
  else if (DUMP_MARK.test(text) || insertDump(text)) return 'it looks like a database dump';
  if (DB_PASSWORD.test(text) || dbVarPassword(text)) return 'it looks like it holds a database or login password';
  return null;
}

/** Extensions of source and markup: a one-line file of one word there (`console.log(1)`) is code, not a lone password. */
const CODE_EXT = /\.(js|mjs|cjs|jsx|ts|tsx|css|scss|html?|json|md|py|php|sh|rb|go|rs|java|c|h|cpp|sql|ya?ml|toml|xml|svg|vue|svelte)$/i;

/** What the shared secret check says about a text, in words, or null (a lone word in a source file is code, not a password). */
export const secretWhy = (text: string, rel?: string) => (looksSecret(rel && CODE_EXT.test(rel) ? `${text}\n#` : text) ? 'it looks like it holds a key or a password' : null);

/** Why a text can't be kept for its content: a database dump, a key or password, a database login. */
export function textWhy(text: string, rel: string): string | null {
  const db = dbWhy(text, rel);
  if (db?.includes('dump')) return db;
  return secretWhy(text, rel) ?? db;
}
