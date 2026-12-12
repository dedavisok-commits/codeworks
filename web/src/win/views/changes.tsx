import type { WindowProps } from '../../features/types';
import { lazyPage } from '../../lib/lazyPage';

const FilesPanel = lazyPage(() => import('../../panels/Files'));

export default function ChangesWindow({ session }: WindowProps) {
  return <FilesPanel params={{ cwd: session.cwd, sessionId: session.id, tab: 'changes' }} />;
}
