import { useWorkbook } from '../../win/workbook';
import { ago, debtWords } from './text';
import { openFinished, useFinishedCount } from './useFinished';

/**
 * The ribbon's review-debt count (slot topbar.item): drawn only while finished work waits. A click opens the Finished work
 * window in the worksheet in front. It is a count only: no sound, no pop-up, and it never stops new work.
 */
export default function FinishedAlerts() {
  const { count, oldest } = useFinishedCount();
  const sheets = useWorkbook((w) => w.sheets.length > 0);
  if (!count) return null;
  const words = `${debtWords(count)}${oldest ? `; the oldest finished ${ago(oldest, Date.now())}` : ''}`;
  return (
    <button type="button" className="btn sm" data-testid="finished-topbar" disabled={!sheets}
      title={sheets ? words : `${words}. Open a session first: the Finished work window opens in its worksheet.`} aria-label={words}
      onClick={() => void openFinished()}>
      Finished {count}
    </button>
  );
}
