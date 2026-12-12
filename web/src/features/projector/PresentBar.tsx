import { Button, Text } from '@fluentui/react-components';
import { Dismiss20Regular } from '@fluentui/react-icons';
import Logo from '../../win/parts/Logo';
import { useApp } from '../../store/app';
import { bareLabel } from '../../lib/sessionLabel';
import PauseMark from './PauseMark';
import { stopPresenting, usePresentingSession } from './store';

/**
 * What the top bar becomes while presenting: the logo, the presented session's own name, the pause mark and Exit,
 * and nothing else. Nothing else of the top bar is drawn at all (no usage meters, account tag, alert buttons or other
 * sessions' names), which is safer than hiding them with styles.
 */
export default function PresentBar() {
  const id = usePresentingSession();
  const session = useApp((a) => a.sessions.find((x) => x.id === id));
  return (
    <>
      <Logo size={22} />
      <Text weight="semibold" size={300} data-testid="present-name" style={{ whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis', minWidth: 0 }}>{session ? bareLabel(session) : 'Presenting'}</Text>
      <span style={{ flex: 1, minWidth: 12 }} />
      <PauseMark session={session} />
      <Button size="small" appearance="primary" icon={<Dismiss20Regular />} data-testid="present-exit" onClick={() => stopPresenting()}>Exit presenting</Button>
    </>
  );
}
