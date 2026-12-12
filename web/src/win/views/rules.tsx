import type { WindowProps } from '../../features/types';
import { lazyPage } from '../../lib/lazyPage';
import { InProject } from './shared';

const RulesMemoryView = lazyPage(() => import('../parts/RulesMemory'));

export default function RulesMemoryWindow({ session }: WindowProps) {
  return <InProject session={session} what="Rules & memory">{(p) => <RulesMemoryView session={session} project={p} />}</InProject>;
}
