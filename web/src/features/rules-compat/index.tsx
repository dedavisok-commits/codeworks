import type { WebFeature } from '../types';
import { RulesCompat } from './RulesCompat';

/**
 * Rules-file compatibility, web side: an AGENTS.md block in the Rules & memory window (slot rules.block, between the Budget and
 * the Helper memory). Title, group and switch are on the server (server/src/features/rules-compat/index.ts). Nothing runs when this loads.
 */
export const feature: WebFeature = {
  id: 'rules-compat',
  slots: [{ slot: 'rules.block', label: 'AGENTS.md', order: 15, render: RulesCompat }],
};
