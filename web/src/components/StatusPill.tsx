import type { SessionStatus } from '../lib/types';

export const STATUS_LABEL: Record<SessionStatus, string> = {
  working: 'Working',
  needs_input: 'Needs you',
  idle: 'Idle',
  done: 'Done',
  failed: 'Error',
};

export default function StatusPill({ status, title }: { status: SessionStatus; title?: string }) {
  return <span className={`status ${status}`} title={title}>{STATUS_LABEL[status]}</span>;
}

export function ago(ts: number, now = Date.now()): string {
  const s = Math.max(0, Math.round((now - ts) / 1000));
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m ${s % 60}s`;
  const h = Math.floor(m / 60);
  if (h < 48) return `${h}h ${m % 60}m`;
  return `${Math.floor(h / 24)}d`;
}
