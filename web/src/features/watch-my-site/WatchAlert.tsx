import ServerAlert from '../../components/ServerAlert';

/** Top bar (slot topbar.item): a site that stopped answering or a job that did not check in. It only tells. */
export default function WatchAlert() {
  return <ServerAlert source="watch-my-site" listPath="/api/watch-my-site/alerts" dismissPath="/api/watch-my-site/dismiss" notifyTitle="CodeWorks: watch my site" />;
}
