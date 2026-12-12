/**
 * What kind of diagram a Mermaid file is: read from its first statement,
 * after any front matter, `%%{...}%%` directives, comments and blank lines. A flowchart whose first comment line starts
 * `%% Screen flow` is a screen flow.
 */
import type { DiagramKind } from './types';
import { lineRoles, splitLines } from './text';

/** The kind a header statement names (`flowchart LR`, `stateDiagram-v2`...), or other. */
export function kindOfHeader(header: string): DiagramKind {
  const t = header.trim();
  if (/^(graph|flowchart)(?=$|[\s;])/.test(t)) return 'flowchart';
  if (/^stateDiagram(-v2)?(?=$|[\s;])/.test(t)) return 'state';
  if (/^erDiagram(?=$|[\s;])/.test(t)) return 'er';
  if (/^sequenceDiagram(?=$|[\s;])/.test(t)) return 'sequence';
  return 'other';
}

/** True when the comment line marks a screen flow (`%% Screen flow: ...`; case and spacing after %% don't matter). */
export function isScreenFlowMarker(comment: string): boolean {
  return /^%%\s*screen flow/i.test(comment.trim());
}

export function detectKind(text: string): DiagramKind {
  const lines = splitLines(text);
  const roles = lineRoles(lines);
  const first = roles.indexOf('content');
  if (first === -1) return 'other';
  const kind = kindOfHeader(lines[first].text);
  if (kind !== 'flowchart') return kind;
  const firstComment = roles.indexOf('comment');
  return firstComment !== -1 && isScreenFlowMarker(lines[firstComment].text) ? 'screenflow' : 'flowchart';
}
