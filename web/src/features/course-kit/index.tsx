import type { WebFeature } from '../types';
import { AssignmentTab } from './AssignmentTab';
import { CourseRow } from './CourseRow';
import { MarkCard } from './MarkCard';
import { SkillScoreCard } from './SkillScoreCard';

/** Course kit. Its title, group and switch come from the server definition (server/src/features/course-kit). */
export const feature: WebFeature = {
  id: 'course-kit',
  slots: [
    { slot: 'newProject.row', label: 'Get an assignment from a course', order: 20, render: CourseRow },
    { slot: 'home.card', label: 'Mark skill-lab hand-ins', order: 91, render: MarkCard },
    { slot: 'home.card', label: 'Score a course\'s skills', order: 90, render: SkillScoreCard },
    { slot: 'plan.tab', label: 'Assignment', order: 70, render: AssignmentTab },
  ],
};
