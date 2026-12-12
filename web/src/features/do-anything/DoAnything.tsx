import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Button, Tooltip } from '@fluentui/react-components';
import { Search20Regular } from '@fluentui/react-icons';
import Palette from './Palette';
import { isPaletteKey, opensPalette } from './keys';

/**
 * The Do Anything box's part of the top bar (slot topbar.item): a search button, so a tablet with no keyboard
 * reaches it, and the Ctrl+K key, which toggles the box. Both exist only while the feature is on (a slot draws only the
 * entries of features that are on), so turning it off takes the key away at once. Shortcuts.tsx is not involved: its handler
 * ignores any key with Ctrl down, and this listener asks the narrower question the box needs (keys.ts).
 */
export default function DoAnything() {
  const [open, setOpen] = useState(false);
  const was = useRef<HTMLElement | null>(null);

  const show = () => { was.current = document.activeElement as HTMLElement | null; setOpen(true); };
  // `restore`: Esc, Ctrl+K or a click outside put the focus back where it was; picking a row does not (it took the person elsewhere).
  const hide = (restore = true) => { setOpen(false); const el = was.current; was.current = null; if (restore) setTimeout(() => el?.isConnected && el.focus?.(), 0); };

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      // A held-down Ctrl+K repeats: only a fresh press closes the box (a repeat would close what the first press just opened).
      if (open) { if (isPaletteKey(e)) { e.preventDefault(); if (!e.repeat) hide(); } return; }
      if (!opensPalette(e)) return;
      e.preventDefault(); // some browsers use Ctrl+K for their own search bar
      show();
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [open]);

  return (
    <>
      <Tooltip content="Search and do anything (Ctrl+K)" relationship="label">
        <Button size="small" appearance="subtle" icon={<Search20Regular />} aria-keyshortcuts="Control+K" data-testid="do-anything-button" onClick={() => (open ? hide() : show())} />
      </Tooltip>
      {open && createPortal(<Palette onClose={hide} />, document.body)}
    </>
  );
}
