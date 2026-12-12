/**
 * The help check: checks Help is brought up to date with each change.
 * Node only: scripts/help-check.ts runs it (npm run help:check, ./scripts/check.sh, and
 * deploy.sh before a build); the web app never imports it.
 *
 * Coverage: every topic the manifest names, every window kind in the window list (VIEWS and HOME_VIEWS in viewKinds.ts: a
 * new kind needs its topic file but no line in the manifest) and every tab in TABS has a topic file with text
 * and (for the manifest's topics) a walk-through; every topic's front matter is valid and its id is its file's name;
 * every file or folder it covers exists; every help: link, glossary anchor and screenshot it uses resolves; and every
 * code file under the manifest's WATCHED folders is covered by some topic (or listed in NOT_IN_HELP), so no change to
 * the app's code can miss its help. A feature's own topic (`feature: <id>` in its front matter) covers only that feature's
 * folders, so editing it never stales another topic; a shared topic names the slots it explains (`slots:`), every slot is
 * named by exactly one topic, and Help draws what plugs into them by itself.
 * Freshness: a topic's stamp is a short sha256 of the files it covers. When one of them changes (or a file is added to
 * a covered folder), the stamp no longer matches and the check fails, naming the topic, the files, and the glossary
 * terms that link to the topic (the glossary has no stamp of its own, and a term may state the same limit): update the
 * topic, and whatever else in Help says the same thing, if the change affects it, then `npm run help:stamp -- <id>`
 * writes the new stamp.
 */

import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import {
  RESERVED_IDS, SECTIONS, SLOT_RE, findLinks, glossaryBody, headings, mdBlocks, parseGlossary, parseHref, parseTopic, plainInline, withStamp,
  type Glossary, type MdBlock, type ParsedTopic,
} from './format';
import { markerProblems } from './edition';
import { GROUPS, HOME_ONLY_TOPICS, HOME_TOPIC_ONLY_FILES, NOT_IN_HELP, REQUIRED_IDS, TAB_TOPICS, WATCHED, manifestPlace } from './manifest';
import { HOME_PROFILE } from '../profile/home';

/** Where everything is, from the repo's top folder. */
export const PATHS = {
  topics: 'web/src/help/topics',
  glossary: 'web/src/help/glossary.md',
  manifest: 'web/src/help/manifest.ts',
  notInHelp: 'web/src/help/notInHelp.ts',
  shots: 'docs/screenshots',
  windowList: 'web/src/win/viewKinds.ts',
  tabs: 'web/src/win/tabs.ts',
  slots: 'web/src/features/types.ts',
} as const;

export interface Finding { /** the file it is about, from the repo's top folder */ file: string; message: string }
export interface Stale {
  id: string; file: string; stamp: string; want: string;
  /** The covered files that changed since the stamp was written, when git can tell; else null (one or more of `covers`). */
  changed: string[] | null; covers: string[];
  /** The glossary terms whose definition or See: line links to this topic, A to Z: they may state what changed too. */
  terms: string[];
}
export interface Uncovered {
  /** A code file under WATCHED that no topic covers. */
  file: string;
  /** The topics that cover other files in its folder (up to 3): likely homes for it. */
  near: string[];
}
export interface CheckReport {
  topics: number; terms: number;
  /** Topic ids that must have a file and don't (the manifest's, window kinds and tabs). */
  missing: string[];
  uncovered: Uncovered[];
  errors: Finding[]; stale: Stale[]; warnings: Finding[];
  ok: boolean;
}

const read = (root: string, rel: string): string | null => { try { return fs.readFileSync(path.join(root, rel), 'utf8'); } catch { return null; } };
const isFile = (root: string, rel: string) => { try { return fs.statSync(path.join(root, rel)).isFile(); } catch { return false; } };
const isDir = (root: string, rel: string) => { try { return fs.statSync(path.join(root, rel)).isDirectory(); } catch { return false; } };
const byPath = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
/** A covers entry (or NOT_IN_HELP entry) that names a folder: it ends in "/". */
const isFolder = (entry: string) => entry.endsWith('/');
/**
 * Help's own text (the topics and the glossary) is never code a topic covers: a topic covering its own file could never
 * keep its stamp, since writing the stamp changes the file.
 */
const helpText = (rel: string) => rel.startsWith(`${PATHS.topics}/`) || rel === PATHS.glossary;
/** Tests, hidden files and Help's own text are never part of what a folder covers: they don't change what Help describes. */
const skipped = (rel: string) => /\.test\.[cm]?[jt]sx?$/.test(rel) || rel.split('/').some((part) => part.startsWith('.')) || helpText(rel);

