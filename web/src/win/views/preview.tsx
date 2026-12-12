import { useMemo } from 'react';
import type { SessionView } from '../../lib/types';
import { lazyPage } from '../../lib/lazyPage';

const PreviewPanel = lazyPage(() => import('../../panels/Preview'));

/**
 * The Preview window: its Detected ports list this session's project first, and it keeps its own last page under its
 * window id (it unmounts on a worksheet switch and comes back with it).
 */
export default function PreviewWindow({ session, winId }: { session: SessionView; winId: string }) {
  const params = useMemo(() => ({ session: session.id, win: winId }), [session.id, winId]);
  return <PreviewPanel params={params} />;
}
