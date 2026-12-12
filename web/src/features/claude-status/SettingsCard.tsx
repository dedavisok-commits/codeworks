import { Text } from '@fluentui/react-components';

/**
 * Is it me or the service?'s card in Settings › Features (slot settings.card): what the switch sends, in plain words. There is
 * nothing to set besides the switch itself.
 */
export default function SettingsCard() {
  return (
    <Text size={200} data-testid="claude-status-settings">
      Only after a turn fails with an API error, or a session sits on an &quot;API error, retrying&quot; line, this server reads
      https://status.claude.com/api/v2/summary.json (at most once a minute). It is a plain request with no project data, no session
      id and no key; the site can see this server&apos;s address. A quiet day sends nothing. Turn it off to never send it.
    </Text>
  );
}
