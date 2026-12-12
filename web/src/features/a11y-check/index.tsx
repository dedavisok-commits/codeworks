import type { WebFeature } from '../types';
import A11yButton from './A11yButton';

/**
 * Accessibility check, web side: a button in the Preview toolbar (slot preview.button) that opens the check dialog.
 * Title, group and switch are on the server (server/src/features/a11y-check/index.ts). Nothing runs when this loads.
 */
export const feature: WebFeature = {
  id: 'a11y-check',
  slots: [{ slot: 'preview.button', label: 'Accessibility check', order: 50, render: A11yButton }],
};
