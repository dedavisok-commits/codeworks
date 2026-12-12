import { useEffect, useState } from 'react';
import { api } from '../../lib/api';
import type { SlotProps } from '../types';
import { openSite, type LanesAnswer } from './CopySite';

/**
 * Preview's toolbar, for a session working in an own copy that has its own site: a button that opens the copy's
 * port through the preview, so the owner looks at the copy's site, not the live one. Nothing for any other session.
 */
export default function SiteButton({ session }: SlotProps['preview.button']) {
  const copyPath = session.ownCopy?.path;
  const copyProject = session.ownCopy?.project;
  const [port, setPort] = useState<number | null>(null);
  useEffect(() => {
    let live = true;
    setPort(null);
    if (!copyPath || !copyProject) return;
    api<LanesAnswer>(`/api/lanes?project=${encodeURIComponent(copyProject)}`)
      .then((r) => { const l = (Array.isArray(r?.copies) ? r.copies : []).find((c) => c.copy === copyPath)?.lane; if (live) setPort(l?.port ?? null); })
      .catch(() => { if (live) setPort(null); });
    return () => { live = false; };
  }, [copyPath, copyProject]);
  if (!copyPath || !port) return null;
  return <button className="btn sm" onClick={() => openSite(port)} title={`Open this copy's own site, port ${port}`} data-testid="lanes-preview">Copy's site ({port})</button>;
}
