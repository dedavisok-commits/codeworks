import { useEffect, useRef } from 'react';
import AlertButton from './AlertButton';
import { clearAlert, raiseAlert, useAlertStore } from '../lib/alerts';
import { api } from '../lib/api';
import { useApp } from '../store/app';

export interface AlertRow { key: string; kind?: string; level: 'error' | 'warn'; text: string; detail: string; since?: number }
export function isAlerts(v: unknown): v is { alerts: AlertRow[] } {
  const a = (v as { alerts?: unknown } | null)?.alerts;
  return Array.isArray(a) && a.every((r) => !!r && typeof r === 'object' && typeof (r as AlertRow).key === 'string' && typeof (r as AlertRow).text === 'string');
}

const POLL_MS = 60_000;

/**
 * A top-bar alert button fed by a feature's own server routes (Server health, Watch my site): the alerts the server holds, asked
 * for every minute while the page is showing. The button's Dismiss is "Not now": it is sent to
 * the server, which keeps it hidden until that trouble clears (a new kill is new). With notifications on in Settings and allowed
 * by the browser, each new alert is also a desktop notification (not on the first load; a warning that becomes a red alert is a new alert). It only tells.
 */
export default function ServerAlert({ source, listPath, dismissPath, notifyTitle }: { source: string; listPath: string; dismissPath: string; notifyTitle: string }) {
  const notify = useApp((a) => a.settings?.notifications);
  const raised = useRef(new Set<string>());
  const mine = useRef(new Set<string>()); // keys this component is clearing itself, so they aren't taken for "Not now"
  // Keys dismissed here, kept until the server stops listing them, so a poll that lands before the server has saved the
  // dismissal (or a failed save) can't bring the alert back.
  const dismissed = useRef(new Set<string>());
  const first = useRef(true);
  const notifyRef = useRef(notify);
  notifyRef.current = notify;

  useEffect(() => {
    let gone = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const apply = (rows: AlertRow[]) => {
      const now = new Set(rows.map((r) => r.key));
      for (const k of [...raised.current]) if (!now.has(k)) { mine.current.add(k); raised.current.delete(k); clearAlert(k); mine.current.delete(k); }
      for (const k of [...dismissed.current]) if (!now.has(k)) dismissed.current.delete(k);
      for (const r of rows) {
        if (dismissed.current.has(r.key)) continue;
        const isNew = !raised.current.has(r.key);
        if (isNew && !first.current && notifyRef.current && typeof Notification !== 'undefined' && Notification.permission === 'granted') {
          try { new Notification(notifyTitle, { body: r.text.slice(0, 200), tag: `cw-${r.key}` }); } catch { /* not allowed */ }
        }
        raised.current.add(r.key);
        raiseAlert({ key: r.key, source, level: r.level, text: r.text, detail: r.detail, dismissible: true });
      }
      first.current = false;
    };
    const look = async () => {
      if (!document.hidden) {
        try { const v = await api<unknown>(listPath); if (!gone && isAlerts(v)) apply(v.alerts); } catch { /* keep what shows */ }
      }
      if (!gone) timer = setTimeout(() => void look(), POLL_MS);
    };
    void look();
    // A key that leaves the list without this component clearing it was dismissed on the button: tell the server.
    const unsub = useAlertStore.subscribe((s) => {
      for (const k of [...raised.current]) {
        if (mine.current.has(k) || s.alerts.some((a) => a.key === k)) continue;
        raised.current.delete(k);
        dismissed.current.add(k);
        void api(dismissPath, { method: 'POST', body: { key: k } }).catch(() => undefined);
      }
    });
    return () => { gone = true; clearTimeout(timer); unsub(); for (const k of raised.current) clearAlert(k); raised.current.clear(); dismissed.current.clear(); first.current = true; };
  }, [source, listPath, dismissPath, notifyTitle]);
  return <AlertButton source={source} />;
}
