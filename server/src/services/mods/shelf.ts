import type { CatalogueRow, Pin } from './types.js';

/**
 * The Starter shelf: a short, fixed list of mods shipped with CodeWorks, shown in the Mods window's Recommended tab.
 * Each entry is pinned to one exact commit and to the hash of the files at that commit; Install fetches that and nothing newer
 * (no central server, nothing looked up at run time). A shelf entry goes through exactly the same download, Claude Code check,
 * scan, Opus review, freeze and per-project turn-on as any other mod: the shelf recommends, it never skips or hides anything,
 * and Find more still lists every mod.
 *
 * Who keeps it: a person re-checks the entries each release (checkedOn says when they were last read) and moves a pin only by
 * editing this file. The entries were chosen by running the offline parts of the check (the scan of the files and Claude Code's
 * own validate) on each candidate of Anthropic's directory; the ones that the scan refuses outright (a program the check can't
 * follow, a reserved name, a picture that isn't what it claims) are left off.
 */
export const SHELF_CHECKED_ON = '2026-11-09';

export interface ShelfEntry {
  /** Stable id; the row id is `shelf:<id>`. */
  id: string;
  /** What the person is building, for the tab's grouping. */
  stack: string;
  name: string;
  /** Why it is on the shelf, one plain sentence. */
  why: string;
  pin: Pin;
  /** sha256 of the downloaded files (store.fingerprint). A download that doesn't hash to this is refused. */
  fingerprint: string;
  /** Anthropic's directory name for it, when it is listed there. */
  pluginId: string | null;
  checkedOn: string;
  /** What kind of entry: a general one, a method pack (changes how Claude works) or a role pack (a job's workflows). */
  kind: 'general' | 'method' | 'role';
  /** SPDX words, read from the LICENSE file at the pinned commit; must be on LICENSE_ALLOWED. */
  license: string;
  /** The date the licence was read. */
  licenseChecked: string;
  /** One plain line for the card: what it changes or needs. */
  note: string;
}

/** Licences a shelf entry may have. Anthropic's source-available document skills (docx, pdf, pptx, xlsx) can never be on it. */
export const LICENSE_ALLOWED = ['MIT', 'Apache-2.0', 'BSD-2-Clause', 'BSD-3-Clause'] as const;
export const licenseOk = (e: Pick<ShelfEntry, 'license' | 'licenseChecked'>) => (LICENSE_ALLOWED as readonly string[]).includes(e.license) && /^\d{4}-\d{2}-\d{2}$/.test(e.licenseChecked);

const OFFICIAL = 'anthropics/claude-plugins-official';
const AT = '0412be76f50ab4f4f8abff3753efa9269fbbca5b';
const KWP = 'anthropics/knowledge-work-plugins';
const KWP_AT = 'e605d8ddbfb688da57dfaaceebd93f12a64ef1d3';
const GENERAL = 'Any code';
const METHOD = 'Method packs: they change how Claude works';
const ROLE = 'Role packs: workflows for a job';
/** `license` and `licenseChecked` have no default: every entry says what it read and when. */
const entry = (id: string, stack: string, why: string, fingerprint: string, license: string, licenseChecked: string, o: { kind?: ShelfEntry['kind']; note?: string; repo?: string; commit?: string; path?: string } = {}): ShelfEntry => ({
  id, stack, name: id, why, fingerprint, kind: o.kind ?? 'general', license, licenseChecked, note: o.note ?? '',
  pluginId: (o.repo ?? OFFICIAL) === OFFICIAL ? `${id}@claude-plugins-official` : null, checkedOn: SHELF_CHECKED_ON,
  pin: { repo: o.repo ?? OFFICIAL, commit: o.commit ?? AT, path: o.path ?? `plugins/${id}` },
});
const ROLE_NOTE = 'When it is on, each session connects to the services it names (chat, files, data and so on, depending on the pack), with your own accounts. Some connector addresses in it are empty and need filling in. What it writes is a draft for a qualified person to check, and it can be wrong.';

