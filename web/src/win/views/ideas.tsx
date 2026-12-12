import type { WindowProps } from '../../features/types';
import { lazyPage } from '../../lib/lazyPage';
import { InProject } from './shared';

const FutureIdeasView = lazyPage(() => import('../parts/FutureIdeas'));

/** Keyed by project: when the session's folder moves into another project (Claude cd'd into a nested app), the window starts afresh on it, so no dialog or late answer of the old project's list lands in the new one. */
export default function FutureIdeasWindow({ session, winId }: WindowProps) {
  return <InProject session={session} what="The Future ideas list">{(p) => <FutureIdeasView key={p} session={session} project={p} winId={winId} />}</InProject>;
}
