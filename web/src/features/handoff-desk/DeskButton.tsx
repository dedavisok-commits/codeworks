import { useWorkbook } from '../../win/workbook';
import { useDeskCount } from './desk';

/** Open the Handoff Desk in the worksheet in front (the Workbook page's ensureWindow), as Needs you opens a window. */
export async function openDesk(): Promise<void> {
  const { go } = await import('../../win/nav');
  go({ page: 'sessions' });
  const m = await import('../../win/pages/Workbook');
  m.ensureWindow('handoffdesk');
}

/**
 * The top bar's Handoff Desk button (slot topbar.item): drawn only while requests wait, with how many; a click opens the
 * Handoff Desk window in the worksheet in front. It never sends or dismisses anything.
 */
export default function DeskButton() {
  const n = useDeskCount();
  const sheets = useWorkbook((w) => w.sheets.length > 0);
  if (!n) return null;
  const words = `Handoff Desk: ${n} request${n === 1 ? '' : 's'} waiting for you`;
  return (
    <button type="button" className="btn sm" data-testid="desk-topbar" disabled={!sheets}
      title={sheets ? words : `${words}. Open a session first: the Handoff Desk opens in its worksheet.`} aria-label={words}
      onClick={() => void openDesk()}>
      Desk {n}
    </button>
  );
}
