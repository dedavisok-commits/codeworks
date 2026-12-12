import { Suspense, useState } from 'react';
import { Panel, PanelGroup, PanelResizeHandle } from 'react-resizable-panels';
import { Button, Spinner, Text, Tooltip, tokens } from '@fluentui/react-components';
import { TextFontSize16Regular } from '@fluentui/react-icons';
import { lazyPage } from '../../lib/lazyPage';
import { BOX } from '../../lib/box';

const Activity = lazyPage(() => import('../../panels/Activity'));
const System = lazyPage(() => import('../../panels/System'));

/** Activity tab: live activity of every session and this server health, side by side. */
function Pane({ title, color, storeKey, children }: { title: string; color: string; storeKey: string; children: React.ReactNode }) {
  const [scale, setScale] = useState<number>(() => { try { return Number(localStorage.getItem(storeKey)) || 1; } catch { return 1; } });
  const set = (v: number) => { const n = Math.round(Math.min(2.5, Math.max(0.6, v)) * 10) / 10; setScale(n); try { localStorage.setItem(storeKey, String(n)); } catch { /* blocked */ } };
  const btn = { color: '#fff', minWidth: 26, height: 24, padding: '0 4px' };
  return (
    <div style={{ display: 'grid', gridTemplateRows: 'auto 1fr', height: '100%', background: tokens.colorNeutralBackground1, borderRadius: 8, overflow: 'hidden', boxShadow: '0 1px 3px rgba(0,0,0,.12)' }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 6, padding: '3px 6px 3px 12px', background: color, color: '#fff', minHeight: 30 }}>
        <Text weight="semibold" style={{ color: '#fff', flex: 1 }}>{title}</Text>
        <Tooltip content="Smaller text" relationship="label"><Button appearance="transparent" style={btn} icon={<TextFontSize16Regular />} onClick={() => set(scale - 0.1)}>−</Button></Tooltip>
        <Text size={200} style={{ color: '#fff', minWidth: 34, textAlign: 'center' }}>{Math.round(scale * 100)}%</Text>
        <Tooltip content="Bigger text" relationship="label"><Button appearance="transparent" style={btn} icon={<TextFontSize16Regular />} onClick={() => set(scale + 0.1)}>+</Button></Tooltip>
      </div>
      <div style={{ minHeight: 0, overflow: 'hidden' }}>
        <div style={{ height: '100%', width: '100%', zoom: scale } as React.CSSProperties}>
          <Suspense fallback={<Spinner size="tiny" />}>{children}</Suspense>
        </div>
      </div>
    </div>
  );
}

export default function ActivityPage() {
  return (
    <div style={{ height: '100%', padding: 6, boxSizing: 'border-box', background: tokens.colorNeutralBackground3 }}>
      <PanelGroup direction="horizontal" autoSaveId="cw-activity-split">
        <Panel defaultSize={62} minSize={20}><Pane title="Activity · every session, live" color="#0d9488" storeKey="cw-scale-activity"><Activity /></Pane></Panel>
        <PanelResizeHandle style={{ width: 6 }} />
        <Panel defaultSize={38} minSize={20}><Pane title={`System · ${BOX} health`} color="#4f46e5" storeKey="cw-scale-system"><System /></Pane></Panel>
      </PanelGroup>
    </div>
  );
}
