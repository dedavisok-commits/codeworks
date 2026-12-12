import type { WindowProps } from '../../features/types';
import { lazyPage } from '../../lib/lazyPage';
import { InProject } from './shared';

const ArtifactsView = lazyPage(() => import('../parts/Artifacts'));

/** The project the session was started in (not where Claude has cd'd to since), as the server's tools and delivery take it: keeps its state under this window's id. */
export default function ArtifactsWindow({ session, winId }: WindowProps) {
  return <InProject session={session} what="Artifacts" launched>{(p) => <ArtifactsView key={p} session={session} project={p} winId={winId} />}</InProject>;
}
