import type { WebFeature } from '../types';
import CheckStrip from './CheckStrip';

/**
 * Cold-start check for handoffs, web side: a strip in the Conversation window (slot conversation.strip) with what the check
 * found, Ask Claude to fix it and Clear anyway. Title, group and switch: server/src/features/handoff-check/index.ts. Nothing runs when
 * this module loads.
 */
export const feature: WebFeature = {
  id: 'handoff-check',
  slots: [{ slot: 'conversation.strip', label: 'Handoff check', order: 30, render: CheckStrip }],
};
