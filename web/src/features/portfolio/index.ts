import type { WebFeature } from '../types';
import { PortfolioCard } from './PortfolioCard';
import SettingsCard from './SettingsCard';

/**
 * The Portfolio board, web side: a card on Home (slot home.card) and its quiet-days field in Settings › Features (slot
 * settings.card). Title, group and switch: server/src/features/portfolio/index.ts. Nothing runs when this module loads.
 */
export const feature: WebFeature = {
  id: 'portfolio',
  slots: [
    { slot: 'home.card', label: 'Portfolio board', order: 90, render: PortfolioCard },
    { slot: 'settings.card', label: 'Portfolio board settings', render: SettingsCard },
  ],
};
