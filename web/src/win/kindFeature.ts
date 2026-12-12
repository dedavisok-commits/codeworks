import { featureOnNow, useFeatures } from '../features/state';
import { ALL_VIEWS, type ViewKind } from './viewKinds';
import { PRESENT_KINDS } from '../features/projector/layout';
import { usePresenting } from '../features/projector/store';
import { filterKinds, useRoleView, useWindowFilter } from './windowFilter';

/**
 * A window kind that belongs to a switchable feature (win/viewKinds.ts, `feature`) shows in menus only while that feature
 * is on. A kind of the program itself (no `feature`) is always on. Kept apart from workbook.ts and groups.ts, which both
 * use it, so neither has to import the other for it.
 */
export function kindAvailable(kind: string): boolean {
  const feature = Object.hasOwn(ALL_VIEWS, kind) ? ALL_VIEWS[kind as ViewKind].feature : undefined;
  return !feature || featureOnNow(feature);
}

/**
 * These kinds, without those of a feature that is off (follows the switches as they change), and, while a role keeps the list
 * short (win/windowFilter.ts), only the role's windows until "Show all windows" is picked. For the menus that list kinds; the
 * filtered list stays A to Z, and no window already on a worksheet is touched. `{ role: false }` leaves the role out (a search
 * of everything, such as the do-anything palette, and the count of what the role hides).
 */
export function useOfferedKinds(kinds: readonly ViewKind[], opts: { role?: boolean } = {}): ViewKind[] {
  const info = useFeatures();
  const view = useRoleView();
  const showAll = useWindowFilter((s) => s.showAll);
  const presenting = usePresenting(); // Projector layout: only Conversation, Changes and Preview are offered
  const on = kinds.filter((k) => {
    if (presenting && !PRESENT_KINDS.has(k)) return false;
    const feature = ALL_VIEWS[k]?.feature;
    return !feature || !!info?.find((f) => f.id === feature)?.on;
  });
  return opts.role === false ? on : filterKinds(on, view, showAll);
}
