import type { WindowProps } from '../../features/types';
import { lazyPage } from '../../lib/lazyPage';

const ToolsView = lazyPage(() => import('../parts/ToolsView'));

export default function ToolsWindow({ session }: WindowProps) {
  return <ToolsView session={session} />;
}
