import type { WindowProps } from '../../features/types';
import { lazyPage } from '../../lib/lazyPage';
import { InProject } from './shared';

const CodeView = lazyPage(() => import('../parts/Code'));

/** The project the session was started in (not where Claude has cd'd to since), as the server's tools and delivery take it: the editor on the project's folder (code-server behind CodeWorks' sign-in). */
export default function CodeWindow({ session, winId }: WindowProps) {
  return <InProject session={session} what="Code" launched>{(p) => <CodeView key={p} session={session} project={p} winId={winId} />}</InProject>;
}
