import type { WindowProps } from '../../features/types';
import { lazyPage } from '../../lib/lazyPage';
import { InProject } from './shared';

const FlowchartView = lazyPage(() => import('../parts/flowchart/Flowchart'));

/** The project the session was started in (not where Claude has cd'd to since), as the server's tools and delivery take it: keeps its state under this window's id. */
export default function FlowchartWindow({ session, winId, scale }: WindowProps) {
  return <InProject session={session} what="The Flowchart window" launched>{(p) => <FlowchartView key={p} session={session} project={p} winId={winId} scale={scale} />}</InProject>;
}
