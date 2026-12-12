import type { WindowProps } from '../../features/types';
import { lazyPage } from '../../lib/lazyPage';

const AskClaudeView = lazyPage(() => import('../parts/AskClaude'));

export default function AskClaudeWindow({ session }: WindowProps) {
  return <AskClaudeView session={session} />;
}
