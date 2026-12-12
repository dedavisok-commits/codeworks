import { useEffect } from 'react';
import AlertButton from '../../components/AlertButton';
import { clearAlert, raiseAlert } from '../../lib/alerts';
import { examLines } from './text';
import { useExam } from './useExam';

const KEY = 'exam-mode:on';

/** Top bar (slot topbar.item): "Exam until HH:MM" while this server's exam is on; nothing otherwise. It only tells. */
export default function ExamAlert() {
  const exam = useExam();
  const lines = exam ? examLines(exam) : null;
  useEffect(() => {
    if (!lines) { clearAlert(KEY); return; }
    raiseAlert({ key: KEY, source: 'exam-mode', text: lines.short, detail: lines.full, level: 'warn' });
    return () => clearAlert(KEY);
  }, [lines?.short, lines?.full]);
  return <AlertButton source="exam-mode" />;
}
