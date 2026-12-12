import { Suspense } from 'react';
import { Text } from '@fluentui/react-components';
import type { WindowProps } from '../../features/types';
import { lazyPage } from '../../lib/lazyPage';
import { Fallback } from './shared';

const TerminalPanel = lazyPage(() => import('../../panels/Terminal'));

/** The terminal lives under the page zoom like every other window; its window text size scales the font directly. */
export default function TerminalWindow({ session, scale }: WindowProps) {
  return session.tmux
    ? <div style={{ height: '100%' }}><Suspense fallback={<Fallback />}><TerminalPanel params={{ tmux: session.tmux, fontScale: scale, embedded: true }} /></Suspense></div>
    : <Text style={{ padding: 16, display: 'block' }}>No terminal: this session isn't running in CodeWorks.</Text>;
}
