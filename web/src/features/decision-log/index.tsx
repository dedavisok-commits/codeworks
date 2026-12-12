import type { WebFeature } from '../types';
import KeepButton from './KeepButton';

export const feature: WebFeature = {
  id: 'decision-log',
  slots: [{ slot: 'conversation.answer', label: 'Keep as decision', order: 50, render: KeepButton }],
};
