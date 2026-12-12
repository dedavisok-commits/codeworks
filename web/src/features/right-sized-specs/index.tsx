import type { WebFeature } from '../types';
import SizeRow from './SizeRow';
import ExportBlock from './ExportBlock';

export const feature: WebFeature = {
  id: 'right-sized-specs',
  slots: [
    { slot: 'interview.row', label: 'Spec size and start from a spec folder', order: 10, render: SizeRow },
    { slot: 'interview.finished', label: 'Export the spec as Spec Kit or Kiro', order: 10, render: ExportBlock },
  ],
};
