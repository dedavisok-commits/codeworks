import type { FeatureInfo, SlotName, WebFeature } from '../features/types';

/**
 * Help's automatic "What plugs in here" list. A shared topic names the slots it explains
 * (`slots:` in its front matter); this lists what the features of this build add to them, so the topic's text is never edited
 * when a feature plugs in. Pure: the Help page hands it the features, what the server says about them, and the topic's slots.
 */

export interface PlugIn {
  /** The slot the entry is in. */
  slot: string;
  /** The entry's own words (its `label`): the tab's name in a tab slot, else a few words on what it adds. */
  label: string;
  /** The feature that adds it: its id, and its title as the server says (the id until the server has said). */
  feature: string;
  title: string;
  /** Switched on now; null while the server hasn't said. A feature that is off is listed too, so the list doesn't change with a switch. */
  on: boolean | null;
}

/**
 * Every entry the features add to these slots, slots in the order the topic names them, then lower `order` first (default
 * 100), ties A to Z by feature id, a feature's own entries in the order it lists them. A slot name no feature adds to gives
 * nothing.
 */
export function plugsInFor(features: readonly WebFeature[], info: readonly FeatureInfo[] | null, slots: readonly string[]): PlugIn[] {
  const out: Array<PlugIn & { at: number; order: number; n: number }> = [];
  let n = 0;
  for (const f of features) {
    const state = info?.find((i) => i.id === f.id);
    for (const e of f.slots ?? []) {
      const at = slots.indexOf(e.slot as SlotName);
      if (at < 0) continue;
      out.push({ slot: e.slot, label: e.label, feature: f.id, title: state?.title ?? f.id, on: info ? !!state?.on : null, at, order: e.order ?? 100, n: n++ });
    }
  }
  return out
    .sort((a, b) => a.at - b.at || a.order - b.order || (a.feature < b.feature ? -1 : a.feature > b.feature ? 1 : 0) || a.n - b.n)
    .map(({ slot, label, feature, title, on }) => ({ slot, label, feature, title, on }));
}