/** Every file in a folder and the folders in it (paths from the repo's top folder), in path order; tests and hidden files aside. */
export function filesIn(root: string, folder: string): string[] {
  const out: string[] = [];
  const walk = (rel: string) => {
    let entries: fs.Dirent[];
    try { entries = fs.readdirSync(path.join(root, rel), { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      const p = `${rel}${e.name}`;
      if (e.isDirectory()) { if (!e.name.startsWith('.')) walk(`${p}/`); } else if (e.isFile() && !skipped(p)) out.push(p);
    }
  };
  walk(isFolder(folder) ? folder : `${folder}/`);
  return out.sort(byPath);
}

/** The files a topic's covers stand for: each file it lists, and every file in each folder it lists; null when one is missing. */
export function coveredFiles(root: string, covers: readonly string[]): string[] | null {
  const out = new Set<string>();
  for (const c of covers) {
    if (isFolder(c)) {
      const list = filesIn(root, c);
      if (!list.length) return null;
      for (const f of list) out.add(f);
    } else if (isFile(root, c) && !helpText(c)) out.add(c);
    else return null;
  }
  return [...out].sort(byPath);
}

/** The covers entries that can't be covered: a file that doesn't exist (or is Help's own text), or a folder with no files. */
const missingCovers = (root: string, covers: readonly string[]) => covers.filter((c) => (isFolder(c) ? !filesIn(root, c).length : !isFile(root, c) || helpText(c)));

/**
 * The window kinds in the window list, read from viewKinds.ts's source (the check can't load the web app's modules): those in
 * `VIEWS`, then the home-only ones in `HOME_VIEWS` (written `IS_CLEAN ? ({} as ...) : ({ ... } as const)`, so its entries are
 * the ones after the `:`). Each entry is a line `kind: { label: ..., color: ... },`.
 */
export function viewKinds(src: string): string[] {
  const entries = (body: string) => [...body.matchAll(/^\s*['"]?([A-Za-z_$][\w$-]*)['"]?\s*:\s*\{/gm)].map((x) => x[1]);
  const core = /export\s+const\s+VIEWS\s*=\s*\{([\s\S]*?)\}\s*as\s+const/.exec(src);
  if (!core) return [];
  const home = /export\s+const\s+HOME_VIEWS\b[^=]*=\s*[^:?]*\?[^:]*:\s*\(?\{([\s\S]*?)\}\s*as\s+const/.exec(src);
  return [...entries(core[1]), ...(home ? entries(home[1]) : [])];
}

/**
 * The keys of `SlotProps` in the feature kit's types.ts (each written `'<screen>.<spot>': ...`), read from its source: every
 * quoted key, whatever it says, so checkHelp can complain about one that isn't a slot's name (SLOT_RE). Empty when the
 * interface isn't there.
 */
export function slotNames(src: string): string[] {
  const m = /export\s+interface\s+SlotProps\s*\{([\s\S]*?)\n\}/.exec(src);
  if (!m) return [];
  return [...m[1].matchAll(/^\s*['"]([^'"\n]+)['"]\s*:/gm)].map((x) => x[1]);
}

/** A feature that ships a plugin folder of its own (a mod outside the bridge): that folder is the feature's too, so a change to
 *  the files it ships marks the feature's topic out of date. One line per feature. */
const FEATURE_MOD_FOLDERS: Readonly<Record<string, readonly string[]>> = { 'skills-pack': ['mods/codeworks-skills/'] };

/** The folders a feature's own topic may cover: `<id>` is its folder name in each of these four places. */
export const featureFolders = (id: string) => ({
  both: [`server/src/features/${id}/`, `web/src/features/${id}/`, ...(FEATURE_MOD_FOLDERS[id] ?? [])],
  home: [`server/src/homeFeatures/${id}/`, `web/src/homeFeatures/${id}/`],
});
/** A path inside some feature's folder (not the kit's own files directly under features/): its feature's id and whether it is a home-only one. */
const featureOf = (rel: string): { id: string; home: boolean } | null => {
  const m = /^(?:server|web)\/src\/(home[Ff]eatures|features)\/([^/]+)\//.exec(rel);
  return m ? { id: m[2], home: m[1] === 'homeFeatures' } : null;
};

/**
 * A feature's folders always need their own topic (`feature: <id>`): NOT_IN_HELP may not name a feature folder, a file in one,
 * or a folder that holds one. What is wrong with these entries, in plain words; empty when all is well.
 */
export function featureExemptions(root: string, entries: readonly string[]): string[] {
  const out: string[] = [];
  for (const e of entries) {
    const inside = featureOf(e);
    const held = inside ? [inside] : isFolder(e) ? filesIn(root, e).map(featureOf).filter((x): x is { id: string; home: boolean } => !!x) : [];
    if (held.length) out.push(`NOT_IN_HELP lists ${e}, which ${inside ? 'is inside' : 'holds'} the folder of the feature "${[...new Set(held.map((h) => h.id))].sort()[0]}": a feature's folders have their own topic (feature: <id>), never an exemption`);
  }
  return out;
}

/** The tabs of the top menu bar, read from tabs.ts's source (TABS: `{ id: 'home', … }`, in order). */
export function tabIds(src: string): string[] {
  const m = /export\s+const\s+TABS\b[^=]*=\s*\[([\s\S]*?)\];/.exec(src);
  if (!m) return [];
  return [...m[1].matchAll(/\bid\s*:\s*['"]([\w-]+)['"]/g)].map((x) => x[1]);
}

/**
 * A file's bytes as a stamp reads them: in a text file, every Windows line end (CR LF) counts as a Unix one (LF). The
 * repo holds LF, but a checkout that converts line ends (core.autocrlf=true, Git for Windows' default) writes CR LF, and
 * the same text must make the same stamp there. A file with a NUL byte is binary and counts byte for byte.
 */
export function canonical(data: Buffer | string): Buffer {
  const b = typeof data === 'string' ? Buffer.from(data) : data;
  if (!b.includes(0x0d) || b.includes(0)) return b;
  const out = Buffer.allocUnsafe(b.length);
  let n = 0;
  for (let i = 0; i < b.length; i++) if (b[i] !== 0x0d || b[i + 1] !== 0x0a) out[n++] = b[i];
  return out.subarray(0, n);
}

/**
 * A stamp: the first 12 hex digits of a sha256 over each covered file's path and bytes (canonical: line ends as Unix
 * ones), in path order (a folder stands for the files in it). The path is in it so that adding a file to `covers` or to
 * a covered folder (or swapping one) asks for a fresh look too.
 */
export function stampOf(files: ReadonlyArray<{ path: string; data: Buffer | string }>): string {
  const h = createHash('sha256');
  const seen = new Set<string>();
  for (const f of [...files].sort((a, b) => byPath(a.path, b.path))) {
    if (seen.has(f.path)) continue;
    seen.add(f.path);
    h.update(f.path); h.update('\0'); h.update(canonical(f.data)); h.update('\0');
  }
  return h.digest('hex').slice(0, 12);
}

/** The stamp of a topic's covered files as they are now, or null when one of them can't be read. */
export function currentStamp(root: string, covers: readonly string[]): string | null {
  const list = coveredFiles(root, covers);
  if (!list?.length) return null;
  const files: Array<{ path: string; data: Buffer }> = [];
  for (const f of list) {
    try { files.push({ path: f, data: fs.readFileSync(path.join(root, f)) }); } catch { return null; }
  }
  return stampOf(files);
}

function git(root: string, args: string[]): Buffer {
  return execFileSync('git', ['-C', root, ...args], { stdio: ['ignore', 'pipe', 'ignore'], maxBuffer: 64 * 1024 * 1024 });
}

/**
 * Which covered files changed since the stamp was written, asking git: the newest commit that put this stamp in the
 * topic file, if the covered files there make that same stamp, is when it was written; the files that differ from it
 * now (changed, added to a covered folder, or gone) are the changed ones. Null when git can't tell (not a repo, the
 * stamp never committed, or committed together with changes made after it).
 */
export function changedSinceStamp(root: string, topicFile: string, stamp: string, covers: readonly string[]): string[] | null {
  try {
    const commit = git(root, ['log', '-1', '--format=%H', `-Sstamp: ${stamp}`, '--', topicFile]).toString().trim();
    if (!/^[0-9a-f]{40,64}$/.test(commit)) return null;
    const names = new Set<string>();
    for (const c of covers) {
      if (!isFolder(c)) { names.add(c); continue; }
      for (const n of git(root, ['ls-tree', '-r', '-z', '--name-only', commit, '--', c]).toString().split('\0')) if (n && !skipped(n)) names.add(n);
    }
    const then = new Map<string, Buffer>();
    for (const n of names) { try { then.set(n, git(root, ['show', `${commit}:${n}`])); } catch { /* not in that commit */ } }
    if (stampOf([...then].map(([p, data]) => ({ path: p, data }))) !== stamp) return null;
    const now = new Set(coveredFiles(root, covers) ?? []);
    return [...new Set([...then.keys(), ...now])].sort(byPath).filter((f) => {
      if (!now.has(f) || !then.has(f)) return true;
      // Line ends as the stamp reads them: a checkout that wrote CR LF hasn't changed what git holds.
      try { return !canonical(fs.readFileSync(path.join(root, f))).equals(canonical(then.get(f)!)); } catch { return true; }
    });
  } catch { return null; }
}

/** A letter or a digit: what makes a piece of text something to read. */
const WORD = /[\p{L}\p{N}]/u;
const hasWords = (inline: string) => WORD.test(plainInline(inline));

/**
 * Whether a block has something to read, as the page shows it: a paragraph with words, a list item with words (or
 * with such a block under it), a table with a cell that has words (only the cells the page shows), a quote with such
 * a block, or a code block with text. Never a rule ("---"), an empty "- " item, an empty code block or a heading.
 */
export function blockHasText(b: MdBlock): boolean {
  switch (b.t) {
    case 'p': return hasWords(b.text);
    case 'list': return b.items.some((it) => hasWords(it.text) || it.children.some(blockHasText));
    case 'table': return [...b.head, ...b.rows.flatMap((r) => r.slice(0, b.head.length))].some(hasWords);
    case 'quote': return b.blocks.some(blockHasText);
    case 'code': return !!b.text.trim();
    default: return false;
  }
}

/**
 * Whether a top-level "## <name>" section has text under it (blockHasText), before the next "#" or "##" heading; its
 * own "###" headings alone don't count. Null when there is no such section.
 */
export function sectionHasText(md: string, name: string): boolean | null {
  const blocks = mdBlocks(md);
  const at = blocks.findIndex((b) => b.t === 'h' && b.level === 2 && plainInline(b.text).toLowerCase() === name.toLowerCase());
  if (at < 0) return null;
  for (const b of blocks.slice(at + 1)) {
    if (b.t === 'h') { if (b.level <= 2) return false; continue; }
    if (blockHasText(b)) return true;
  }
  return false;
}

interface TopicFile { file: string; fileId: string; text: string; topic: ParsedTopic }

function topicFiles(root: string): TopicFile[] {
  let names: string[] = [];
  try { names = fs.readdirSync(path.join(root, PATHS.topics)).filter((n) => n.endsWith('.md')).sort(); } catch { /* no folder yet */ }
  return names.map((n) => {
    const file = `${PATHS.topics}/${n}`;
    const text = read(root, file) ?? '';
    return { file, fileId: n.slice(0, -3), text, topic: parseTopic(text, n.slice(0, -3)) };
  });
}

/** Run the whole check over the repo at `root`. */
export function checkHelp(root: string): CheckReport {
  const errors: Finding[] = [], warnings: Finding[] = [], stale: Stale[] = [], missing: string[] = [], uncovered: Uncovered[] = [];
  const err = (file: string, message: string) => errors.push({ file, message });
  const warn = (file: string, message: string) => warnings.push({ file, message });

  const files = topicFiles(root);
  const byId = new Map<string, TopicFile>();
  for (const f of files) if (!byId.has(f.fileId)) byId.set(f.fileId, f);
  // The clean source (its home profile is the clean one) has no home-only topics: it asks for none of them (manifest.ts).
  const cleanSource = HOME_PROFILE.edition === 'clean';
  const need = (id: string) => { if (!byId.has(id) && !missing.includes(id) && !(cleanSource && HOME_ONLY_TOPICS.includes(id))) missing.push(id); };


  // The glossary, and the anchors its terms make.
  const glossaryText = read(root, PATHS.glossary);
  let glossary: Glossary | null = null;
  if (glossaryText === null) err(PATHS.glossary, 'the glossary is missing: a "## " heading for each term, its definition under it');
  else {
    glossary = parseGlossary(glossaryText);
    for (const p of glossary.problems) err(PATHS.glossary, p);
    for (const p of markerProblems(glossaryText)) err(PATHS.glossary, p);
  }
  const termAnchors = new Set(glossary?.terms.map((t) => t.anchor) ?? []);
  // Each topic → the glossary terms that link to it (their See: line, or their text), in the glossary's order.
  const termsFor = new Map<string, string[]>();
  for (const t of glossary?.terms ?? []) {
    for (const id of new Set(findLinks(t.text).map((l) => parseHref(l.href)).flatMap((h) => (h.kind === 'topic' ? [h.id] : [])))) {
      if (!termsFor.has(id)) termsFor.set(id, []);
      termsFor.get(id)!.push(t.term);
    }
  }

  // Coverage: the manifest's topics, the window kinds and the tabs of the top menu bar.
  for (const id of REQUIRED_IDS) need(id);
  const windowList = read(root, PATHS.windowList);
  const kinds = windowList === null ? [] : viewKinds(windowList);
  if (!kinds.length) err(PATHS.windowList, 'couldn\'t read the window kinds (VIEWS) from it: update viewKinds in web/src/help/helpCheck.ts');
  // A window kind needs its topic but no line in the manifest: Help lists a topic the manifest doesn't name after the listed
  // ones of its own kind (buildContent), so a window topic (kind: window) lands under Windows by itself.
  for (const k of kinds) {
    if (manifestPlace(k) && manifestPlace(k)!.group !== 'window') err(PATHS.manifest, `the window kind "${k}" is listed under ${manifestPlace(k)!.group}: move it under window, or take it out (a window kind needs no line there)`);
    need(k);
  }
  const tabsSrc = read(root, PATHS.tabs);
  const tabs = tabsSrc === null ? [] : tabIds(tabsSrc);
  if (!tabs.length) err(PATHS.tabs, 'couldn\'t read the tabs (TABS) from it: update tabIds in web/src/help/helpCheck.ts');
  for (const tab of tabs) {
    const id = Object.hasOwn(TAB_TOPICS, tab) ? TAB_TOPICS[tab] : undefined;
    if (!id) { err(PATHS.manifest, `the top menu bar's tab "${tab}" (TABS in ${PATHS.tabs}) has no topic in TAB_TOPICS: add it, with the id of the topic that explains its page`); continue; }
    if (!manifestPlace(id)) err(PATHS.manifest, `TAB_TOPICS gives the tab "${tab}" the topic "${id}", which isn't in the manifest: add it`);
    need(id);
  }

  const shotExists = (name: string) => isFile(root, `${PATHS.shots}/${name}`);
  /** Check every link and picture in some Markdown (a topic's body or the glossary), as the page shows them. */
  const checkLinks = (file: string, md: string, firstLine: number) => {
    for (const l of findLinks(md, firstLine)) {
      const where = `line ${l.line}`;
      const t = parseHref(l.href);
      if (l.image && t.kind !== 'shot') { err(file, `${where}: the picture "${l.href}" must be shot:<file name in ${PATHS.shots}/>`); continue; }
      switch (t.kind) {
        case 'bad': err(file, `${where}: the link "${l.href}" doesn't work in Help: use help:<topic id>, help:glossary#<term>, shot:<file> or an https:// address`); break;
        case 'shot': if (!shotExists(t.name)) err(file, `${where}: the screenshot ${t.name} isn't in ${PATHS.shots}/`); break;
        case 'glossary': // a missing glossary is reported once, above
          if (t.anchor && glossary && !termAnchors.has(t.anchor)) err(file, `${where}: the glossary has no term with the anchor #${t.anchor} (help:glossary#${t.anchor})`);
          break;
        case 'topic': {
          const target = byId.get(t.id);
          if (!target) err(file, `${where}: links to the topic "${t.id}", which doesn't exist (help:${t.id})`);
          else if (t.anchor && !headings(target.topic.body).some((h) => h.anchor === t.anchor)) err(file, `${where}: the topic "${t.id}" has no heading with the anchor #${t.anchor}`);
          break;
        }
        default: break;
      }
    }
  };
  if (glossary && glossaryText !== null) { const g = glossaryBody(glossaryText); checkLinks(PATHS.glossary, g.body, g.firstLine); }

  for (const f of files) {
    const t = f.topic;
    for (const p of t.problems) err(f.file, p);
    if ((RESERVED_IDS as readonly string[]).includes(f.fileId)) err(f.file, `"${f.fileId}" is Help's own page: give the topic another id`);
    const dupes = t.covers.filter((c, i) => t.covers.indexOf(c) !== i);
    for (const c of new Set(dupes)) err(f.file, `covers lists ${c} twice`);
    for (const c of new Set(t.covers)) {
      if (isFolder(c)) {
        if (!isDir(root, c)) err(f.file, `covers the folder ${c}, which doesn't exist`);
        else if (!filesIn(root, c).length) err(f.file, `covers the folder ${c}, which has no files (tests aside)`);
      } else if (!isFile(root, c)) err(f.file, isDir(root, c) ? `covers ${c}, which is a folder: write it as ${c}/` : `covers ${c}, which doesn't exist`);
      else if (helpText(c)) err(f.file, `covers ${c}, which is Help's own text, not code: take it out`);
    }
    const gone = missingCovers(root, t.covers);
    for (const s of t.screenshots) if (!shotExists(s)) err(f.file, `screenshots names ${s}, which isn't in ${PATHS.shots}/`);
    for (const p of markerProblems(f.text)) err(f.file, p);
    checkLinks(f.file, t.body, t.bodyLine);

    // Its text: something there, and a walk-through for every topic Help must have. The rest of the standard layout is only worth a look.
    const required = REQUIRED_IDS.includes(f.fileId) || kinds.includes(f.fileId) || tabs.some((tab) => Object.hasOwn(TAB_TOPICS, tab) && TAB_TOPICS[tab] === f.fileId);
    if (!t.body.trim()) err(f.file, 'it has no text after its front matter: write the topic ("# <title>", then How to open it, Walkthrough, What each part does, Tips and limits, Related)');
    else {
      const walkthrough = sectionHasText(t.body, 'Walkthrough');
      if (required && walkthrough === null) err(f.file, 'no "## Walkthrough" section: every window and feature has its walk-through, step by step');
      else if (walkthrough === false) (required ? err : warn)(f.file, 'its "## Walkthrough" section is empty');
      const hs = headings(t.body);
      const h1 = hs.find((h) => h.level === 1);
      if (!h1) warn(f.file, `the text doesn't start with "# ${t.title}"`);
      else if (h1.text !== t.title) warn(f.file, `its heading "# ${h1.text}" differs from its title "${t.title}"`);
      for (const s of SECTIONS) {
        if (required && s === 'Walkthrough') continue; // an error above when it is missing
        if (!hs.some((h) => h.level === 2 && h.text.toLowerCase() === s.toLowerCase())) warn(f.file, `no "## ${s}" section`);
      }
    }

    // A window kind's topic shows under Windows: its own kind says so when the manifest doesn't list it.
    if (kinds.includes(f.fileId) && !manifestPlace(f.fileId) && !t.problems.some((p) => /\bkind\b/.test(p)) && t.kind !== 'window') {
      err(f.file, `"${f.fileId}" is a window kind (${PATHS.windowList}), so its topic says "kind: window" (it says ${t.kind})`);
    }

    // A feature's own topic covers that feature's folders and nothing else.
    if (t.feature) {
      const fo = featureFolders(t.feature);
      if (f.fileId !== t.feature && !kinds.includes(f.fileId)) err(f.file, `it is the topic of the feature "${t.feature}", so its id is "${t.feature}" (or, for a window the feature adds, that window kind's id from ${PATHS.windowList}), not "${f.fileId}"`);
      if (t.slots.length) err(f.file, `slots belongs to the shared topic of a screen, not to the topic of a feature (${t.feature}): take it out`);
      const others = files.filter((o) => o !== f && o.topic.feature === t.feature).map((o) => o.fileId);
      if (others.length && [f.fileId, ...others].sort()[0] === f.fileId) err(f.file, `the feature "${t.feature}" has more than one topic (${[f.fileId, ...others].sort().join(' and ')}): one topic per feature`);
      if (t.edition === 'home' && t.covers.some((c) => fo.both.some((a) => c === a || c.startsWith(a)))) err(f.file, `it says "edition: home" but covers ${fo.both.join(' and ')}, which both editions have: only a home-only feature's topic says it`);
      const allowed = [...fo.both, ...fo.home];
      if (!t.covers.length) err(f.file, `it is the topic of the feature "${t.feature}", so covers lists its folders: ${fo.both.join(' and ')}`);
      for (const c of new Set(t.covers)) {
        if (!allowed.some((a) => c === a || c.startsWith(a))) err(f.file, `covers ${c}, but it is the topic of the feature "${t.feature}", which covers only its own folders (${allowed.join(', ')}): a shared file belongs to the shared topic that describes it`);
        else if (fo.home.some((a) => c === a || c.startsWith(a)) && t.edition !== 'home') err(f.file, `covers ${c}, a home-only feature's folder, so the topic says "edition: home"`);
      }
    } else {
      for (const c of new Set(t.covers)) {
        const inside = featureOf(c);
        if (inside) { err(f.file, `covers ${c}, inside the folder of the feature "${inside.id}": only that feature's own topic (feature: ${inside.id}) covers its folders`); continue; }
        // A parent folder (web/src/features/, server/src/, web/src/) holds every feature's folder too: it would stale with each of them.
        if (isFolder(c)) {
          const held = [...new Set(filesIn(root, c).map(featureOf).filter((x): x is { id: string; home: boolean } => !!x).map((x) => x.id))].sort();
          if (held.length) err(f.file, `covers the folder ${c}, which holds the folder${held.length > 1 ? 's' : ''} of the feature${held.length > 1 ? 's' : ''} ${held.map((x) => `"${x}"`).join(', ')}: list the files you mean, or a folder with no feature folder in it (a feature's folders are covered by its own topic only)`);
        }
      }
    }

    // Things worth a look that don't fail the check.
    const place = manifestPlace(t.id);
    const placedByItself = kinds.includes(f.fileId) || !!t.feature; // a window kind's topic and a feature's own need no manifest line
    if (!place && !placedByItself && !(RESERVED_IDS as readonly string[]).includes(t.id)) warn(f.file, `"${t.id}" isn't in manifest.ts, so the contents show it after the listed ${t.kind} topics`);
    else if (place && !t.problems.some((p) => /\bkind\b/.test(p)) && place.group !== t.kind) {
      warn(f.file, `kind is ${t.kind}, but manifest.ts lists it under ${GROUPS.find((g) => g.id === place.group)!.label} (${place.group}), where the contents show it`);
    }

    // Freshness: only for a topic whose covered files are all there (a missing one is an error above).
    // Named by its file (what npm run help:stamp -- <id> looks for).
    if (t.covers.length && !gone.length && !t.problems.some((p) => p.startsWith('stamp'))) {
      const want = currentStamp(root, t.covers);
      if (want && t.stamp !== want) {
        stale.push({
          id: f.fileId, file: f.file, stamp: t.stamp, want, changed: t.stamp ? changedSinceStamp(root, f.file, t.stamp, t.covers) : null,
          covers: [...new Set(t.covers)], terms: termsFor.get(f.fileId) ?? [],
        });
      }
    }
  }

  // Slots: each topic's `slots:` names real slots, and every slot of the feature kit is named by exactly one topic (Help draws
  // "What plugs in here" for it from the features themselves, so the shared topic is never edited when a feature plugs in).
  const slotSrc = read(root, PATHS.slots);
  const slotKeys = slotSrc === null ? [] : slotNames(slotSrc);
  if (!slotKeys.length) err(PATHS.slots, slotSrc === null ? 'the feature kit\'s types are missing: every slot (SlotProps) has to be read from here' : 'couldn\'t read the slots (SlotProps) from it: update slotNames in web/src/help/helpCheck.ts');
  for (const k of slotKeys) if (!SLOT_RE.test(k)) err(PATHS.slots, `"${k}" in SlotProps isn't a slot's name: write it <screen>.<spot>, like changes.tab`);
  const slotList = slotKeys.filter((k) => SLOT_RE.test(k));
  const claimed = new Map<string, string[]>();
  for (const f of files) {
    for (const sl of new Set(f.topic.slots)) {
      if (slotList.length && !slotList.includes(sl)) err(f.file, `slots names ${sl}, which is no slot (the slots are in SlotProps, ${PATHS.slots})`);
      if (f.topic.edition) err(f.file, `slots names ${sl}, but the topic is only for the ${f.topic.edition} edition: a slot's topic is in both, since the other edition's Help would have nothing to explain it`);
      if (!claimed.has(sl)) claimed.set(sl, []);
      claimed.get(sl)!.push(f.fileId);
    }
  }
  for (const [sl, ids] of claimed) if (ids.length > 1) err(PATHS.topics, `the slot ${sl} is named by ${ids.join(' and ')}: one topic explains each slot`);
  for (const sl of slotList) if (!claimed.has(sl)) err(PATHS.slots, `the slot ${sl} is named by no topic: add it to "slots:" in the front matter of the topic of the screen it is on`);

  // Every code file under WATCHED: covered by a topic (as a file, or in a covered folder), or in NOT_IN_HELP.
  const covered = new Set<string>();
  const near = new Map<string, Set<string>>(); // a folder → the topics covering files in it
  for (const f of files) {
    for (const c of new Set(f.topic.covers)) {
      for (const p of isFolder(c) ? filesIn(root, c) : [c]) {
        // A file in a feature's folder counts only for that feature's own topic (a parent folder's cover doesn't reach it).
        const inFeature = featureOf(p);
        if (inFeature && f.topic.feature !== inFeature.id) continue;
        covered.add(p);
        const dir = p.slice(0, p.lastIndexOf('/') + 1);
        if (!near.has(dir)) near.set(dir, new Set());
        near.get(dir)!.add(f.fileId);
      }
    }
  }
  const exempt = Object.keys(NOT_IN_HELP);
  for (const e of exempt) if (!(isFolder(e) ? isDir(root, e) : isFile(root, e))) warn(PATHS.notInHelp, `NOT_IN_HELP lists ${e}, which doesn't exist: take it out`);
  for (const m of featureExemptions(root, exempt)) err(PATHS.notInHelp, m);
  for (const w of WATCHED) {
    for (const p of filesIn(root, w)) {
      if (covered.has(p) || exempt.some((e) => (isFolder(e) ? p.startsWith(e) : p === e))) continue;
      if (cleanSource && HOME_TOPIC_ONLY_FILES.includes(p)) continue;
      const homes = [...(near.get(p.slice(0, p.lastIndexOf('/') + 1)) ?? [])].sort();
      uncovered.push({ file: p, near: homes.length <= 3 ? homes : [] });
    }
  }
  uncovered.sort((a, b) => byPath(a.file, b.file));

  return {
    topics: files.length, terms: glossary?.terms.length ?? 0, missing, uncovered, errors, stale, warnings,
    ok: !missing.length && !uncovered.length && !errors.length && !stale.length,
  };
}

/** The report as the owner's sessions read it: what is wrong, file by file, and what to do. */
export function formatReport(r: CheckReport): string {
  const out: string[] = [];
  const byFile = (list: Finding[]) => {
    const m = new Map<string, string[]>();
    for (const f of list) { if (!m.has(f.file)) m.set(f.file, []); m.get(f.file)!.push(f.message); }
    return m;
  };
  if (r.missing.length) {
    out.push(`Missing topics (${r.missing.length}): write ${PATHS.topics}/<id>.md for each of these ids:`);
    out.push(`  ${r.missing.join(', ')}`);
    out.push('');
  }
  if (r.uncovered.length) {
    out.push(`Code no help topic covers (${r.uncovered.length}): add each file, or its folder (with a / at the end), to the covers of the`);
    out.push('topic that describes it, then run npm run help:stamp -- <that topic\'s id>; or, if nothing in Help should describe it,');
    out.push(`list it in NOT_IN_HELP in ${PATHS.notInHelp} with the reason:`);
    for (const u of r.uncovered) out.push(`  ${u.file}${u.near.length ? ` (the topics covering its folder: ${u.near.join(', ')})` : ''}`);
    out.push('');
  }
  if (r.errors.length) {
    out.push(`Coverage problems (${r.errors.length}):`);
    for (const [file, msgs] of byFile(r.errors)) { out.push(`  ${file}`); for (const m of msgs) out.push(`    - ${m}`); }
    out.push('');
  }
  if (r.stale.length) {
    out.push(`Help topics out of date (${r.stale.length}):`);
    for (const s of r.stale) {
      const what = !s.stamp ? `it has no stamp yet, so nobody has checked it against ${s.covers.join(', ')}`
        : s.changed?.length ? `${s.changed.join(', ')} changed since the topic was last checked`
          : `one or more of the files it covers changed since it was last checked: ${s.covers.join(', ')}`;
      out.push(`  ${s.id} (${s.file}): ${what}.`);
      out.push(`    Update the topic if the change affects it, then run: npm run help:stamp -- ${s.id}`);
      if (s.terms.length) out.push(`    Glossary terms that link to it, which may say the same thing: ${s.terms.join(', ')}`);
    }
    out.push(`  Other topics and the glossary may state the same value or name: before stamping, search them for the old one`);
    out.push(`  (grep -rn "<old value>" ${PATHS.topics} ${PATHS.glossary}) and correct every place that says it.`);
    out.push('');
  }
  if (r.warnings.length) {
    out.push(`Worth a look (not failing the check, ${r.warnings.length}):`);
    for (const [file, msgs] of byFile(r.warnings)) { out.push(`  ${file}`); for (const m of msgs) out.push(`    - ${m}`); }
    out.push('');
  }
  const n = (k: number, one: string, many = `${one}s`) => `${k} ${k === 1 ? one : many}`;
  out.push(`help check: ${n(r.topics, 'topic')}, ${n(r.terms, 'glossary term')}; ${n(r.missing.length, 'missing topic')}, `
    + `${n(r.uncovered.length, 'file')} no topic covers, ${n(r.errors.length, 'coverage problem')}, ${r.stale.length} out of date: ${r.ok ? 'PASSED' : 'FAILED'}`);
  return out.join('\n');
}

export interface StampResult { stamped: Array<{ id: string; stamp: string; was: string }>; problems: string[] }

/** The front matter and text a topic file reads as, the stamp and its problems aside: stamping must leave it all as it was. */
const sameApartFromStamp = (a: ParsedTopic, b: ParsedTopic) => JSON.stringify({ ...a, stamp: '', problems: a.problems.filter((p) => !p.startsWith('stamp')) })
  === JSON.stringify({ ...b, stamp: '', problems: b.problems.filter((p) => !p.startsWith('stamp')) });

/**
 * Write fresh stamps: for the topics named (ids), or every topic ('all'). A topic whose covered files aren't all there,
 * or that has no stamp line, isn't stamped (its problem is returned instead); the others are. A rewrite that wouldn't
 * read back as the same topic with the new stamp is never written.
 */
export function stampTopics(root: string, which: readonly string[] | 'all'): StampResult {
  const files = topicFiles(root);
  const problems: string[] = [];
  const stamped: StampResult['stamped'] = [];
  const pick = which === 'all' ? files : which.map((id) => {
    const f = files.find((x) => x.fileId === id);
    if (!f) problems.push(`no topic "${id}" (${PATHS.topics}/${id}.md)`);
    return f;
  }).filter((f): f is TopicFile => !!f);
  for (const f of pick) {
    const t = f.topic;
    if (!t.covers.length) { problems.push(`${f.fileId}: covers lists no files, so there is nothing to stamp`); continue; }
    const missing = missingCovers(root, t.covers);
    if (missing.length) { problems.push(`${f.fileId}: covers ${missing.join(', ')}, which doesn't exist; fix covers first`); continue; }
    const stamp = currentStamp(root, t.covers);
    if (!stamp) { problems.push(`${f.fileId}: a file it covers can't be read`); continue; }
    if (t.stamp === stamp) { stamped.push({ id: f.fileId, stamp, was: t.stamp }); continue; }
    const next = withStamp(f.text, stamp);
    if (next === null) { problems.push(`${f.fileId}: no "stamp:" line in its front matter`); continue; }
    const again = parseTopic(next, f.fileId);
    if (again.stamp !== stamp || !sameApartFromStamp(again, t)) {
      problems.push(`${f.fileId}: writing the stamp would change more than its "stamp:" line, so the file was left as it is: check its front matter and line ends`);
      continue;
    }
    fs.writeFileSync(path.join(root, f.file), next);
    stamped.push({ id: f.fileId, stamp, was: t.stamp });
  }
  return { stamped, problems };
}
