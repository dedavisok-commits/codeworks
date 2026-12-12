import type { WebFeature } from '../types';
import { ApprovalCard } from './ApprovalCard';
import { SettingsCard } from './SettingsCard';

/**
 * Risk-tiered approvals, web side: the typed-approval card at the top of the Conversation window while a command
 * of that session is held, and the classes in Settings › Features. Its title, group and switch are on the server
 * (server/src/features/risk-approvals/index.ts). Nothing runs when this module loads.
 */
export const feature: WebFeature = {
  id: 'risk-approvals',
  slots: [
    { slot: 'conversation.topCard', label: 'Risky command approval', order: 10, render: ApprovalCard },
    { slot: 'settings.card', label: 'Held classes', render: SettingsCard },
  ],
};
