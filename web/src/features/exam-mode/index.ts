import type { WebFeature } from '../types';
import ExamAlert from './ExamAlert';
import ExamRow from './ExamRow';

/**
 * Exam mode, web side: "Exam until HH:MM" in the top bar and a line in New session while this server's exam flag is
 * on. Server side and definition: server/src/features/exam-mode/. Help: web/src/help/topics/exam-mode.md.
 */
export const feature: WebFeature = {
  id: 'exam-mode',
  slots: [
    { slot: 'topbar.item', label: 'Exam until', order: 40, render: ExamAlert },
    { slot: 'newSession.row', label: 'Exam mode', order: -5, render: ExamRow },
  ],
};
