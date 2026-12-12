import { Text } from '@fluentui/react-components';
import { useRisk } from '../risk-approvals/useRisk';
import type { SessionView } from '../../lib/types';

/**
 * While presenting, the approval cards (a risky command, a new package) are not drawn: they show the raw command. A held command
 * would then stall the lesson with no sign, so this one neutral line stands in. It reads the holds of the presented session only
 * and shows no command, name or number.
 */
export default function HoldNotice({ session }: { session: SessionView }) {
  const risk = useRisk(session.id);
  const pkg = useRisk(session.id, 4000, '/api/package-check');
  const waiting = [...(risk.list?.holds ?? []), ...(pkg.list?.holds ?? [])].some((h) => h.state === 'waiting' && h.sessionId === session.id);
  if (!waiting) return null;
  return <Text role="alert" size={300} weight="semibold" data-testid="present-hold" style={{ display: 'block', padding: '6px 10px', background: '#fef3c7', color: '#92400e' }}>A command is waiting for your approval. Press Exit presenting to answer it.</Text>;
}
