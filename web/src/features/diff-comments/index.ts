import type { WebFeature } from '../types';
import DiffCommentsBanner from './Banner';
import DiffComments from './DiffComments';

/**
 * Line comments on the diff: comment on lines of a diff in the Changes window and send them to Claude as
 * one message. The server side and the definition: server/src/features/diff-comments/. Help:
 * web/src/help/topics/diff-comments.md.
 */
export const feature: WebFeature = {
  id: 'diff-comments',
  slots: [
    { slot: 'changes.diff', label: 'Line comments: click a line number to comment, then send them all to Claude', render: DiffComments },
    { slot: 'changes.banner', label: 'Line comments waiting to be sent', order: 40, render: DiffCommentsBanner },
  ],
};
