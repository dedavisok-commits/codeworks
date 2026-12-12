import type { WebFeature } from '../types';
import MobileFlowsWindow from './MobileFlowsWindow';

/** The Mobile flows window (server: server/src/features/android-flows/), shown while Android tools is switched on. */
export const feature: WebFeature = {
  id: 'android-flows',
  views: { mobileflows: MobileFlowsWindow },
};
