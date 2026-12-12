import { cleanText } from '../../services/waitingOnYou.js';
import { plain } from '../../lib/secretLine.js';
import { cardHit } from './secretCheck.js';

/**
 * Key ring: what one card holds, and the checks on what a session sends for one. A card says what a key is,
 * where it was put, what it can do and when it should be rotated. It never holds the key's value: every field is run
 * through looksSecret (lib/secretish.ts), and a field that reads like a key or a password refuses the whole call, so
 * nothing from it is saved (secretCheck.ts cardHit: each field and each word, then all the fields together). The same
 * check runs on a card read back from the file, on the card as it is saved (with the job's site filled in), so a card that
 * is accepted is always shown. It over-hides by design (a name that looks random may need rewording); a model told not to
 * paste values may still do it, so this check, not the tool's wording, is the guard.
 */

/** The kinds of key a card can be, in the order the tool lists them. */
export const KEY_KINDS = ['api-key', 'service-account', 'oauth-client', 'signing-key', 'other'] as const;
export type KeyKind = (typeof KEY_KINDS)[number];
export const KIND_LABELS: Readonly<Record<KeyKind, string>> = {
  'api-key': 'API key',
  'service-account': 'Service account file',
  'oauth-client': 'OAuth client',
  'signing-key': 'Signing key',
  other: 'Other',
};

/** What became of a key, as the owner marks it. Nothing is rotated or deleted for him: this is his record of it. */
export const KEY_STATES = ['active', 'rotated', 'deleted'] as const;
export type KeyState = (typeof KEY_STATES)[number];

/** One card. `rotateBy` is a calendar day (YYYY-MM-DD) or null ("not set"); `rotateBySetBy` says who gave it. */
export interface KeyCard {
  id: string;
  jobId: string;
  sessionId: string;
  name: string;
  kind: KeyKind;
  site: string;
  consoleProject: string;
  where: string;
  can: string;
  rotateBy: string | null;
  rotateWhy: string;
  rotateBySetBy: 'helper' | 'owner' | null;
  state: KeyState;
  createdAt: number;
  editedAt?: number;
}

/** What console_key sends, checked: the card's own words (the job, session, id and times are added by the store). */
export type KeyInput = Pick<KeyCard, 'name' | 'kind' | 'site' | 'consoleProject' | 'where' | 'can' | 'rotateBy' | 'rotateWhy'>;

/** The fields console_key takes, each with its longest length. */
const FIELDS = {
  name: 80,
  kind: 40,
  site: 200,
  console_project: 200,
  where: 500,
  can: 300,
  rotate_by: 10,
  rotate_why: 200,
} as const;
type Field = keyof typeof FIELDS;
const REQUIRED: readonly Field[] = ['name', 'kind', 'where', 'can'];

const httpError = (statusCode: number, message: string) => Object.assign(new Error(message), { statusCode });
const NOTHING = 'nothing was recorded';
const isObj = (x: unknown): x is Record<string, unknown> => !!x && typeof x === 'object' && !Array.isArray(x);

/** The first day a rotate-by date may name, and the last (a date far off is a typo, not a plan). */
const FIRST_YEAR = 2000;
const LAST_YEAR = 2100;

/** A calendar day as YYYY-MM-DD that exists (no 2026-02-30), within FIRST_YEAR to LAST_YEAR; null otherwise. */
export function cleanDay(x: unknown): string | null {
  if (typeof x !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(x)) return null;
  const [y, m, d] = x.split('-').map(Number);
  if (y < FIRST_YEAR || y > LAST_YEAR) return null;
  const t = new Date(Date.UTC(y, m - 1, d));
  return t.getUTCFullYear() === y && t.getUTCMonth() === m - 1 && t.getUTCDate() === d ? x : null;
}

/** Why a text can't go on a card because it looks like a key or a password: the whole call is refused. */
export const secretRefusal = (what: string, hint: string) =>
  `The ${what} looks like it holds a key or a password (${hint}), so ${NOTHING}. Never put a key's value on its card: say what the key is, where it is kept and what it can do. If it is not a key, reword it and call again.`;

/** The fields of a card that are free text, in one order for every check. */
const textsOf = (c: Pick<KeyInput, 'name' | 'site' | 'consoleProject' | 'where' | 'can' | 'rotateWhy'>) => [c.name, c.site, c.consoleProject, c.where, c.can, c.rotateWhy];

/** Why this card can't be kept (what tripped the check), or null. The one check a card passes when recorded and when read back. */
export const cardProblem = (c: Pick<KeyInput, 'name' | 'site' | 'consoleProject' | 'where' | 'can' | 'rotateWhy'>): string | null => cardHit(textsOf(c));

/** Throws the 400 for a card whose fields, read together, look like they hold a value (the route calls it on the card it will save). */
export function checkCard(c: KeyInput): void {
  const hit = cardProblem(c);
  if (hit) throw httpError(400, secretRefusal('card, read as a whole,', hit));
}

/**
 * The card a console_key call asks for, or a 400 whose message says plainly why not (written for Claude). Only the
 * listed fields are taken: any other field refuses the call (it could carry a value no check looks at). Each field is
 * normalised (secretCheck.ts plain: NFKC, no invisible format characters) and cleaned before it is checked, and kept that
 * way; its length is checked first, so an over-long field says so. The caller runs checkCard on the card it will save.
 */
