import type { SlotProps } from '../types';
import { levelLine, useLevel } from './learning';

/**
 * Status & helpers' Learning level line (slot status.section): the current level of the project this session belongs to, one
 * line, with Coach's files when it has any. It changes in the New session dialog's Learning row.
 */
export default function StatusSection({ session }: SlotProps['status.section']) {
  const v = useLevel(session.host ? null : `/api/learning-dial/session?session=${encodeURIComponent(session.id)}`);
  if (!v) return null;
  return (
    <section data-testid="learning-status" aria-label="Learning level" style={{ display: 'grid', gap: 2 }}>
      <b>Learning dial</b>
      <span>{levelLine(v)}</span>
      {v.level === 'coach' && <span style={{ opacity: 0.8 }}>{v.files.length ? `Claude will not edit: ${v.files.join(', ')}` : 'Claude will not edit any file in the project.'}</span>}
    </section>
  );
}
