import type { WindowProps } from '../../features/types';
import { lazyPage } from '../../lib/lazyPage';

const ErrorInboxView = lazyPage(() => import('../parts/ErrorInbox'));

export default function ErrorInboxWindow({ session }: WindowProps) {
  return <ErrorInboxView session={session} />;
}