export const SHELF: ShelfEntry[] = [
  entry('code-review', GENERAL, 'Reviews a pull request with several focused reviewers and scores how sure each finding is.', 'b20e5a304eab4ff9d811aea0ea0d85d6d1c22f909858743aee54521c75d13ad1', 'Apache-2.0', '2026-11-09'),
  entry('code-simplifier', GENERAL, 'An agent that tidies code for clarity and consistency without changing what it does.', 'c6a55cefc4ec484fced4972b01b0c5321401b133b8fe435cf4195bff1bbe5b1b', 'Apache-2.0', '2026-11-09'),
  entry('pr-review-toolkit', GENERAL, 'Review agents for comments, tests, error handling, type design and code quality.', '706fa3f821680d2561e8265c6845fa437cee762313432f152b12fb2d642bfae8', 'Apache-2.0', '2026-11-09'),
  entry('feature-dev', 'Building features', 'A step-by-step workflow for a new feature: explore the code, design, build, review.', '255e4aa1619aa4712cbc95458289f58a81482bb6e2af76d4c307e93b0bdc81f7', 'Apache-2.0', '2026-11-09'),
  entry('frontend-design', 'Web pages', 'Guidance for building distinctive web interfaces instead of generic ones.', '99628f27b4dfd1da9b84fe1f9496994ceaa0a97a79120ac1e37b91776070ed68', 'Apache-2.0', '2026-11-09'),
  entry('learning-output-style', METHOD, 'Makes Claude hand you small pieces of the code to write yourself at decision points, with explanations.', '4f4cb361d5c55df9ad79bca02ac6895574293d9a64421c4541b373ce6e8fc75b', 'Apache-2.0', '2026-11-09',
    { kind: 'method', note: 'Changes how Claude works: a small script adds its instructions every time a session starts, resumes or is cleared. Nothing here shows it makes Claude better, only different.' }),
  entry('explanatory-output-style', METHOD, 'Makes Claude add short insights about why it chose an approach and about patterns in your code.', '44e7a84e50424cb61a1738d2562bf313f9563b8c1f5aa0a5813110d75b074176', 'Apache-2.0', '2026-11-09',
    { kind: 'method', note: 'Changes how Claude works: a small script adds its instructions every time a session starts, resumes or is cleared. Answers get longer.' }),
  entry('finance', ROLE, 'Journal entries, reconciliation, financial statements, variance analysis and month-end close.', '062c0883f518ff441a774600618e4719d7b1ec49ce7992d5fe1383f0e0363717', 'Apache-2.0', '2026-11-09', { kind: 'role', repo: KWP, commit: KWP_AT, path: 'finance', note: ROLE_NOTE }),
  entry('legal', ROLE, 'Contract review, NDA triage and compliance workflows for an in-house legal team.', '455fe540f82d5d359fc6af7ced87077ea6eec956da1d99987f1a09b05e876d22', 'Apache-2.0', '2026-11-09', { kind: 'role', repo: KWP, commit: KWP_AT, path: 'legal', note: ROLE_NOTE }),
  entry('data', ROLE, 'Writing SQL, exploring datasets and turning data into charts and clear summaries.', 'df8f34e64695748aba3c531ea47cee4280d16113b8a6c37eee446f63072b6c79', 'Apache-2.0', '2026-11-09', { kind: 'role', repo: KWP, commit: KWP_AT, path: 'data', note: ROLE_NOTE }),
  entry('product-management', ROLE, 'Feature specs, roadmaps and summaries of user research.', 'f186920389d94189022cd1d651764d8f65f3f4729c60f6412cf26141e7efaeeb', 'Apache-2.0', '2026-11-09', { kind: 'role', repo: KWP, commit: KWP_AT, path: 'product-management', note: ROLE_NOTE }),
];

export const SHELF_PREFIX = 'shelf:';
export const shelfRowId = (e: Pick<ShelfEntry, 'id'>) => `${SHELF_PREFIX}${e.id}`;

/** A shelf entry as the install flow sees a catalogue row (never from the live lists). */
export function shelfRow(e: ShelfEntry): CatalogueRow {
  return {
    id: shelfRowId(e), name: e.name, description: e.why, author: null, homepage: `https://github.com/${e.pin.repo}/tree/${e.pin.commit}/${e.pin.path}`, pin: e.pin,
    stars: null, installs: null, updatedAt: null, reach: null, check: 'unknown', draws: [], calls: [], community: false,
    anthropic: e.pluginId ? { pluginId: e.pluginId, marketplace: 'claude-plugins-official' } : null, license: e.license, archived: false, installable: true,
  };
}

/**
 * A licence file inside the hashed folder must open with the licence the entry says. Returns a plain reason when it doesn't, or
 * null (also when there is no licence file in the folder: knowledge of it then rests on the person who read it at the commit).
 */
export function licenseMismatch(spdx: string, fileText: string): string | null {
  const head = fileText.slice(0, 600).replace(/\s+/g, ' ').trim();
  const says =
    spdx === 'Apache-2.0' ? /Apache License,? Version 2\.0/i.test(head) :
    spdx === 'MIT' ? /^(?:The )?MIT License/i.test(head) :
    spdx.startsWith('BSD') ? /BSD/i.test(head) || /Redistribution and use in source and binary forms/i.test(fileText.slice(0, 2000)) : false;
  return says ? null : `its licence file does not open as ${spdx}`;
}
