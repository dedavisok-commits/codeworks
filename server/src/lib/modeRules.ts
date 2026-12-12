// Mirror of web/src/win/parts/modeRules.ts (the Mode menu explains; the server enforces). Keep the two in sync.
/**
 * Which permission-mode switches are safe while Claude is working. Switching cycles Shift+Tab, stepping THROUGH the
 * modes in between; while Claude works, a tool call could be approved in one of those for a moment. Moving to the
 * most permissive mode the session offers can't pass anything riskier, so only that is allowed mid-work.
 */
export const MODE_RANK: Record<string, number> = { plan: 0, manual: 1, default: 1, acceptEdits: 2, auto: 3, bypassPermissions: 4 };

export function topMode(bypassAvailable: boolean): string { return bypassAvailable ? 'bypassPermissions' : 'auto'; }

/** null when the switch is allowed now, else the reason to show. */
export function modeSwitchBlock(o: { target: string; current?: string; working: boolean; bypassAvailable: boolean }): string | null {
  if (o.target === 'bypassPermissions' && !o.bypassAvailable) return 'Not available in this session: it was started without Bypass. Resume it with "Allow Bypass mode".';
  if (!o.working || o.target === o.current) return null;
  if (o.target === topMode(o.bypassAvailable)) return null;
  return 'Claude is working: switch to this when it is idle (getting there steps through more permissive modes).';
}
