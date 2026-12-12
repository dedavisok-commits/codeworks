/** Risk-tiered approvals' shapes, as the server sends them (server/src/features/risk-approvals/holds.ts, routes.ts). */
export type RiskClass = 'delete' | 'force-push' | 'database' | 'deploy' | 'skip-checks' | 'unreadable' | 'new-package';
/** The classes the owner can switch off ('unreadable' is always held). */
export type SwitchableClass = Exclude<RiskClass, 'unreadable' | 'new-package'>;
export interface HoldView {
  id: string;
  sessionId: string;
  project: string;
  /** Masked and cut (the timeline's copy); the card shows `shown`. */
  command: string;
  /** The whole raw command, nothing masked or cut; long runs of blank lines, spaces and tabs folded into markers. */
  shown: string;
  /** How many lines the command itself has (blank ones counted); `shown` may have fewer, its blank runs folded. */
  lines?: number;
  /** The exact command's sha256: the answer names it, so it counts only for what was shown. */
  hash: string;
  classes: Array<{ id: RiskClass; label: string }>;
  /** More lines from the feature that held it (the New-package check's findings). */
  reasons?: string[];
  word: string;
  at: number;
  until: number;
  state: 'waiting' | 'allowed' | 'refused' | 'expired' | 'abandoned';
  why?: string;
  answeredAt?: number;
  point: { state: 'taking' | 'taken' | 'none' | 'failed'; id?: string; note: string };
}
export interface ClassInfo { id: RiskClass; word: string; label: string; examples: string; on: boolean; switchable: boolean }
export interface RiskList { holds: HoldView[]; classes: ClassInfo[]; waitMinutes: number }
export interface RiskSettings { classes: Record<SwitchableClass, boolean>; waitMinutes: number }

export const isList = (x: unknown): x is RiskList => {
  const r = x as Partial<RiskList> | null;
  return !!r && typeof r === 'object' && Array.isArray(r.holds) && Array.isArray(r.classes) && typeof r.waitMinutes === 'number';
};
