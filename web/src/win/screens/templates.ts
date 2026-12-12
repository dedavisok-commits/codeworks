import { api } from '../../lib/api';
import { cloneLayout, normalizeLayout, templateScreen, useWorkbook, withScreens, type Sheet, type Template, type TemplateScreens } from '../workbook';
import { post } from './bus';
import { participating, screenOpen, useScreens } from './registry';
import { ownerId } from './owner';
import { EXTRA, SCREEN } from './protocol';
import { featureOnNow } from '../../features/state';
import { startPresenting } from '../../features/projector/store';

/**
 * Layout templates with extra screens: a template holds main's layout plus what each extra
 * screen showed of the session. Both are main's (the Layout templates group is in main's ribbon; screens have none).
 */

/**
 * Main's "Save as template": main's layout of the session, plus the layout of each open screen showing that session
 * now. A closed screen isn't in it, nor one showing another session.
 */
export function templateFromScreens(sheet: Sheet): Template {
  const parts: TemplateScreens = {};
  if (participating()) {
    const { entries } = useScreens.getState();
    for (const n of EXTRA) {
      const e = entries[n];
      if (n !== SCREEN && e?.sessionId === sheet.sessionId && e.layout) parts[`${n}`] = e.layout;
    }
  }
  return withScreens(sheet.layout, parts);
}

/**
 * Main's "Apply template": main's part here, as before. Each screen's part goes to that screen when it is open (it
 * shows it, or puts it in its saved row when it doesn't show the session), else straight into its saved row for this
 * project; never for an interview, whose screens are never saved. A screen the template has no part for stays as it
 * is (the owner's answer Q2). Resolves once those rows are saved.
 */
export async function applyTemplateEverywhere(sheet: Sheet, t: unknown): Promise<void> {
  if (SCREEN !== 1) return;
  // The Projector layout presents the session instead; it is never made the project's saved layout.
  if ((t as { present?: unknown } | null)?.present === true) { if (featureOnNow('projector')) startPresenting(sheet.sessionId); return; }
  const main = normalizeLayout(t);
  if (!main) return;
  useWorkbook.getState().update(sheet.sessionId, () => cloneLayout(main));
  const interview = !!sheet.ownLayout;
  const saves: Array<Promise<unknown>> = [];
  for (const n of EXTRA) {
    const layout = templateScreen(t, n);
    if (!layout) continue;
    if (participating() && screenOpen(n)) post({ t: 'apply-layout', owner: ownerId(), screen: n, sessionId: sheet.sessionId, folder: sheet.cwd, interview, layout });
    else if (!interview) saves.push(api('/api/layouts', { method: 'PUT', body: { folder: sheet.cwd, screen: n, layout } }).catch(() => undefined));
  }
  await Promise.all(saves);
}
