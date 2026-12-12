import type { WebFeature } from '../types';
import KeysTab from './KeysTab';

/**
 * Key ring: a Keys tab in the Dev Console window listing the keys console jobs made for the project. The
 * server side and the definition: server/src/features/key-ring/. Help: web/src/help/topics/key-ring.md.
 */
export const feature: WebFeature = {
  id: 'key-ring',
  slots: [{ slot: 'devconsole.tab', label: 'Keys', render: KeysTab }],
};
