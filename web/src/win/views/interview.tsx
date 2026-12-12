import type { WindowProps } from '../../features/types';
import { lazyPage } from '../../lib/lazyPage';

const InterviewView = lazyPage(() => import('../parts/Interview'));

export default function InterviewWindow({ session }: WindowProps) {
  return <InterviewView session={session} />;
}
