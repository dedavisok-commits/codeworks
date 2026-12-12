import type { WebFeature } from '../../../../features/types';

// A test fixture (features/discover.test.ts): a web feature with a top-bar item and a window kind.
function Hello() { return <span>sample-web hello</span>; }
function SampleWindow({ session }: { session: { id: string } }) { return <div>sample window for {session.id}</div>; }

export const feature: WebFeature = {
  id: 'sample-web',
  slots: [{ slot: 'topbar.item', label: 'Sample hello', render: Hello }],
  views: { samplewin: SampleWindow },
};
