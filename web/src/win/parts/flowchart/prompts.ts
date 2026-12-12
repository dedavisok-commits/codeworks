import { owner } from '../../../lib/owner';
import { api } from '../../../lib/api';
import type { DiagramKind } from './model/types';

/**
 * The two messages the Flowchart window sends to the project's Claude session,
 * and the call that puts one in the session's Up next list. The wording names the owner through owner(), never a name.
 */

/** The name rule for a diagram, the Design board's: letters, digits, space, underscore and dash; starts with a letter or digit. */
export const DIAGRAM_NAME_RE = /^[a-z0-9][a-z0-9 _-]{0,60}$/i;

/** Which Mermaid syntax the drag-and-drop editor understands, per kind: a diagram inside it opens on the canvas. */
export const EDITABLE_SUBSET: Record<DiagramKind, string> = {
  flowchart:
    'Flowchart: start with `flowchart TD` (or LR). Boxes use the bracket forms A[text], A(text), A([text]), A{text}, A((text)), A[(text)] (quote a label that has brackets or punctuation: A["Pay (card)"]). Links are -->, ---, -.-> and ==>, with a label as A -->|text| B. Subgraphs are fine. Do not use the A@{ shape: ... } syntax. Links go between boxes, never to the id of a subgraph. Comments go on their own line.',
  screenflow:
    'Screen flow: a flowchart (`flowchart LR`) whose first line is the comment `%% Screen flow: each box is a screen, each arrow is what the user does to get to the next one`. Screens are round boxes A(Sign in page), choices are A{...}, links are A -->|click Save| B. Same rules as a flowchart: no A@{ shape: ... } syntax.',
  state:
    'State diagram: start with `stateDiagram-v2`. Use [*] for start and end, S1 --> S2 : label for changes, state "Long name" as S1 for readable names, and state X <<choice>> for a decision. No composite states (state X { ... }) and no concurrency (--).',
  er:
    'Database layout: start with `erDiagram`. Relationships look like USERS ||--o{ ORDERS : places (use only the symbols || |o o| }o o{ }| |{ and a one-word or quoted label). Tables are blocks, USERS { int id PK  string email  int plan_id FK }, with a type and a name per column and PK or FK after it. No entity aliases (A["alias"]) and no word cardinalities ("one or more").',
  sequence:
    'Sequence diagram: start with `sequenceDiagram`. Any Mermaid sequence syntax is fine (participants, ->>, -->>, notes, loops).',
  other:
    'Use plain Mermaid text that starts with flowchart, stateDiagram-v2, erDiagram or sequenceDiagram.',
};

export interface DrawFromCodeInput {
  project: string;
  name: string;
  kind: DiagramKind | 'any';
  /** What the person asked for, in their words. */
  what: string;
  /** The diagram already exists: read it first and change it, keeping the ids that still apply. */
  redraw: boolean;
}

const KIND_WORDS: Record<Exclude<DiagramKind, 'other'>, string> = {
  flowchart: 'a flowchart',
  screenflow: 'a screen flow',
  state: 'a state diagram',
  er: 'a database layout (erDiagram)',
  sequence: 'a sequence diagram',
};

const quotePath = (p: string) => (/\s/.test(p) ? `"${p}"` : p);
const MAX_WHAT = 400;

/** The request on one line, in double quotes (inner double quotes become single ones). */
function quoted(what: string): string {
  const t = what.replace(/\s+/g, ' ').trim().replace(/"/g, "'");
  return `"${t.length > MAX_WHAT ? `${t.slice(0, MAX_WHAT - 1)}…` : t}"`;
}

/** "Draw this from the code": the project's session reads the code and writes docs/diagrams/<name>.mmd. */
export function buildDrawFromCodePrompt({ project, name, kind, what, redraw }: DrawFromCodeInput): string {
  const file = quotePath(`${project}/docs/diagrams/${name}.mmd`);
  const k = kind === 'any' || kind === 'other' ? null : kind;
  const kindLine = k
    ? `Draw ${KIND_WORDS[k]}.`
    : 'Pick the kind that fits best: flowchart, screen flow (a flowchart whose first line is the comment `%% Screen flow: ...`), database layout (erDiagram), sequence diagram or state diagram.';
  const subset = k ? EDITABLE_SUBSET[k] : [EDITABLE_SUBSET.flowchart, EDITABLE_SUBSET.state, EDITABLE_SUBSET.er].join(' ');
  return [
    `${owner()} wants a diagram of this project (${project}) drawn from its real code. Read the code; don't guess. The request: ${quoted(what)}`,
    `Write the diagram as Mermaid text to ${file} (create docs/diagrams if it isn't there). ${kindLine}`,
    ...(redraw ? ['This diagram already exists: read it first, keep the ids of boxes that still apply (so their places stay), and change what the code shows differently.'] : []),
    `Stay within the syntax the Flowchart window's editor understands, so ${owner()} can keep editing it by dragging boxes. ${subset}`,
    'Use the real names from the code and short labels, at most about 30 boxes. Don\'t touch the .layout.json file beside it: the window places new boxes itself. The window shows your changes highlighted.',
    'When it is written, summarise in a few lines what you drew and anything that surprised you.',
  ].join('\n');
}

/** "Build from this diagram": the diagram is the plan; the session makes the code match it. */
export function buildBuildFromDiagramPrompt({ project, name }: { project: string; name: string }): string {
  const file = quotePath(`docs/diagrams/${name}.mmd`);
  return [
    `Make the code of this project (${project}) match the diagram ${file}. The diagram is the plan.`,
    `Read ${file} (Mermaid text) and the code that exists now first, then change the code so it does what the diagram shows.`,
    'If something in the diagram is unclear or contradicts the code, say what is unclear instead of guessing.',
    `Don't edit the diagram unless ${owner()} asks you to.`,
    'Ask before deleting files or changing a database.',
    'When you are done, report what you changed.',
  ].join('\n');
}

/** Put a message in the session's Up next list: it goes as soon as the session is free. Resolves with the job's id (j4). */
export async function sendToClaude(sessionId: string, text: string): Promise<{ jobId: string }> {
  const r = await api<{ job: { id: string } }>(`/api/sessions/${encodeURIComponent(sessionId)}/up-next`, { body: { text } });
  return { jobId: r.job.id };
}
