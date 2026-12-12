/**
 * The keys a touch screen needs to answer Claude in the Terminal window, without the on-screen keyboard: on a tablet that
 * keyboard covers what is being answered, and a tap on a picker's row does nothing. A press doesn't take the focus, so it
 * leaves the keyboard as it was. Keyboard opens and closes it.
 *
 * Page up, Page down and Bottom (2026-11-01) scroll (a tablet has no wheel and no Page Up key), so they take no size:
 * they move this window's own history (which works while it reconnects too), or send the scroll keys of a program that
 * scrolls itself (index.tsx pressView; those go nowhere while it reconnects, like any key).
 */
export type ViewKey = 'PageUp' | 'PageDown' | 'Bottom';
const VIEW: Array<{ key: ViewKey; label: string; name: string }> = [
  { key: 'PageUp', label: 'Page up', name: 'Page up: scroll the history back a screen' },
  { key: 'PageDown', label: 'Page down', name: 'Page down: scroll the history forward a screen' },
  { key: 'Bottom', label: 'Bottom', name: 'Jump to bottom: the newest lines' },
];

export type TouchKey = '1' | '2' | '3' | '4' | 'Up' | 'Down' | 'Tab' | 'Enter' | 'Esc';

const KEYS: Array<{ key: TouchKey; label: string; name: string }> = [
  { key: '1', label: '1', name: '1' }, { key: '2', label: '2', name: '2' }, { key: '3', label: '3', name: '3' }, { key: '4', label: '4', name: '4' },
  { key: 'Up', label: '↑', name: 'Up arrow' }, { key: 'Down', label: '↓', name: 'Down arrow' },
  { key: 'Tab', label: 'Tab', name: 'Tab' }, { key: 'Enter', label: 'Enter', name: 'Enter' }, { key: 'Esc', label: 'Esc', name: 'Esc' },
];

/** What the terminal is sent for a key. `appCursor`: the program asked for the other form of the arrow keys. */
export function keyBytes(k: TouchKey, appCursor: boolean): string {
  switch (k) {
    case 'Up': return appCursor ? '\x1bOA' : '\x1b[A';
    case 'Down': return appCursor ? '\x1bOB' : '\x1b[B';
    case 'Tab': return '\t';
    case 'Enter': return '\r';
    case 'Esc': return '\x1b';
    default: return k;
  }
}

export default function TouchKeys({ onKey, onView, scrolledBack = false, keyboard, onKeyboard, connected }: { onKey: (k: TouchKey) => void; onView: (k: ViewKey) => void; /** The view is scrolled up from the newest lines: Bottom lights up. */ scrolledBack?: boolean; keyboard: boolean; onKeyboard: () => void; /** Off while the terminal is reconnecting: a press would go nowhere. */ connected: boolean }) {
  return (
    <div className="term-keys" role="toolbar" aria-label="Terminal keys" data-testid="term-keys">
      {KEYS.map((k) => (
        <button key={k.key} type="button" className="btn sm" aria-label={k.name} data-testid={`term-key-${k.key}`} disabled={!connected} onPointerDown={(e) => e.preventDefault()} onClick={() => onKey(k.key)}>{k.label}</button>
      ))}
      <span className="term-view-keys" role="group" aria-label="Scroll" data-testid="term-view-keys">
        {VIEW.map((k) => (
          <button key={k.key} type="button" className={`btn sm term-view-key ${k.key === 'Bottom' && scrolledBack ? 'primary' : ''}`} aria-label={k.name} title={k.name} data-testid={`term-view-${k.key}`} onPointerDown={(e) => e.preventDefault()} onClick={() => onView(k.key)}>{k.label}</button>
        ))}
      </span>
      <span className="term-keys-gap" />
      <button type="button" className={`btn sm ${keyboard ? 'primary' : ''}`} aria-pressed={keyboard} data-testid="term-keyboard" onPointerDown={(e) => e.preventDefault()} onClick={onKeyboard}>Keyboard</button>
    </div>
  );
}
