import { useMemo } from 'react';
import { Text, makeStyles, tokens } from '@fluentui/react-components';
import { WEB_FEATURES } from '../features/all';
import { useFeatures } from '../features/state';
import type { WebFeature } from '../features/types';
import { helpHref, type HelpPlace } from './format';
import { plugsInFor } from './plugsIn';

/**
 * "What plugs in here", drawn under a shared topic that names slots (`slots:` in its front matter). It reads the features of
 * this build, so a feature that plugs in never edits the topic. A feature that is off is listed too, marked, so the list
 * says what the screen can show, not only what it shows now. Draws nothing when nothing plugs into the slots.
 */

const useStyles = makeStyles({
  head: { fontSize: '22px', fontWeight: 700, margin: '18px 0 6px', paddingBottom: '4px', borderBottom: `1px solid ${tokens.colorNeutralStroke2}` },
  list: { margin: '6px 0 0', paddingLeft: '22px', display: 'grid', gap: '4px' },
  off: { color: tokens.colorNeutralForeground3 },
  link: { color: tokens.colorBrandForegroundLink, textDecoration: 'underline', cursor: 'pointer' },
});

export interface PlugsInProps {
  /** The topic's `slots:`. */
  slots: readonly string[];
  /** feature id → the id of the Help topic that is that feature's own (`feature:` in its front matter), when there is one. */
  topicOf: ReadonlyMap<string, string>;
  onGo(place: HelpPlace): void;
  /** The features to list: this build's, unless a test hands its own. */
  features?: readonly WebFeature[];
}

export default function PlugsIn({ slots, topicOf, onGo, features = WEB_FEATURES }: PlugsInProps) {
  const s = useStyles();
  const info = useFeatures();
  const items = useMemo(() => plugsInFor(features, info, slots), [features, info, slots]);
  if (!items.length) return null;
  return (
    <section data-testid="help-plugs-in" aria-label="What plugs in here">
      <h2 className={s.head}>What plugs in here</h2>
      <Text block>Features add these to this screen. One that is switched off shows nothing until you turn it on in Settings › Features.</Text>
      <ul className={s.list}>
        {items.map((p, i) => {
          const topic = topicOf.get(p.feature);
          const place: HelpPlace | null = topic ? { topic } : null;
          return (
            <li key={`${p.feature}:${p.slot}:${i}`} data-testid="help-plug" data-feature={p.feature} className={p.on === false ? s.off : undefined}>
              <b>{p.label}</b>, from {place
                ? <a className={s.link} href={helpHref(place)} onClick={(ev) => { ev.preventDefault(); onGo(place); }}>{p.title}</a>
                : p.title}
              {p.on === false ? ' (off)' : ''}
            </li>
          );
        })}
      </ul>
    </section>
  );
}
