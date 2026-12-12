import type { WebFeature } from '../types';
import { LedgerCard } from './LedgerCard';
import SettingsCard from './SettingsCard';

/**
 * The Usage ledger, web side: a card on Home (slot home.card) and its keeping setting in Settings › Features (slot
 * settings.card). Title, group and switch: server/src/features/usage-ledger/index.ts. Nothing runs when this module loads.
 */
export const feature: WebFeature = {
  id: 'usage-ledger',
  slots: [
    { slot: 'home.card', label: 'Usage ledger', order: 110, render: LedgerCard },
    { slot: 'settings.card', label: 'Usage ledger settings', render: SettingsCard },
  ],
};
