import type { WindowProps } from '../../features/types';
import { lazyPage } from '../../lib/lazyPage';
import { InProject } from './shared';

const StyleGuideView = lazyPage(() => import('../parts/StyleGuide'));

export default function StyleGuideWindow({ session }: WindowProps) {
  return <InProject session={session} what="The Style guide">{(p) => <StyleGuideView session={session} project={p} />}</InProject>;
}
