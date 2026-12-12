import type { WebFeature } from '../types';
import CompatAlert from './CompatAlert';

/**
 * The compatibility check, web side: a top bar button while the Claude Code on this server is newer than the one
 * this CodeWorks was tested with, or the tested-version date has passed. The definition and the route:
 * server/src/features/claude-compat/. Help: web/src/help/topics/claude-compat.md. The "tested with" line is in Settings ›
 * Claude Code hooks.
 */
export const feature: WebFeature = {
  id: 'claude-compat',
  slots: [{ slot: 'topbar.item', label: 'Compatibility check', order: 60, render: CompatAlert }],
};
