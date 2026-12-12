import { useEffect } from 'react';
import { api } from '../../lib/api';
import { ALL_VIEWS } from '../../win/viewKinds';
import { watchWindowUse } from '../../win/workbook';
import { makeRecorder } from './use';

/**
 * Window use's part of the top bar (slot topbar.item): it draws nothing visible; while the feature is on it listens for
 * windows being added or brought to the front (win/workbook.ts watchWindowUse) and posts the kind and how to this server. It
 * exists only while the feature is on (a slot draws only the entries of features that are on), so switching it off stops the
 * counting at once. A failed post is dropped: counting never delays or blocks opening a window. Nothing leaves this server.
 * (The main window only: the extra screens have no top bar, so what is done there is not counted.)
 */
export default function UseWatcher() {
  useEffect(() => {
    const rec = makeRecorder(
      (kind, how) => { void api('/api/window-use', { method: 'POST', body: { kind, how } }).catch(() => undefined); },
      (kind) => Object.hasOwn(ALL_VIEWS, kind),
    );
    return watchWindowUse(rec);
  }, []);
  // Nothing to see: a hidden marker (the accessibility check wants every part of a slot to draw something).
  return <span role="none" hidden data-testid="window-use-watcher" />;
}
