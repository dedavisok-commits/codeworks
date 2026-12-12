/**
 * Key ring (server: server/src/features/key-ring/): the cards as the browser reads them, and the rotate-by checks
 * the Keys tab marks rows with. A card says what a key is, where it is kept and what it can do; never the key itself.
 */

export const KEY_KINDS = ['api-key', 'service-account', 'oauth-client', 'signing-key', 'other'] as const;
export type KeyKind = (typeof KEY_KINDS)[number];
export const KIND_LABELS: Readonly<Record<KeyKind, string>> = {
  'api-key': 'API key',
  'service-account': 'Service account file',
  'oauth-client': 'OAuth client',
  'signing-key': 'Signing key',
  other: 'Other',
};
export const KEY_STATES = ['active', 'rotated', 'deleted'] as const;
export type KeyState = (typeof KEY_STATES)[number];
export const STATE_LABELS: Readonly<Record<KeyState, string>> = { active: 'In use', rotated: 'Rotated', deleted: 'Deleted' };

export interface KeyCard {
  id: string; jobId: string; sessionId: string; name: string; kind: KeyKind; site: string; consoleProject: string; where: string; can: string;
  rotateBy: string | null; rotateWhy: string; rotateBySetBy: 'helper' | 'owner' | null; state: KeyState; createdAt: number; editedAt?: number;
}

/** How many days before its rotate-by day a key in use is marked "due soon". */
export const DUE_SOON_DAYS = 30;
const DAY = /^\d{4}-\d{2}-\d{2}$/;
const str = (x: unknown) => (typeof x === 'string' ? x : '');

/** The cards of `POST /api/key-ring/list`, each checked field by field: a bad or older answer shows nothing rather than breaking the tab. */
export function cleanCards(r: unknown): KeyCard[] {
  const list = r && typeof r === 'object' ? (r as { cards?: unknown }).cards : undefined;
  if (!Array.isArray(list)) return [];
  const out: KeyCard[] = [];
  for (const x of list as unknown[]) {
    if (!x || typeof x !== 'object') continue;
    const c = x as Record<string, unknown>;
    if (typeof c.id !== 'string' || typeof c.name !== 'string' || !KEY_KINDS.includes(c.kind as KeyKind) || !KEY_STATES.includes(c.state as KeyState) || typeof c.createdAt !== 'number') continue;
    const rotateBy = typeof c.rotateBy === 'string' && DAY.test(c.rotateBy) ? c.rotateBy : null;
    out.push({
      id: c.id, jobId: str(c.jobId), sessionId: str(c.sessionId), name: c.name, kind: c.kind as KeyKind, site: str(c.site), consoleProject: str(c.consoleProject),
      where: str(c.where), can: str(c.can), rotateBy, rotateWhy: rotateBy ? str(c.rotateWhy) : '',
      rotateBySetBy: rotateBy && (c.rotateBySetBy === 'helper' || c.rotateBySetBy === 'owner') ? c.rotateBySetBy : null,
      state: c.state as KeyState, createdAt: c.createdAt, ...(typeof c.editedAt === 'number' ? { editedAt: c.editedAt } : {}),
    });
  }
  return out;
}

/** Today as YYYY-MM-DD in this browser's own time zone (the day the owner sees on his calendar). */
export function today(now = new Date()): string {
  const p = (n: number) => String(n).padStart(2, '0');
  return `${now.getFullYear()}-${p(now.getMonth() + 1)}-${p(now.getDate())}`;
}

/** Whole days from `from` to `to` (both YYYY-MM-DD). */
const daysBetween = (from: string, to: string) => Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000);

/**
 * Where a card stands against its rotate-by day: 'past' once the day has gone by, 'soon' within DUE_SOON_DAYS of it, 'ok'
 * before that, 'unset' with no day. Only a key still in use is ever past or due: a rotated or deleted one is 'done'.
 */
export function rotation(c: Pick<KeyCard, 'rotateBy' | 'state'>, day = today()): 'past' | 'soon' | 'ok' | 'unset' | 'done' {
  if (c.state !== 'active') return 'done';
  if (!c.rotateBy) return 'unset';
  const left = daysBetween(day, c.rotateBy);
  return left < 0 ? 'past' : left <= DUE_SOON_DAYS ? 'soon' : 'ok';
}

/** The rotate-by line of a card, in plain words. */
export function rotateWords(c: Pick<KeyCard, 'rotateBy' | 'rotateWhy' | 'rotateBySetBy' | 'state'>, day = today()): string {
  if (!c.rotateBy) return 'Rotate by: not set';
  const who = c.rotateBySetBy === 'owner' ? ' (set by you)' : c.rotateWhy ? ` (the helper's reason: ${c.rotateWhy})` : ' (set by the helper)';
  const r = rotation(c, day);
  const mark = r === 'past' ? ' · past its rotate-by day' : r === 'soon' ? ` · due within ${DUE_SOON_DAYS} days` : '';
  return `Rotate by: ${c.rotateBy}${who}${mark}`;
}
