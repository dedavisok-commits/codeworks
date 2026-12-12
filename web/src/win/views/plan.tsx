import type { WindowProps } from '../../features/types';
import { lazyPage } from '../../lib/lazyPage';
import { InProject } from './shared';

const PlanView = lazyPage(() => import('../parts/Plan'));

/** The project's roadmap board (Idea, Planned, Building, Done) and its requirements; keeps its state under this window's id. */
export default function PlanWindow({ session, winId }: WindowProps) {
  return <InProject session={session} what="The Plan window">{(p) => <PlanView key={p} session={session} project={p} winId={winId} />}</InProject>;
}
