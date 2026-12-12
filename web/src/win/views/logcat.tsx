import type { WindowProps } from '../../features/types';
import { lazyPage } from '../../lib/lazyPage';

const LogcatView = lazyPage(() => import('../parts/LogcatView'));

export default function LogcatWindow({ session }: WindowProps) {
  return <LogcatView session={session} />;
}
