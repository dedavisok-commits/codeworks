import { MessageBar, MessageBarBody } from '@fluentui/react-components';
import { examLines } from './text';
import { useExam } from './useExam';

/** New session (slot newSession.row): while an exam is on, says how this session will start. Nothing otherwise. */
export default function ExamRow() {
  const exam = useExam();
  if (!exam) return null;
  const l = examLines(exam);
  return (
    <MessageBar layout="multiline" intent="warning" data-testid="exam-mode-row">
      <MessageBarBody><b>{l.short}.</b> {l.full}</MessageBarBody>
    </MessageBar>
  );
}
