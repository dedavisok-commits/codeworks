import type { WindowProps } from '../../features/types';
import { lazyPage } from '../../lib/lazyPage';

const AndroidBuildsView = lazyPage(() => import('../parts/AndroidBuilds'));

export default function AndroidBuildsWindow({ session }: WindowProps) {
  return <AndroidBuildsView session={session} />;
}
