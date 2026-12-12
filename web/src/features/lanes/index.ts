import type { WebFeature } from '../types';
import CopySite from './CopySite';
import SiteButton from './SiteButton';

/**
 * Own site per copy, web side: the Changes window's Copy site tab (an own copy's port, database and .env
 * files, and Take away) and a Preview button that opens the copy's own site. The definition and the server side:
 * server/src/features/lanes/. Help: web/src/help/topics/lanes.md.
 */
export const feature: WebFeature = {
  id: 'lanes',
  slots: [
    { slot: 'changes.tab', label: 'Copy site', order: 110, render: CopySite },
    { slot: 'preview.button', label: "Copy's site", order: 60, render: SiteButton },
  ],
};
