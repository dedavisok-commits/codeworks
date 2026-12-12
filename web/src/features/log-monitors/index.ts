import type { WebFeature } from '../types';
import LogMonitorSwitch from './LogMonitorSwitch';

/**
 * Log monitors: the per-project switch in the Error inbox's button row. The server side and the definition:
 * server/src/features/log-monitors/. Help: web/src/help/topics/log-monitors.md.
 */
export const feature: WebFeature = {
  id: 'log-monitors',
  slots: [{ slot: 'errors.button', label: 'Tell Claude about new errors', render: LogMonitorSwitch }],
};
