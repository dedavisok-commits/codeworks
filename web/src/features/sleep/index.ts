import type { WebFeature } from '../types';
import HomeRow from './HomeRow';
import SettingsCard from './SettingsCard';
import Strip from './Strip';
import TabBadge from './TabBadge';

/**
 * Sleep and wake, web side: Sleep, the pin and Wake on Home's session rows, "Asleep" on the worksheet tab, a wake strip
 * in the Conversation window and its card in Settings › Features. Title, group and switch: server/src/features/sleep/index.ts.
 * Nothing runs when this module loads.
 */
export const feature: WebFeature = {
  id: 'sleep',
  slots: [
    { slot: 'home.sessionRow', label: 'Sleep, pin and Wake', render: HomeRow },
    { slot: 'worksheet.tab', label: 'Asleep mark', render: TabBadge },
    { slot: 'conversation.strip', label: 'Wake strip', render: Strip },
    { slot: 'settings.card', label: 'Sleep timer', render: SettingsCard },
  ],
};
