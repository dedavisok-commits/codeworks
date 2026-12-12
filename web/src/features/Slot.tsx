import { Component, createElement, useMemo, type ComponentType, type ErrorInfo, type ReactNode } from 'react';
import { WEB_FEATURES } from './all';
import { useFeatures } from './state';
import { usePresenting } from './projector/store';
import { ALL_VIEWS, type ViewKind } from '../win/viewKinds';
import type { FeatureInfo, SlotEntry, SlotName, SlotProps, WebFeature, WindowProps } from './types';

/**
 * The slots: named spots on a screen where features add themselves. A screen puts
 * `<Slot name="home.card" props={...} />` where an entry should show; a feature adds its entry to its own `slots` list
 * (features/types.ts), so no screen lists the features. A slot draws only the entries of features that are on, in order, each
 * in a boundary of its own: an entry that throws shows one line and nothing else breaks.
 */

/** One entry of a slot with the feature that added it. `title` is the feature's name, for the line a failed entry shows. */
export type SlotItem<K extends SlotName> = SlotEntry<K> & { feature: string; title: string; /** Stable across renders and other features' changes: `<feature id>:<its n-th entry of this slot>`. */ key: string };

/**
 * The entries for `name`, from these features and this switch state: only features that are on (`info` null, until the server
 * has said, and a feature the server doesn't know are off), lower `order` first (default 100), ties A to Z by feature id, a
 * feature's own entries in the order it lists them. Pure, so a test can try it with features of its own.
 */
export function pickEntries<K extends SlotName>(features: readonly WebFeature[], info: readonly FeatureInfo[] | null, name: K): Array<SlotItem<K>> {
  if (!info) return [];
  const out: Array<SlotItem<K>> = [];
  for (const f of features) {
    const state = info.find((i) => i.id === f.id);
    if (!state?.on) continue;
    let n = 0;
    for (const e of f.slots ?? []) if (e.slot === name) out.push({ ...(e as unknown as SlotEntry<K>), feature: f.id, title: state.title, key: `${f.id}:${n++}` });
  }
  return out
    .map((e, i) => ({ e, i }))
    .sort((a, b) => (a.e.order ?? 100) - (b.e.order ?? 100) || (a.e.feature < b.e.feature ? -1 : a.e.feature > b.e.feature ? 1 : 0) || a.i - b.i)
    .map((x) => x.e);
}

/** Does any feature of this build add to this slot (on or not)? A constant per slot: a slot nothing plugs into costs nothing. */
const pluggedInto = (name: SlotName) => WEB_FEATURES.some((f) => f.slots?.some((e) => e.slot === name));

/** The entries of a slot that are on now, sorted. For tab hosts, which draw the tabs themselves (wrap each body in SlotBoundary). */
export function useSlotEntries<K extends SlotName>(name: K): Array<SlotItem<K>> {
  const info = useFeatures();
  const presenting = usePresenting();
  // Projector layout: while presenting, only the entries that opted in with `presentSafe` are drawn.
  return useMemo(() => pickEntries(WEB_FEATURES, info, name).filter((e) => !presenting || e.presentSafe === true), [info, name, presenting]);
}

/** What a feature's entry shows when it throws. */
function FailedEntry({ title }: { title: string }) {
  return <span role="status" data-testid="slot-failed" style={{ fontSize: '0.85em', opacity: 0.8 }}>{title} couldn't draw this</span>;
}

/**
 * The boundary around one feature's entry: if it throws, one line says "<feature title> couldn't draw this" and the screen
 * around it carries on. `resetKey`: change it to try the entry again (a tab host passes the selected tab).
 */
export class SlotBoundary extends Component<{ title: string; resetKey?: unknown; children?: ReactNode }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() { return { failed: true }; }
  componentDidCatch(err: unknown, info: ErrorInfo) { console.error(`CodeWorks feature "${this.props.title}" couldn't draw its part:`, err, info.componentStack); }
  componentDidUpdate(prev: { resetKey?: unknown }) { if (this.state.failed && prev.resetKey !== this.props.resetKey) this.setState({ failed: false }); }
  render() { return this.state.failed ? <FailedEntry title={this.props.title} /> : this.props.children; }
}

/** Draws the entries of the slot that are on, each in its own boundary, in a group named for the entry (no box of its own). */
function SlotEntries<K extends SlotName>({ name, props }: { name: K; props: SlotProps[K] }) {
  const entries = useSlotEntries(name);
  if (!entries.length) return null;
  return <>{entries.map((e) => (
    <div key={e.key} role="group" aria-label={`${e.label}, from ${e.title}`} data-slot={name} data-feature={e.feature} style={{ display: 'contents' }}>
      <SlotBoundary title={e.title}>{createElement(e.render as ComponentType<SlotProps[K]>, props)}</SlotBoundary>
    </div>
  ))}</>;
}

/** Where a screen lets features add themselves. Draws nothing, and reads nothing, while no feature adds to this slot. */
export function Slot<K extends SlotName>({ name, props }: { name: K; props: SlotProps[K] }) {
  return pluggedInto(name) ? <SlotEntries name={name} props={props} /> : null;
}

/**
 * The window a feature adds for this kind (its `views[kind]`), or null. Only the feature the window list (viewKinds.ts) names
 * for the kind can supply it, so no other feature can take over a kind's window. On or off is not asked here.
 */
export function featureViewFor(kind: string): ComponentType<WindowProps> | null {
  const owner = Object.hasOwn(ALL_VIEWS, kind) ? ALL_VIEWS[kind as ViewKind].feature : undefined;
  if (!owner) return null;
  const f = WEB_FEATURES.find((x) => x.id === owner);
  return f?.views && Object.hasOwn(f.views, kind) ? f.views[kind] : null;
}
