import type { WindowProps } from '../../features/types';
import { lazyPage } from '../../lib/lazyPage';
import { InProject } from './shared';

const ModsView = lazyPage(() => import('../parts/Mods'));

/** The project the session was started in (not where Claude has cd'd to since), as the server's tools and delivery take it: mods are turned on per project. */
export default function ModsWindow({ session }: WindowProps) {
  return <InProject session={session} what="Mods" launched>{(p) => <ModsView key={p} session={session} project={p} />}</InProject>;
}
