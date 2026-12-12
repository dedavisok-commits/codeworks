import { profile } from '../profile/index.js';

/**
 * One release of compatibility for the owner-wording rename (the to-do step flag and Up next's checklist hold code used to
 * carry the owner's first name): the home edition's server sends the old names beside the new ones, so a browser tab opened
 * before the update keeps showing the step chips and the Up next hold until it is reloaded. The names live in the profile
 * (legacyOwnerFields), so a clean server sends none. Remove this file, its two callers and the profile field one release later.
 */

type Obj = Record<string, unknown>;
const isObj = (x: unknown): x is Obj => !!x && typeof x === 'object' && !Array.isArray(x);

/** The To-do view with the old step flag added next to waitsOnOwner on every step and every open plan item. */
export function withLegacyTodoFields<T>(view: T): T {
  const old = profile().legacyOwnerFields;
  if (!old || !isObj(view)) return view;
  const add = (list: unknown): unknown => (Array.isArray(list)
    ? list.map((s) => (isObj(s) && 'waitsOnOwner' in s ? { ...s, [old.waits]: s.waitsOnOwner } : s))
    : list);
  const out: Obj = { ...view, steps: add(view.steps) };
  if (isObj(view.plan)) out.plan = { ...view.plan, open: add(view.plan.open) };
  return out as T;
}

/** Up next's list with the old hold code in place of 'checklist-owner' (a code is one value, so it can't carry both). */
export function withLegacyHold<T extends { hold: { code: string } | null }>(list: T): T {
  const old = profile().legacyOwnerFields;
  if (!old || !list.hold || list.hold.code !== 'checklist-owner') return list;
  return { ...list, hold: { ...list.hold, code: old.holdCode } };
}
