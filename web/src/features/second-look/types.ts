export interface Finding {
  file: string;
  line: number;
  severity: 'high' | 'medium' | 'low';
  category: string;
  summary: string;
  scenario: string;
  state: 'open' | 'sent' | 'dismissed';
}

export interface Review {
  id: string;
  status: 'waiting' | 'reported';
  covers: string;
  commit: string;
  session: string;
  startedAt: number;
  reportedAt: number | null;
  summary: string;
  capped: boolean;
  findings: Finding[];
  /** Waiting, but its helper has ended: it will not report. */
  endedWithoutReport?: boolean;
  /** The session that made the changes is running, so Send can reach it. */
  canSend?: boolean;
}
