import type { WebFeature } from '../types';
import LedgerSection from './LedgerSection';

/**
 * The Outbound ledger, web side: a read-only section in the Tools & connectors window listing the sites the
 * Browser window reached or was refused. Title, group and switch: server/src/features/outbound-ledger/index.ts. Nothing
 * runs when this module loads.
 */
export const feature: WebFeature = {
  id: 'outbound-ledger',
  slots: [
    { slot: 'tools.section', label: 'Sites the Browser window reached', render: LedgerSection },
  ],
};
