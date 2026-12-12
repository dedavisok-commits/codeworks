import type { WebFeature } from '../types';
import { PackageCard } from './PackageCard';
import { SettingsCard } from './SettingsCard';

/**
 * New-package check, web side: the typed-approval card at the top of the Conversation window while a command that
 * adds a package is held (Risk-tiered approvals' card, this feature's holds), and its settings. Its title, group and switch
 * are on the server (server/src/features/package-check/index.ts). Nothing runs when this module loads.
 */
export const feature: WebFeature = {
  id: 'package-check',
  slots: [
    { slot: 'conversation.topCard', label: 'New package approval', order: 11, render: PackageCard },
    { slot: 'settings.card', label: 'Package check settings', render: SettingsCard },
  ],
};
