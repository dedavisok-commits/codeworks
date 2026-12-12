import ServerAlert from '../../components/ServerAlert';

/**
 * Top bar (slot topbar.item): the health alerts the server holds (a filling disk, a service that stopped, a program the kernel
 * stopped for lack of memory). The button, its minute-by-minute asking, Not now and the desktop notification are
 * components/ServerAlert.tsx. It only tells.
 */
export default function HealthAlert() {
  return <ServerAlert source="server-health" listPath="/api/server-health/alerts" dismissPath="/api/server-health/dismiss" notifyTitle="CodeWorks: server health" />;
}
