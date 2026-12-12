import { useState } from 'react';
import { Button, Text, tokens } from '@fluentui/react-components';
import { ArrowDownload16Regular, Open16Regular, Document20Regular } from '@fluentui/react-icons';
import { BOX } from '../../lib/box';

/**
 * A file Claude sent with SendUserFile. That tool delivers to the Claude app's view of the session, so the Conversation
 * window shows it too (served by /api/history/:id/sent-file, found through the session's transcript).
 */
export interface SentFile { tool: string; index: number; name: string; path: string; caption?: string }

const IMAGE_FILE = /\.(png|jpe?g|gif|webp|avif|bmp|svg)$/i;
export const sentFileUrl = (sessionId: string, f: Pick<SentFile, 'tool' | 'index'>) =>
  `/api/history/${encodeURIComponent(sessionId)}/sent-file?tool=${encodeURIComponent(f.tool)}&i=${f.index}`;

/** What a file sent by a session on another box says: its path names a file on the box, not one on this server. */
export const BOX_SENT_FILE = 'Not available for sessions on other boxes yet';

/**
 * One sent file: an image inline (click for full size), anything else as a chip; Open and Save either way. A session on
 * another box (`box`) sent a file on that box: nothing is fetched, since the same path on this server is another file.
 */
function SentFileView({ sessionId, f, box }: { sessionId: string; f: SentFile; box?: boolean }) {
  const [gone, setGone] = useState(false);
  const url = sentFileUrl(sessionId, f);
  const image = IMAGE_FILE.test(f.name);
  if (box) return <Text size={200} data-testid="sent-file-box" style={{ color: tokens.colorNeutralForeground3 }}>{f.name}: {BOX_SENT_FILE}.</Text>;
  if (gone) return <Text size={200} style={{ color: tokens.colorNeutralForeground3 }}>{f.name} is no longer on {BOX} (it was in Claude's scratch folder and was cleared before CodeWorks kept a copy).</Text>;
  return (
    <div style={{ display: 'grid', gap: 4, justifyItems: 'start' }} data-testid="sent-file">
      {image ? (
        <a href={url} target="_blank" rel="noreferrer" title="Open full size in a new tab">
          <img src={url} alt={f.caption || f.name} loading="lazy" onError={() => setGone(true)}
            style={{ display: 'block', maxWidth: '100%', maxHeight: 480, borderRadius: 8, border: `1px solid ${tokens.colorNeutralStroke2}`, background: '#fff' }} />
        </a>
      ) : (
        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6, padding: '4px 10px', borderRadius: 6, background: tokens.colorNeutralBackground3 }}>
          <Document20Regular />{f.name}
        </span>
      )}
      <div style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
        {image && <Text size={200} style={{ color: tokens.colorNeutralForeground3 }} title={f.path}>{f.name}</Text>}
        <Button size="small" appearance="subtle" icon={<Open16Regular />} as="a" href={url} target="_blank" rel="noreferrer">Open</Button>
        <Button size="small" appearance="subtle" icon={<ArrowDownload16Regular />} as="a" href={url} download={f.name}>Save</Button>
      </div>
    </div>
  );
}

/** Pictures and files Claude sent with SendUserFile, grouped per send with its caption. */
export function SentFiles({ sessionId, files, box }: { sessionId: string; files: SentFile[]; box?: boolean }) {
  const groups: Array<{ tool: string; caption?: string; files: SentFile[] }> = [];
  for (const f of files) {
    const g = groups.find((x) => x.tool === f.tool);
    if (g) g.files.push(f); else groups.push({ tool: f.tool, caption: f.caption, files: [f] });
  }
  return (
    <div style={{ display: 'grid', gap: 10, margin: '6px 0' }}>
      {groups.map((g) => (
        <figure key={g.tool} style={{ margin: 0, display: 'grid', gap: 6 }}>
          {g.caption && <figcaption><Text weight="semibold">{g.caption}</Text></figcaption>}
          {g.files.map((f) => <SentFileView key={f.index} sessionId={sessionId} f={f} box={box} />)}
        </figure>
      ))}
    </div>
  );
}
