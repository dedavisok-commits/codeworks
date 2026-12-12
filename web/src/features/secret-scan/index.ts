import type { WebFeature } from '../types';
import SecretScan from './SecretScan';

/**
 * Secret scan on the way out: the Secret scan button in the Error inbox's button row, with the list of what was
 * stopped and the typed Allow. The server side and the definition: server/src/features/secret-scan/. Help: web/src/help/topics/secret-scan.md.
 */
export const feature: WebFeature = {
  id: 'secret-scan',
  slots: [{ slot: 'errors.button', label: 'Secret scan', render: SecretScan }],
};
