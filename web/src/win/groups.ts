import { VIEWS, type ViewKind } from './workbook';
import { viewInEdition } from './editionViews';
import { kindAvailable } from './kindFeature';

/**
 * Ready-made window groups: one window spot holding several windows as tabs, offered by
 * Add window beside the single windows. `kinds` is the tab order, first tab on the left; `front` is the tab shown when
 * the group is added. A kind this build doesn't have yet (Plan, Code and Flowchart are built on their own branches) or
 * that this edition leaves out is skipped, so a group never shows a "Needs a newer CodeWorks" tab of its own making.
 */
export interface GroupDef { key: string; label: string; kinds: readonly string[]; front?: string }

/** A to Z by label (every menu that lists kinds of window is alphabetical). */
export const GROUPS: readonly GroupDef[] = [
  // Its windows show while Android tools is switched on (usableKind), so the group is offered only then.
  { key: 'android', label: 'Android', kinds: ['phone', 'logcat', 'builds', 'mobileflows'] },
  { key: 'code', label: 'Code', kinds: ['files', 'code', 'changes', 'database'] },
  { key: 'design', label: 'Design', kinds: ['design', 'flowchart', 'artifacts'] },
  { key: 'inbox', label: 'Inbox', kinds: ['waitingonyou', 'askclaude', 'errors', 'handoffdesk', 'finished'] },
  { key: 'notes', label: 'Notes', kinds: ['notepad', 'timeline'] },
  { key: 'plan', label: 'Plan', kinds: ['plan', 'todo', 'upnext', 'ideas'], front: 'todo' },
  { key: 'tools', label: 'Tools', kinds: ['tools', 'mods'] },
  { key: 'watch', label: 'Watch', kinds: ['activity', 'status'] },
  { key: 'web', label: 'Web', kinds: ['preview', 'browser', 'devconsole'] },
];

/** A window kind this build has and this edition shows. */
export const usableKind = (k: string): k is ViewKind => Object.hasOwn(VIEWS, k) && viewInEdition(k) && kindAvailable(k);
/** A kind this build and edition have, whatever its feature's switch says (the default layout: the switches may not be loaded yet). */
const knownKind = (k: string): k is ViewKind => Object.hasOwn(VIEWS, k) && viewInEdition(k);

/** The kinds of a group this build and edition can show, in tab order. */
export function groupKinds(g: GroupDef, ignoreSwitches = false): ViewKind[] { return g.kinds.filter(ignoreSwitches ? knownKind : usableKind); }

/** The groups Add window offers: those with at least two kinds here (one kind is just that window, already listed). */
export function offeredGroups(): GroupDef[] { return GROUPS.filter((g) => groupKinds(g).length >= 2); }

export function groupByKey(key: string): GroupDef | undefined { return GROUPS.find((g) => g.key === key); }

/** The kind shown first when the group is added: its `front` when this build has it, else its first usable kind. */
export function groupFront(g: GroupDef, ignoreSwitches = false): ViewKind | undefined {
  const ks = groupKinds(g, ignoreSwitches);
  return g.front && ks.includes(g.front as ViewKind) ? (g.front as ViewKind) : ks[0];
}
