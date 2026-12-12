import { useState } from 'react';
import { Button, Text, tokens } from '@fluentui/react-components';
import { useApp } from '../../store/app';
import type { NewSessionFill } from '../types';
import { buildStartLink } from './link';

/** Copy as start link (slot newSession.row): a link to this server's New session with the project, mode and message as they are now. */
export function CopyLink({ folder, boxes }: { folder: string | null; boxes?: NewSessionFill }) {
  const projects = useApp((s) => s.projects);
  const [said, setSaid] = useState('');
  const copy = async () => {
    const project = projects.find((p) => p.path === folder)?.name ?? '';
    const r = buildStartLink(`${location.origin}${location.pathname}`, { project, mode: boxes?.mode ?? '', prompt: boxes?.prompt ?? '' });
    if ('problem' in r) { setSaid(r.problem); return; }
    try { await navigator.clipboard.writeText(r.url); setSaid(`Copied. ${project ? '' : 'It names no project (this folder is not a project). '}${boxes?.mode && !['manual', 'plan', 'acceptEdits'].includes(boxes.mode) ? 'The mode is left out: a link only sets Ask me first, Plan only or Accept file edits. ' : ''}Anyone who opens it needs a login here, and must press Start themselves. Never put a secret in a link.`); }
    catch { setSaid("The browser wouldn't let CodeWorks copy. Select the address and copy it by hand: " + r.url); }
  };
  return (
    <div style={{ display: 'grid', gap: 4 }} data-testid="start-link-copy">
      <div><Button size="small" onClick={() => void copy()}>Copy as start link</Button></div>
      {said && <Text size={200} role="status" data-testid="start-link-said" style={{ color: tokens.colorNeutralForeground3 }}>{said}</Text>}
    </div>
  );
}
