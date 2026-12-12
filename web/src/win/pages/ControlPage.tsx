import { useEffect, useState } from 'react';
import { makeStyles, tokens } from '@fluentui/react-components';
import ClaudeColumn from '../control/ClaudeColumn';
import OpenClawColumn from '../control/OpenClawColumn';
import BoxColumn from '../control/BoxColumn';
import { IS_CLEAN } from '../../profile';
import { TickCtx } from '../control/ui';
import { useFeatureOn } from '../../features/state';

const useStyles = makeStyles({
  page: {
    display: 'grid', gap: '10px', padding: '10px', height: '100%', boxSizing: 'border-box', minHeight: 0,
    background: tokens.colorNeutralBackground3, color: tokens.colorNeutralForeground1,
  },
});

/**
 * Control tab: Claude Code · OpenClaw · this server side by side. Everything is read live from this server; every change
 * is previewed (exact command or diff, in plain words) and only applied when the owner presses Apply. Status cards refresh
 * every 30 s, the rest on demand (each card's and each column's refresh button, or the app's Refresh: 'cw-refresh').
 * The OpenClaw column shows while its switch is on (Settings › Features › OpenClaw); the box column is the home edition's.
 */
export default function ControlPage() {
  const s = useStyles();
  const [tick, setTick] = useState(0);
  const openclaw = useFeatureOn('openclaw');
  useEffect(() => {
    const h = () => setTick((t) => t + 1);
    window.addEventListener('cw-refresh', h);
    return () => window.removeEventListener('cw-refresh', h);
  }, []);
  const columns = 1 + (openclaw ? 1 : 0) + (IS_CLEAN ? 0 : 1);
  return (
    <TickCtx.Provider value={tick}>
      <div className={s.page} style={{ gridTemplateColumns: `repeat(${columns}, minmax(0, 1fr))` }} data-testid="control-page">
        <ClaudeColumn />
        {openclaw && <OpenClawColumn />}
        {/* The box column is about the home box: home only. */}
        {!IS_CLEAN && <BoxColumn />}
      </div>
    </TickCtx.Provider>
  );
}
