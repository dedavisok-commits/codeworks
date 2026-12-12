import type { WebFeature } from '../types';
import ProofButton from './ProofButton';
import ProofWindow from './ProofWindow';

/**
 * Proof packet: the Proof window, and a Proof button in the Conversation window's header that opens it. The
 * server side and the definition: server/src/features/proof-packet/. Help: web/src/help/topics/proof.md.
 */
export const feature: WebFeature = {
  id: 'proof-packet',
  slots: [{ slot: 'conversation.header', label: 'Proof packet', render: ProofButton }],
  views: { proof: ProofWindow },
};
