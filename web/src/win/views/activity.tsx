import type { WindowProps } from '../../features/types';
import { lazyPage } from '../../lib/lazyPage';

const ActivityPanel = lazyPage(() => import('../../panels/Activity'));

export default function ActivityWindow({ session }: WindowProps) {
  return <ActivityPanel params={{ session: session.id }} />;
}
