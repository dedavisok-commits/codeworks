import type { WebFeature } from '../types';
import CodeCheck from './CodeCheck';

/**
 * Free-licence code check: the Code check button and its result line in the Error inbox's button row. The
 * server side and the definition: server/src/features/code-check/. Help: web/src/help/topics/code-check.md.
 */
export const feature: WebFeature = {
  id: 'code-check',
  slots: [{ slot: 'errors.button', label: 'Code check', render: CodeCheck }],
};
