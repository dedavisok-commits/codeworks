export interface WhereFix { command: string | null; note: string }
export interface WhereRow {
  id: string; kind: string; title: string; text: string; tokens: number | null; share: number | null; basis: string; lookedBack: string; fix: WhereFix | null;
}
export interface WhereReport { sessionId: string; rows: WhereRow[]; version: string | null; note: string; limits: string[]; at: number }
export interface AllRow { sessionId: string; project: string; hidden: boolean; tokens: number; top: WhereRow[] }
export interface AllReport { sessions: AllRow[]; /** Sessions past the server's cut to 30, not listed. */ more?: number; version: string | null; note: string; at: number }
