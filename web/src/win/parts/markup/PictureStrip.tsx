import { useState } from 'react';
import { Button, Text, Tooltip, makeStyles, tokens } from '@fluentui/react-components';
import { ImageEdit16Regular } from '@fluentui/react-icons';
import { picturePaths } from './logic';
import { pictureSaved, pictureUrl, type SavedPicture } from './pictures';
import MarkupEditor from './MarkupEditor';

/**
 * The pictures in the message box, as small thumbnails above it, so the owner can check them before Send; each has
 * Mark up (the feature "Mark up pictures before they go to Claude"). Pictures pasted, dropped or uploaded, from the phone
 * page, and from the Phone and Browser windows all arrive here as paths in the session's uploads folder.
 */

const useStyles = makeStyles({
  // In the message box's column (Composer), the one part that shrinks when the window is short (the tablet's on-screen
  // keyboard): it scrolls instead of pushing the message box below the bottom of the window.
  strip: { display: 'flex', gap: '8px', flexWrap: 'wrap', alignItems: 'flex-start', flexShrink: 1, minHeight: 0, overflowY: 'auto' },
  tile: {
    display: 'grid', gap: '2px', justifyItems: 'center', padding: '4px', borderRadius: '6px', width: '112px',
    border: `1px solid ${tokens.colorNeutralStroke2}`, background: tokens.colorNeutralBackground2,
  },
  thumb: { width: '100px', height: '64px', objectFit: 'contain', cursor: 'pointer', borderRadius: '3px', background: tokens.colorNeutralBackground3, display: 'block' },
  none: { width: '100px', height: '64px', display: 'grid', placeItems: 'center', textAlign: 'center', color: tokens.colorNeutralForeground3, fontSize: tokens.fontSizeBase100 },
  name: { maxWidth: '104px', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', fontSize: tokens.fontSizeBase100, color: tokens.colorNeutralForeground3 },
});

export interface PictureStripProps {
  sessionId: string;
  /** What is in the message box now. */
  text: string;
  /** Told after a marked copy was saved (the box shows a note). */
  onSaved?(r: SavedPicture, from: string): void;
}

export default function PictureStrip({ sessionId, text, onSaved }: PictureStripProps) {
  const s = useStyles();
  const pictures = picturePaths(text);
  const [editing, setEditing] = useState<string | null>(null);
  const [broken, setBroken] = useState<Record<string, true>>({});
  const [done, setDone] = useState('');
  if (!pictures.length && !editing && !done) return null;
  return (
    <div className={s.strip} data-testid="composer-pictures" aria-label="Pictures in your message">
      {pictures.map((p) => {
        const name = p.split('/').pop() ?? p;
        const bad = broken[p];
        return (
          <div key={p} className={s.tile} data-testid="composer-picture" title={p}>
            {bad ? <div className={s.none}>No preview: the picture is gone, or the browser can't show it</div>
              : <img className={s.thumb} src={pictureUrl(sessionId, p)} alt={name} onClick={() => setEditing(p)} onError={() => setBroken((b) => ({ ...b, [p]: true }))} />}
            <Text className={s.name}>{name}</Text>
            {!bad && (
              <Tooltip content="Draw on it (pen, arrow, box, circle, text), crop it or blur part of it before it goes to Claude" relationship="description">
                <Button size="small" appearance="subtle" icon={<ImageEdit16Regular />} onClick={() => setEditing(p)} data-testid="composer-markup">Mark up</Button>
              </Tooltip>
            )}
          </div>
        );
      })}
      {editing && (
        <MarkupEditor sessionId={sessionId} file={editing} onClose={() => setEditing(null)}
          onSaved={(r, from) => {
            pictureSaved(sessionId, from, r);
            setDone(`The marked copy is in your message${r.removed.length ? `; the original was removed from the uploads folder${r.removed.length > 1 ? `, with ${r.removed.length - 1} other ${r.removed.length > 2 ? 'copies' : 'copy'} of it` : ''}` : ''}.`);
            setTimeout(() => setDone(''), 8000);
            onSaved?.(r, from);
          }} />
      )}
      {done && <Text size={200} style={{ color: tokens.colorPaletteGreenForeground1, alignSelf: 'center' }} data-testid="composer-markup-done">{done}</Text>}
    </div>
  );
}
