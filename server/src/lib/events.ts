/** The one normalized event shape. Dashboard and feed are views over these. */
export interface CwEvent {
  id: number;
  ts: number; // epoch ms
  session_id: string;
  project: string;
  agent: string; // 'main' or subagent id/type
  kind: string;
  summary: string;
  payload: unknown;
  /** The box the event came from (remote/ingest.ts); absent means this server itself. */
  host?: string;
}
export type NewCwEvent = Omit<CwEvent, 'id'>;
