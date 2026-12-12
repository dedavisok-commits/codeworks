import type { WebFeature } from '../types';
import UseCard from './UseCard';
import UseWatcher from './UseWatcher';

/**
 * Window use, web side: counts which kinds of window are added or brought to the front and posts the kind and how
 * to this server (nothing leaves it); the card under the switch in Settings › Features shows the counts. The definition and
 * the store are server/src/features/window-use/. Help: web/src/help/topics/window-use.md.
 */
export const feature: WebFeature = {
  id: 'window-use',
  slots: [
    { slot: 'topbar.item', label: 'Window use counter', order: 90, render: UseWatcher },
    { slot: 'settings.card', label: 'Window use counts', render: UseCard },
  ],
};
