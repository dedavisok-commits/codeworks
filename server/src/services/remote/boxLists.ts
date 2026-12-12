import type { Box } from './boxes.js';

/**
 * The two box lists index.ts wires (features/remote-boxes, Settings › Features › Other boxes):
 * - active: the boxes CodeWorks reaches now: Settings' list while the switch is on, none while it is off (the box manager
 *   holds no connection then, and no logs are copied or screens watched);
 * - listed: Settings' own list, whatever the switch says. Sessions' "taken off the list" test reads this one, so turning
 *   the switch off never ends a box session (only taking its box off the list in Settings does).
 */
export function boxLists(boxes: () => Box[], on: () => boolean): { active: () => Box[]; listed: () => string[] } {
  return {
    active: () => (on() ? boxes() : []),
    listed: () => boxes().map((b) => b.id),
  };
}
