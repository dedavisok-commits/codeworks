import type { WebFeature } from '../types';
import { PreviewLaunch } from './PreviewLaunch';

/**
 * Preview launch, web side: a "Dev servers" button in the Preview toolbar (slot preview.button) that opens the read-only list from the
 * project's .claude/launch.json. It stays out of sight for a project with no such file. Title, group and switch are on the server
 * (server/src/features/preview-launch/index.ts). Nothing runs when this module loads.
 */
export const feature: WebFeature = {
  id: 'preview-launch',
  slots: [{ slot: 'preview.button', label: 'Dev servers', order: 50, render: PreviewLaunch }],
};
