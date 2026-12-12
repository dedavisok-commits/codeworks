import { Fragment } from 'react';
import { MenuDivider, MenuGroupHeader, MenuItem } from '@fluentui/react-components';
import { VIEWS } from '../workbook';
import { groupFront, groupKinds, offeredGroups } from '../groups';

/**
 * The "Window groups" part of every Add window menu: a divider, a section header that
 * can't be clicked, then each ready-made group A to Z as its bold label followed by its windows in tab order
 * ("Inbox · Waiting On You, Ask AI, Error inbox"). The small icon is the group's windows as stacked colour chips,
 * the one in front on top. `onPick` gets the group's key; the menu's own page adds it.
 */
export default function GroupMenuItems({ onPick }: { onPick: (key: string) => void }) {
  const groups = offeredGroups();
  if (!groups.length) return null;
  return (
    <Fragment>
      <MenuDivider />
      <MenuGroupHeader>Window groups</MenuGroupHeader>
      {groups.map((g) => {
        const kinds = groupKinds(g);
        const front = groupFront(g);
        const chips = [...kinds.filter((k) => k !== front), ...(front ? [front] : [])].slice(-3);
        return (
          <MenuItem key={g.key} data-group={g.key} onClick={() => onPick(g.key)}
            icon={<span aria-hidden style={{ position: 'relative', display: 'inline-block', width: 16, height: 12 }}>
              {chips.map((k, i) => <span key={k} style={{ position: 'absolute', left: i * 3, top: i * 1, width: 10, height: 10, borderRadius: 3, background: VIEWS[k].color, border: '1px solid rgba(255,255,255,0.7)' }} />)}
            </span>}>
            <b>{g.label}</b> · {kinds.map((k) => VIEWS[k].label).join(', ')}
          </MenuItem>
        );
      })}
    </Fragment>
  );
}
