import type { WebFeature } from '../types';
import FuelPill from './FuelPill';
import SessionRow from './SessionRow';
import SettingsCard from './SettingsCard';
import UpNextSection from './UpNextSection';

/**
 * The Hard fuel stop, web side: its pill in the top bar, a ceiling row in the New session dialog, its section in
 * the Up next window and its card in Settings › Features. The Over-budget row in Needs you and the `fuel` hold text are
 * part of those shared windows. Title, group and switch: server/src/features/fuel-stop/index.ts. Nothing runs when this
 * module loads.
 */
export const feature: WebFeature = {
  id: 'fuel-stop',
  slots: [
    { slot: 'topbar.item', label: 'Fuel pill', order: 40, render: FuelPill },
    { slot: 'newSession.row', label: 'Session ceiling', render: SessionRow },
    { slot: 'upnext.section', label: 'Fuel stop', render: UpNextSection },
    { slot: 'settings.card', label: 'Account ceilings', render: SettingsCard },
  ],
};
