/** What the flows routes answer (server/src/features/flows/). */
export interface Target { testId?: string; role?: string; name?: string; label?: string; placeholder?: string; text?: string; css?: string; desc?: string }
export type Step =
  | { do: 'go'; path: string }
  | { do: 'click'; target: Target }
  | { do: 'fill'; target: Target; value: string }
  | { do: 'fill'; target: Target; secret: string }
  | { do: 'press'; key: string }
  | { do: 'expectText'; text: string }
  | { do: 'expectVisible'; target: Target }
  | { do: 'expectAddress'; path: string };
export interface RecordView { on: boolean; steps: Step[]; typing: boolean; truncated: boolean; skipped: Record<string, number> }
export interface FlowInfo { name: string; steps: number; checks: number; problem?: string }
export interface Summary {
  name: string; ok: boolean; at: number; ms: number; steps: number; ran: number; checks: string[]; warnings: string[]; retried: number; finalUrl: string; shot: boolean;
  failed?: { index: number; step: string; message: string };
}
export interface FlowList { project: string; flows: FlowInfo[]; results: Record<string, Summary>; ports?: Array<{ port: number; title: string }> }
export interface PortChoice { port: number; title: string; own?: boolean; projectPath?: string }
