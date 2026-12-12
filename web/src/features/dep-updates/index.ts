import type { WebFeature } from '../types';
import DepSection from './DepSection';

/** Dependency updates, web side: its section in the Up next window. Nothing runs when this module loads. */
export const feature: WebFeature = {
  id: 'dep-updates',
  slots: [
    { slot: 'upnext.section', label: 'Dependency updates', order: 130, render: DepSection },
  ],
};
