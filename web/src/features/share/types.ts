/** What GET /api/share answers (server/src/features/share/routes.ts). */
export type ShareState = 'starting' | 'checking' | 'live' | 'ended';
export interface ShareView {
  id: string; port: number; what: string; email: string; minutes: number; created: number; endsAt: number; state: ShareState;
  url: string; endedAt: number | null; endReason: string | null; endWords: string; note: string;
}
export interface ShareList {
  available: boolean; why: string;
  ports: Array<{ port: number; title: string }>;
  shares: ShareView[];
  limits: { durations: number[]; defaultMinutes: number; maxActive: number };
}
