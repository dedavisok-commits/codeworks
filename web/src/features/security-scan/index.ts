import type { WebFeature } from '../types';
import SecurityScan from './SecurityScan';

/**
 * Security scan: a button on each of Home's project rows opens the scan's dialog (start a scan, read the report,
 * pick findings for patch drafts). The server side and the definition: server/src/features/security-scan/. Help:
 * web/src/help/topics/security-scan.md.
 */
export const feature: WebFeature = {
  id: 'security-scan',
  slots: [{ slot: 'home.projectRow', label: 'Security scan', render: SecurityScan }],
};
