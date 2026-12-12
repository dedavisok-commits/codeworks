import { Suspense } from 'react';
import type { WindowProps } from '../../features/types';
import { lazyPage } from '../../lib/lazyPage';
import { Fallback } from './shared';

const BrowserView = lazyPage(() => import('../parts/BrowserView'));

/** The browser draws real pixels: no CSS zoom (views.tsx leaves it out); its text size is applied inside the remote page instead. */
export default function BrowserWindow({ session, winId, scale }: WindowProps) {
  return <Suspense fallback={<Fallback />}><BrowserView session={session} winId={winId} scale={scale} /></Suspense>;
}
