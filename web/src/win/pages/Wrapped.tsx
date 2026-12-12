import { Suspense } from 'react';
import { Spinner, Title1, Text, makeStyles, tokens } from '@fluentui/react-components';
import type { Page } from '../nav';
import SessionList from '../parts/SessionList';
import { lazyPage } from '../../lib/lazyPage';
import { BOX_CAP } from '../../lib/box';

const Activity = lazyPage(() => import('../../panels/Activity'));
const Board = lazyPage(() => import('../../panels/Board'));
const Files = lazyPage(() => import('../../panels/Files'));
const Preview = lazyPage(() => import('../../panels/Preview'));
const System = lazyPage(() => import('../../panels/System'));
const Settings = lazyPage(() => import('../../panels/Settings'));

const INFO: Partial<Record<Page, { title: string; sub: string }>> = {
  activity: { title: 'Activity', sub: 'Everything every session is doing, live. Click a row for details.' },
  design: { title: 'Design boards', sub: 'Sketch screens and diagrams. Claude can read and edit the same boards.' },
  files: { title: 'Files & changes', sub: 'Browse project files and see what changed.' },
  preview: { title: 'Preview', sub: 'See the app Claude is building.' },
  history: { title: 'Past conversations', sub: 'Every conversation, newest first. Resume any of them.' },
  system: { title: 'System', sub: `${BOX_CAP} health.` },
  settings: { title: 'Settings', sub: 'Theme, text size, notifications, hooks and password.' },
};

const useStyles = makeStyles({
  wrap: { display: 'grid', gridTemplateRows: 'auto 1fr', height: '100%', minHeight: 0 },
  head: { padding: '24px 40px 12px' },
  body: { minHeight: 0, margin: '0 24px 24px', borderRadius: tokens.borderRadiusXLarge, overflow: 'hidden', border: `1px solid ${tokens.colorNeutralStroke2}` },
});

/** Existing feature panels shown as full pages inside the Windows 11 frame. */
export default function Wrapped({ page, params }: { page: Page; params?: Record<string, unknown> }) {
  const s = useStyles();
  const info = INFO[page];
  return (
    <div className={s.wrap}>
      <div className={s.head}>
        <Title1>{info?.title}</Title1>
        <Text block style={{ color: tokens.colorNeutralForeground3 }} size={400}>{info?.sub}</Text>
      </div>
      {page === 'history' ? <div style={{ padding: '0 40px 40px' }}><SessionList /></div> : (
        <div className={`${s.body} win-panel`}>
          <Suspense fallback={<Spinner />}>
            {page === 'activity' && <Activity />}
            {page === 'design' && <Board params={params} />}
            {page === 'files' && <Files params={params} />}
            {page === 'preview' && <Preview params={params} />}
            {page === 'system' && <System />}
            {page === 'settings' && <Settings />}
          </Suspense>
        </div>
      )}
    </div>
  );
}
