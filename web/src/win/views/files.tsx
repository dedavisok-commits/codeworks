import { useEffect, useMemo, useState } from 'react';
import { useFileRequest, type FileRequest } from '../fileRequests';
import { useApp } from '../../store/app';
import type { SessionView } from '../../lib/types';
import { projectOfCwd } from '../parts/folderBrowser';
import { lazyPage } from '../../lib/lazyPage';

const FilesPanel = lazyPage(() => import('../../panels/Files'));

/** The Files window, which also opens files that links ask for (terminal file paths). */
export default function FilesWindow({ session }: { session: SessionView }) {
  const req = useFileRequest((r) => r.req);
  const projects = useApp((a) => a.projects);
  // Which requests this window takes: those from its project, or (a folder session) from its own folder. Only for
  // routing: the panel opens a file only when it is inside a project.
  const area = projectOfCwd(projects, session.cwd)?.path ?? session.cwd;
  // Each "open this file" request (terminal file link, /cw command) is taken by one Files window, once. The window
  // that took it keeps showing it; a window mounted later (worksheet switch, docking, layout change) does not reopen
  // an old request over whatever the owner has browsed to since.
  const [taken, setTaken] = useState<FileRequest | null>(null);
  useEffect(() => {
    if (!req) return;
    const mine = req.cwd === session.cwd || req.cwd === area || req.cwd.startsWith(area + '/') || (!req.cwd && req.path.startsWith(area + '/'));
    const store = useFileRequest.getState();
    if (!mine || req.seq <= store.handled) return;
    store.done(req.seq);
    setTaken(req);
  }, [req, session.cwd, area]);
  // Stable params per request, so the panel opens each request once.
  const params = useMemo(() => (taken ? { cwd: taken.cwd || session.cwd, sessionId: session.id, path: taken.path, line: taken.line, seq: taken.seq } : { cwd: session.cwd, sessionId: session.id }), [taken, session.cwd, session.id]);
  return <FilesPanel params={params} />;
}
