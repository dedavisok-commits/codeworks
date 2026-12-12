import type { WebFeature } from '../types';
import { CopyLink } from './CopyLink';
import { OpenLink } from './OpenLink';

/** Start links (Education). Title, group and switch come from the server definition (server/src/features/start-links). */
export const feature: WebFeature = {
  id: 'start-links',
  slots: [
    { slot: 'topbar.item', label: 'Open a start link', order: 910, render: OpenLink },
    { slot: 'newSession.row', label: 'Copy as start link', order: 90, render: ({ folder, boxes }) => <CopyLink folder={folder} boxes={boxes} /> },
  ],
};
