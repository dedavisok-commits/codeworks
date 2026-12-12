import type { WebFeature } from '../types';
import { GradeTab } from './GradeTab';

/** Autograding. Its title, group and switch come from the server definition (server/src/features/autograding). */
export const feature: WebFeature = {
  id: 'autograding',
  slots: [
    { slot: 'plan.tab', label: 'Grade', order: 80, render: GradeTab },
  ],
};
