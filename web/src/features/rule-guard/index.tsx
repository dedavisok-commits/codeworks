import type { WebFeature } from '../types';
import { RuleGuard } from './RuleGuard';

/**
 * Rule to guard, web side: a "Guards" block in the Rules & memory window (slot rules.block) that marks each rule of the
 * project's CLAUDE.md Advice, Dry run or Enforced and drafts, tests and switches on a guard. Title, group and switch are on the
 * server (server/src/features/rule-guard/index.ts). Nothing runs when this module loads.
 */
export const feature: WebFeature = {
  id: 'rule-guard',
  slots: [{ slot: 'rules.block', label: 'Guards', order: 40, render: RuleGuard }],
};
