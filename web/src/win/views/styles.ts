import { makeStyles, tokens } from '@fluentui/react-components';

/**
 * A message shown as the user's that the owner didn't send (a helper's, another session's, Claude Code's own note): green,
 * so only what he sent is blue. White on this green is 5.4:1 in both themes, and the avatar's pair 6.9:1. `button` keeps
 * the green behind a hovered button (Fluent's light grey would hide its white words).
 */
export const NOT_OWNER = {
  background: tokens.colorPaletteGreenBackground3,
  text: tokens.colorNeutralForegroundOnBrand,
  avatar: { background: tokens.colorPaletteGreenBackground2, color: tokens.colorPaletteGreenForeground2 },
  button: { color: tokens.colorNeutralForegroundOnBrand, background: 'transparent' },
} as const;

export const useStyles = makeStyles({
  fill: { height: '100%', minHeight: 0, display: 'flex', flexDirection: 'column' },
  pad: { padding: '12px 14px', overflowY: 'auto', height: '100%', boxSizing: 'border-box', display: 'grid', gap: '10px', alignContent: 'start' },
  meters: { display: 'grid', gridTemplateColumns: '1fr 1fr 1fr', gap: '10px', padding: '10px 14px', borderBottom: `1px solid ${tokens.colorNeutralStroke2}`, background: tokens.colorNeutralBackground2 },
  // Nothing in the list may shrink to fit: a Card (overflow hidden, so min-height 0) was squashed to its title bar,
  // hiding the question's buttons, once the conversation was taller than the window.
  // Relative: a card's offsetTop is measured in this list (landOnCard).
  chat: { '--cw-list-pad': '14px', flex: 1, position: 'relative', overflowY: 'auto', padding: 'var(--cw-list-pad) 16px', display: 'flex', flexDirection: 'column', gap: '12px', minHeight: 0, '& > *': { flexShrink: 0 } },
  row: { display: 'flex', gap: '10px', alignItems: 'flex-start' },
  rowUser: { flexDirection: 'row-reverse' },
  avatar: { width: '30px', height: '30px', borderRadius: '50%', display: 'grid', placeItems: 'center', flexShrink: 0, fontWeight: 700, fontSize: '13px' },
  user: { background: '#2563eb', color: '#fff', borderRadius: '14px 14px 4px 14px', padding: '9px 13px', maxWidth: '85%' },
  // A message the owner didn't send (NOT_OWNER above): the same bubble in green. Its buttons' icons stay readable on it too
  // (hovered, and Copy's tick, which are blue and green otherwise).
  notOwner: { background: NOT_OWNER.background, color: NOT_OWNER.text, '& button svg': { color: `${NOT_OWNER.text} !important` } },
  // A message sent but not yet read by Claude: the same bubble, faint, with a dashed edge.
  waiting: { background: '#dbeafe', color: '#1e3a8a', outline: '2px dashed #60a5fa', outlineOffset: '-2px' },
  waitingLine: { color: '#1d4ed8', fontStyle: 'italic' },
  bot: { background: tokens.colorNeutralBackground3, borderRadius: '14px 14px 14px 4px', padding: '10px 14px', minWidth: 0, maxWidth: '92%' },
  text: { whiteSpace: 'pre-wrap', wordBreak: 'break-word', lineHeight: 1.5 },
  code: { fontFamily: tokens.fontFamilyMonospace, fontSize: '0.9em', background: tokens.colorNeutralBackground1, border: `1px solid ${tokens.colorNeutralStroke2}`, borderRadius: '6px', padding: '8px 10px', overflowX: 'auto', whiteSpace: 'pre', margin: '6px 0' },
  composer: { borderTop: `1px solid ${tokens.colorNeutralStroke2}`, padding: '10px 12px', display: 'grid', gridTemplateColumns: '1fr auto', gap: '8px', alignItems: 'end' },
  kv: { display: 'grid', gridTemplateColumns: 'auto 1fr', gap: '5px 12px' },
  muted: { color: tokens.colorNeutralForeground3 },
  item: { display: 'flex', gap: '8px', alignItems: 'baseline' },
  // Under a message: its time (small and grey), then Read aloud and Copy.
  foot: { display: 'flex', alignItems: 'center', gap: '6px' },
  time: { color: tokens.colorNeutralForeground3, fontSize: tokens.fontSizeBase100, whiteSpace: 'nowrap', flexShrink: 0 },
  // A run of Claude's steps with no words, folded into one row (it opens on a click).
  fold: { display: 'flex', flexDirection: 'column', gap: '12px', minWidth: 0, '& > *': { flexShrink: 0 } },
  foldRow: {
    display: 'flex', alignItems: 'center', gap: '6px', marginLeft: '40px', width: 'calc(100% - 40px)', boxSizing: 'border-box', minWidth: 0, padding: '4px 10px', borderRadius: '8px', cursor: 'pointer',
    border: `1px solid ${tokens.colorNeutralStroke2}`, background: tokens.colorNeutralBackground2, color: tokens.colorNeutralForeground2,
    font: 'inherit', fontSize: '0.9em', textAlign: 'left', ':hover': { background: tokens.colorNeutralBackground2Hover },
  },
  foldIcon: { color: '#0369a1', flexShrink: 0 },
  foldLabel: { flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' },
  boxAside: { border: 'none', borderTop: `1px solid ${tokens.colorNeutralStroke2}`, background: tokens.colorNeutralBackground2, color: tokens.colorNeutralForeground2, font: 'inherit', fontSize: '0.9em', padding: '6px 12px', minHeight: '32px', textAlign: 'left', cursor: 'pointer' },
  // "3 new messages, jump to latest": stays at the bottom of the list while the owner reads further up.
  pill: {
    position: 'sticky', bottom: '6px', alignSelf: 'center', display: 'inline-flex', alignItems: 'center', gap: '6px', zIndex: 1,
    padding: '5px 14px', borderRadius: '999px', border: 'none', background: '#2563eb', color: '#fff', cursor: 'pointer',
    font: 'inherit', fontSize: '0.9em', boxShadow: tokens.shadow8, ':hover': { background: '#1d4ed8' },
  },
});