export function cleanKeyInput(raw: unknown): KeyInput {
  if (!isObj(raw)) throw httpError(400, `Give the key's name, kind, where it is kept and what it can do; ${NOTHING}.`);
  const extra = Object.keys(raw).filter((k) => !Object.hasOwn(FIELDS, k));
  // The unknown names are not repeated back: a name can carry a value as well as a field can.
  if (extra.length) throw httpError(400, `console_key takes only ${Object.keys(FIELDS).join(', ')} (and the job id and step); ${extra.length === 1 ? 'a field' : `${extra.length} fields`} it was given ${extra.length === 1 ? 'is' : 'are'} not one of them, so ${NOTHING}.`);
  const got: Partial<Record<Field, string>> = {};
  for (const f of Object.keys(FIELDS) as Field[]) {
    const v = raw[f];
    if (v === undefined || v === null) continue;
    if (typeof v !== 'string') throw httpError(400, `${f} must be text; ${NOTHING}.`);
    // Far longer than any field as sent: refused before anything else reads it.
    if (v.length > FIELDS[f] * 8 + 64) throw httpError(400, `${f} is longer than ${FIELDS[f]} characters; say it shorter. ${cap(NOTHING)}.`);
    const t = cleanText(plain(v), FIELDS[f] + 1, true);
    if (t.length > FIELDS[f]) throw httpError(400, `${f} is longer than ${FIELDS[f]} characters; say it shorter. ${cap(NOTHING)}.`);
    const hit = cardHit([v]) ?? cardHit([t]);
    if (hit) throw httpError(400, secretRefusal(f.replace('_', ' '), hit));
    if (t) got[f] = t;
  }
  for (const f of REQUIRED) if (!got[f]) throw httpError(400, `Give the key's ${f === 'can' ? 'what it can do (can)' : f}; ${NOTHING}.`);
  const kind = got.kind!.toLowerCase().replace(/[\s_]+/g, '-');
  if (!(KEY_KINDS as readonly string[]).includes(kind)) throw httpError(400, `kind is one of ${KEY_KINDS.join(', ')}; ${NOTHING}.`);
  let rotateBy: string | null = null;
  if (got.rotate_by !== undefined) {
    rotateBy = cleanDay(got.rotate_by);
    if (!rotateBy) throw httpError(400, `rotate_by is a day written YYYY-MM-DD (like 2027-05-01), between ${FIRST_YEAR} and ${LAST_YEAR}; leave it out when you can't justify one. ${cap(NOTHING)}.`);
  }
  if (got.rotate_why && !rotateBy) throw httpError(400, `rotate_why says why the rotate_by day was picked; give the day too, or leave both out. ${cap(NOTHING)}.`);
  return {
    name: got.name!, kind: kind as KeyKind, site: got.site ?? '', consoleProject: got.console_project ?? '',
    where: got.where!, can: got.can!, rotateBy, rotateWhy: rotateBy ? got.rotate_why ?? '' : '',
  };
}

/** The one line the job's History gets for a card (consoleJobs.change writes it), from the checked fields only. */
export const historyLine = (k: Pick<KeyCard, 'name' | 'kind' | 'where'>) => `Key recorded in the Key ring: ${k.name} (${KIND_LABELS[k.kind]}), kept in ${k.where}.`;

/** A card read back from the file: every field checked again, so a file changed by hand never reaches the browser broken. */
export function cleanCard(x: unknown): KeyCard | null {
  if (!isObj(x)) return null;
  const str = (v: unknown, max: number) => (typeof v === 'string' ? cleanText(plain(v), max, true) : '');
  const id = str(x.id, 12);
  const jobId = str(x.jobId, 12);
  const kind = x.kind as KeyKind;
  const state = x.state as KeyState;
  if (!/^r\d{1,6}$/.test(id) || !/^k\d{1,6}$/.test(jobId) || !KEY_KINDS.includes(kind) || !KEY_STATES.includes(state)) return null;
  if (typeof x.createdAt !== 'number' || !Number.isFinite(x.createdAt) || x.createdAt < 0) return null;
  const card: KeyCard = {
    id, jobId, sessionId: str(x.sessionId, 64), name: str(x.name, FIELDS.name), kind, site: str(x.site, FIELDS.site),
    consoleProject: str(x.consoleProject, FIELDS.console_project), where: str(x.where, FIELDS.where), can: str(x.can, FIELDS.can),
    rotateBy: cleanDay(x.rotateBy), rotateWhy: str(x.rotateWhy, FIELDS.rotate_why),
    rotateBySetBy: x.rotateBySetBy === 'helper' || x.rotateBySetBy === 'owner' ? x.rotateBySetBy : null, state, createdAt: x.createdAt,
  };
  if (!card.rotateBy) { card.rotateWhy = ''; card.rotateBySetBy = null; }
  if (typeof x.editedAt === 'number' && Number.isFinite(x.editedAt)) card.editedAt = x.editedAt;
  // The same check as when it was recorded (a file changed by hand that now holds a value: that card is not shown).
  if (cardProblem(card)) return null;
  return card;
}

const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
