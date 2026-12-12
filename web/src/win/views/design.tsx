import { useEffect, useMemo, useState } from 'react';
import { Spinner } from '@fluentui/react-components';
import { useBoardRequest, type BoardRequest } from '../boardRequests';
import type { SessionView } from '../../lib/types';
import { lazyPage } from '../../lib/lazyPage';
import { useSessionProject, NotAProject } from './shared';

const BoardPanel = lazyPage(() => import('../../panels/Board'));

/**
 * The Design board window: shows the session's project, or the board a request names (taken once, like file links).
 * A folder session has no boards of its own, until a request names a project's board.
 */
export default function DesignWindow({ session }: { session: SessionView }) {
  const req = useBoardRequest((r) => r.req);
  const { project, known } = useSessionProject(session.cwd, session.host);
  const projectPath = project?.path ?? null;
  const [taken, setTaken] = useState<BoardRequest | null>(null);
  useEffect(() => {
    if (!req) return;
    const store = useBoardRequest.getState();
    if (req.seq <= store.handled) return;
    store.done(req.seq);
    setTaken(req);
  }, [req]);
  const params = useMemo(() => (taken ? { project: taken.project, name: taken.name, capture: taken.capture, seq: taken.seq } : projectPath ? { project: projectPath } : null), [taken, projectPath]);
  if (!params) return known ? <NotAProject what="The Design board" cwd={session.cwd} /> : <div style={{ padding: 16 }}><Spinner size="tiny" /></div>;
  return <BoardPanel params={params} />;
}
