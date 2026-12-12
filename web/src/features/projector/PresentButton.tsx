import { useState } from 'react';
import { Button, Menu, MenuItem, MenuList, MenuPopover, MenuTrigger } from '@fluentui/react-components';
import { SlideText20Regular } from '@fluentui/react-icons';
import { api } from '../../lib/api';
import { useFeatureOn } from '../state';
import { go } from '../../win/nav';
import { useWorkbook } from '../../win/workbook';
import { projectorLayout } from './layout';
import { startPresenting } from './store';

/**
 * The Present button in the top bar (slot topbar.item), main window only. It starts presenting the session whose
 * worksheet is in front, and can save the Projector layout as a layout template (it applies as Present, never as the
 * project's layout).
 */
export default function PresentButton() {
  const active = useWorkbook((w) => w.active);
  const has = useWorkbook((w) => w.sheets.some((x) => x.sessionId === w.active && !x.fallback));
  const on = useFeatureOn('projector');
  const [note, setNote] = useState('');
  const present = () => { if (active && startPresenting(active)) go({ page: 'sessions' }); };
  const saveTemplate = async () => {
    setNote('');
    if (!on) { setNote('Projector layout is switched off (Settings › Features, Education).'); return; }
    // An existing template of that name is asked about first, never overwritten silently.
    if ('Projector' in useWorkbook.getState().templates && !window.confirm('A layout template named Projector already exists. Replace it?')) return;
    try {
      await api('/api/layout-templates', { method: 'PUT', body: { name: 'Projector', layout: { ...projectorLayout(), present: true } } });
      await useWorkbook.getState().loadTemplates();
      setNote('Saved as the template Projector.');
    } catch (e) { setNote(`Could not save it: ${(e as Error).message}`); }
  };
  return (
    <>
    <Menu>
      <MenuTrigger disableButtonEnhancement>
        <Button size="small" appearance="subtle" icon={<SlideText20Regular />} data-testid="present-button" title="Show one session on a projector, without usage numbers, account names or other sessions">Present</Button>
      </MenuTrigger>
      <MenuPopover><MenuList>
        <MenuItem disabled={!has} onClick={present} data-testid="present-start">Present this session</MenuItem>
        <MenuItem onClick={() => void saveTemplate()} data-testid="present-save">Save the Projector layout as a template</MenuItem>
      </MenuList></MenuPopover>
    </Menu>
    {note && <span role="status" data-testid="present-note" style={{ fontSize: 12, maxWidth: 260 }}>{note}</span>}
    </>
  );
}
