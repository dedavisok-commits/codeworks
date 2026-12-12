import type { WindowProps } from '../../features/types';
import { lazyPage } from '../../lib/lazyPage';

const PhoneView = lazyPage(() => import('../parts/PhoneView'));

export default function PhoneWindow({ session }: WindowProps) {
  return <PhoneView session={session} />;
}
