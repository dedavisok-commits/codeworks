import type { WindowProps } from '../../features/types';
import { lazyPage } from '../../lib/lazyPage';
import { InProject } from './shared';

const NotepadView = lazyPage(() => import('../parts/Notepad'));

export default function NotepadWindow({ session }: WindowProps) {
  return <InProject session={session} what="Notepad">{(p) => <NotepadView session={session} project={p} />}</InProject>;
}
