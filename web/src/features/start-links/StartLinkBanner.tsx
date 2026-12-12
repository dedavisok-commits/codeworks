import { useEffect, useRef, useState } from 'react';
import { Button, MessageBar, MessageBarBody, Text, tokens } from '@fluentui/react-components';

/** What a start link opened New session with (features/start-links/OpenLink.tsx): already checked, nothing started. */
export interface StartLinkOpen { folder?: string; prompt: string; mode: string; notes: string[]; long: boolean }

/**
 * The banner at the top of New session when it was opened from a start link: says the values came from a link and nothing has
 * started, shows the whole message (a long one with its count and a line asking to read it all), and offers Clear it.
 * The text is data from outside: shown as plain text, never as markup.
 */
export function StartLinkBanner({ link, onClear }: { link: StartLinkOpen; onClear(): void }) {
  const count = link.prompt.length;
  // Long by characters, by lines, or by what does not fit the box (blank space can push the end out of sight): then the warning shows.
  const box = useRef<HTMLPreElement>(null);
  const [overflows, setOverflows] = useState(false);
  useEffect(() => {
    const el = box.current;
    if (!el) return;
    const look = () => setOverflows(el.scrollHeight > el.clientHeight + 1);
    look();
    if (typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(look); ro.observe(el);
    return () => ro.disconnect();
  }, [link.prompt]);
  const lines = link.prompt.split('\n').length;
  const long = link.long || lines > 8 || overflows;
  return (
    <MessageBar intent="warning" layout="multiline" data-testid="start-link-banner">
      <MessageBarBody>
        <div style={{ display: 'grid', gap: 6 }}>
          <Text weight="semibold">This dialog was filled in by a link</Text>
          <Text size={200}>Nothing has started. The folder, the mode and the first message below came from the link, so read them before you press Start session, or clear them.</Text>
          {link.prompt && (
            <>
              <Text size={200} data-testid="start-link-count">The link's message is {count.toLocaleString('en-US')} characters long.{long ? ' It is long: scroll and read all of it before you press Start.' : ''}</Text>
              <pre ref={box} data-testid="start-link-message" tabIndex={0} aria-label="The link's whole message"
                style={{ margin: 0, padding: 8, maxHeight: 200, overflow: 'auto', whiteSpace: 'pre-wrap', overflowWrap: 'anywhere', border: `1px solid ${tokens.colorNeutralStroke2}`, borderRadius: 6, background: tokens.colorNeutralBackground1, font: 'inherit' }}>{link.prompt}</pre>
            </>
          )}
          {link.notes.map((n) => <Text key={n} size={200} data-testid="start-link-note">{n}</Text>)}
          <div><Button size="small" data-testid="start-link-clear" onClick={onClear}>Clear it</Button></div>
        </div>
      </MessageBarBody>
    </MessageBar>
  );
}
