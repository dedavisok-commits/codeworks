import { MenuDivider, MenuItem } from '@fluentui/react-components';
import { useOfferedKinds } from './kindFeature';
import type { ViewKind } from './viewKinds';
import { filterKinds, useRoleView, useWindowFilter } from './windowFilter';

/**
 * The last row of every Add window / window kind menu while a role keeps the list short: "Show all windows (N more)"
 * puts every kind in the menus; "Show the short list" goes back. Draws nothing when no role filters the list or it hides nothing.
 */
export function ShowAllWindows({ kinds }: { kinds: readonly ViewKind[] }) {
  const view = useRoleView();
  const showAll = useWindowFilter((s) => s.showAll);
  const setShowAll = useWindowFilter((s) => s.setShowAll);
  // Counted after the feature switches (a window of a feature that is off is not "hidden by the role") and before the role.
  const offered = useOfferedKinds(kinds, { role: false });
  if (!view.windows) return null;
  const hidden = offered.length - filterKinds(offered, view, false).length;
  if (hidden <= 0) return null;
  return (
    <>
      <MenuDivider />
      <MenuItem data-testid="show-all-windows" onClick={() => setShowAll(!showAll)}>{showAll ? 'Show the short list' : `Show all windows (${hidden} more)`}</MenuItem>
    </>
  );
}
