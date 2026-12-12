import type { WindowProps } from '../../features/types';
import { lazyPage } from '../../lib/lazyPage';
import { InProject } from './shared';

const WaitingOnYouView = lazyPage(() => import('../parts/WaitingOnYou'));

/** The project the session was started in (not where Claude has cd'd to since), as the server's tools and delivery take it: the window shows the list its own session adds to and its buttons reach that session. */
export default function WaitingOnYouWindow({ session }: WindowProps) {
  return <InProject session={session} what="Waiting On You" launched>{(p) => <WaitingOnYouView key={p} session={session} project={p} />}</InProject>;
}
