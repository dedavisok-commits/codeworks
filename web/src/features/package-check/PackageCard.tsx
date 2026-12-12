import type { SlotProps } from '../types';
import { HeldCommand } from '../risk-approvals/ApprovalCard';
import { useRisk } from '../risk-approvals/useRisk';

/**
 * The New-package check's card at the top of the Conversation window while a command that adds a package is held: what
 * was found about each package, the whole command, and the typed box. It is Risk-tiered approvals' card (HeldCommand: the
 * same scroll gate, typed words and hash), reading this feature's own holds through its own person-only routes.
 */
export function PackageCard({ session }: SlotProps['conversation.topCard']) {
  const { list, answer } = useRisk(session.id, 4000, '/api/package-check');
  const waiting = (list?.holds ?? []).filter((h) => h.state === 'waiting' && h.sessionId === session.id);
  if (!waiting.length) return null;
  return <div style={{ display: 'grid', gap: 6 }} data-testid="package-card">{waiting.map((h) => <HeldCommand key={h.id} h={h} answer={answer} />)}</div>;
}
