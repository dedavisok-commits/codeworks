import { Text } from '@fluentui/react-components';

/** The tooltip of the "Coord" tag (also what the Help topic describes). */
export const COORD_TAG_TITLE = 'Coordinator session: an Opus coordinator you talk to, with an Opus main coder in the background';

/**
 * A small "Coord" label on the worksheet tab of a Coordinator session, nothing for any
 * other session, the way AccountTag shows nothing for Main. In the tab's own text colour (the owner's tab scheme,
 * win.css › .cw-tab): never a colour or fade of its own.
 */
export function CoordTag({ coordinator }: { coordinator?: boolean }) {
  if (coordinator !== true) return null;
  return <Text size={100} data-testid="coord-tag" title={COORD_TAG_TITLE} style={{ color: 'inherit', whiteSpace: 'nowrap' }}>· Coord</Text>;
}
