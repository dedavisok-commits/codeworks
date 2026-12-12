import type { WindowProps } from '../../features/types';
import { lazyPage } from '../../lib/lazyPage';
import { InProject } from './shared';

const DevConsoleView = lazyPage(() => import('../parts/DevConsole'));

/** The project the session was started in (not where Claude has cd'd to since), as the server's tools and delivery take it: as Waiting On You is. */
export default function DevConsoleWindow({ session }: WindowProps) {
  return <InProject session={session} what="Dev Console" launched>{(p) => <DevConsoleView key={p} session={session} project={p} />}</InProject>;
}
