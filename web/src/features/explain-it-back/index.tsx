import type { WebFeature } from '../types';
import ExplainBanner from './ExplainBanner';

export const feature: WebFeature = {
  id: 'explain-it-back',
  slots: [{ slot: 'changes.banner', label: 'Explain my work: practice questions about your own changes', order: 50, render: ExplainBanner }],
};
