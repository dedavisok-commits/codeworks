import type { WebFeature } from '../types';
import { RuleBudget } from './RuleBudget';

/**
 * Rule budget, web side: a collapsed Budget block at the top of the Rules & memory window's right column (slot
 * rules.block). Title, group and switch are on the server (server/src/features/rule-budget/index.ts). Nothing runs when this loads.
 */
export const feature: WebFeature = {
  id: 'rule-budget',
  slots: [{ slot: 'rules.block', label: 'Rule budget', order: 10, render: RuleBudget }],
};
