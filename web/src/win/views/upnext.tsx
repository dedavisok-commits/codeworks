import type { WindowProps } from '../../features/types';
import { lazyPage } from '../../lib/lazyPage';

const UpNextView = lazyPage(() => import('../parts/UpNext'));

export default function UpNextWindow({ session }: WindowProps) {
  return <UpNextView session={session} />;
}
