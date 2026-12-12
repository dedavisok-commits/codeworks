import type { WebFeature } from '../types';
import BakeOffWindow from './BakeOffWindow';

/**
 * Bake-off, web side: the Bake-off window (Add window › Bake-off). The definition and the server side:
 * server/src/features/bake-off/. Help: web/src/help/topics/bakeoff.md.
 */
export const feature: WebFeature = {
  id: 'bake-off',
  views: { bakeoff: BakeOffWindow },
};
