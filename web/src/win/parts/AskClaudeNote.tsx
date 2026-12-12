import { Text, makeStyles, tokens } from '@fluentui/react-components';
import { ChatBubblesQuestion16Regular } from '@fluentui/react-icons';
import { fmtTime, short, type AskNote } from './askClaude';

/**
 * The Conversation window's one-line note where an Ask AI answer came in (the answer itself is in the Ask AI
 * window). Imported by views.tsx directly, so it must not import views.tsx.
 */

const useStyles = makeStyles({
  row: { display: 'flex', justifyContent: 'center' },
  note: {
    display: 'inline-flex', gap: '6px', alignItems: 'baseline', maxWidth: '92%', padding: '3px 12px', borderRadius: '999px',
    border: `1px solid ${tokens.colorNeutralStroke2}`, background: tokens.colorNeutralBackground2,
  },
  icon: { color: '#7c3aed', alignSelf: 'center', flexShrink: 0 },
  muted: { color: tokens.colorNeutralForeground3, whiteSpace: 'nowrap' },
});

export default function AskClaudeNote({ note, now = Date.now() }: { note: AskNote; now?: number }) {
  const s = useStyles();
  const who = note.helper ? `A helper found the answer to ${note.qid}` : `Claude answered ${note.qid}`;
  return (
    <div className={s.row} data-testid="ask-claude-note" data-qid={note.qid}>
      <span className={s.note}>
        <ChatBubblesQuestion16Regular className={s.icon} />
        <Text size={200}><b>Ask AI</b> · {`${who}: "${short(note.question, 80)}". The answer is in the Ask AI window.`}</Text>
        <Text size={200} className={s.muted}>{fmtTime(note.ts, now)}</Text>
      </span>
    </div>
  );
}
