import { useEffect, useState } from 'react';
import { Button, Card, MessageBar, MessageBarBody, Text, tokens } from '@fluentui/react-components';
import { api } from '../../lib/api';
import { useApp } from '../../store/app';
import { openSheet } from '../../win/parts/actions';
import { FIRST_PROJECT_TEXT, FIRST_PROJECT_TITLE, NOT_SIGNED_IN, ROLE_NOTE, ROLE_QUESTION, firstProjectName } from './text';
import { chooseRole, loadRole, useRoleState } from './useRole';

const HIDDEN = 'cw-first-project-hidden';

/** Is Claude signed in? Only a new server can say (/api/claude-login/status is not there at home): not there counts as yes. */
async function signedIn(): Promise<boolean> {
  try { return (await api<{ signedIn: boolean }>('/api/claude-login/status')).signedIn !== false; } catch { return true; }
}

/**
 * Home's role card (slot home.card): on first arrival "Guide me" or "Show me everything"; after "Guide me", an offer of the
 * guided first project until one is made or the card is hidden. Draws nothing otherwise.
 */
export function RoleCard() {
  const { state } = useRoleState();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [signed, setSigned] = useState(true);
  const [hidden, setHidden] = useState(() => { try { return localStorage.getItem(HIDDEN) === '1'; } catch { return false; } });
  const settings = useApp((s) => s.settings);
  const loadProjects = useApp((s) => s.loadProjects);
  useEffect(() => { void signedIn().then(setSigned); }, [state?.role]);
  if (!state) return null;

  const choose = async (role: string) => {
    setBusy(true); setError('');
    const e = await chooseRole(role);
    if (e) setError(e);
    setBusy(false);
  };

  const startFirst = async () => {
    setBusy(true); setError('');
    try {
      const tpl = await api<{ roots: string[] }>('/api/projects/template');
      const root = tpl.roots[0];
      if (!root) throw new Error('There is no project folder yet: add one in Settings › Project roots.');
      for (let n = 1; n <= 9; n++) {
        try {
          const made = await api<{ dir: string; sessionId?: string; tmux?: string; sessionError?: string }>('/api/projects/new', {
            body: {
              root, name: firstProjectName(n), optional: [], notes: '', memories: [], parts: { 'role-presets': { first: true } },
              session: { model: settings?.defaultModel ?? 'sonnet', permissionMode: settings?.defaultMode ?? 'acceptEdits', allowBypass: false, snapshot: false, remoteControl: false },
            },
          });
          await loadProjects();
          await loadRole();
          if (!made.sessionId) throw new Error(made.sessionError ?? 'The project was made, but no session started. Open it from the project list.');
          await openSheet({ sessionId: made.sessionId, tmux: made.tmux, cwd: made.dir });
          return;
        } catch (e) { if (!/already (exists|a project)|There is already/i.test((e as Error).message) || n === 9) throw e; }
      }
    } catch (e) { setError((e as Error).message); } finally { setBusy(false); }
  };

  if (state.role === null) {
    return (
      <Card data-testid="role-card" role="group" aria-label={ROLE_QUESTION} style={{ display: 'grid', gap: 10, padding: 14 }}>
        <Text weight="semibold" size={400}>{ROLE_QUESTION}</Text>
        <div style={{ display: 'grid', gap: 8, gridTemplateColumns: 'repeat(auto-fit, minmax(240px, 1fr))' }}>
          {state.roles.map((r) => (
            <div key={r.id} style={{ display: 'grid', gap: 6, alignContent: 'start' }}>
              <Button appearance={r.id === 'guide' ? 'primary' : 'secondary'} disabled={busy} onClick={() => void choose(r.id)} data-testid={`role-${r.id}`}>{r.label}</Button>
              <Text size={200} style={{ color: tokens.colorNeutralForeground3 }}>{r.summary}</Text>
            </div>
          ))}
        </div>
        <Text size={200} style={{ color: tokens.colorNeutralForeground3 }}>{ROLE_NOTE}</Text>
        {error && <MessageBar intent="error"><MessageBarBody>{error}</MessageBarBody></MessageBar>}
      </Card>
    );
  }
  if (state.role !== 'guide' || state.firstProject || hidden) return null;
  return (
    <Card data-testid="first-project-card" role="group" aria-label={FIRST_PROJECT_TITLE} style={{ display: 'grid', gap: 8, padding: 14 }}>
      <Text weight="semibold" size={400}>{FIRST_PROJECT_TITLE}</Text>
      <Text size={200}>{FIRST_PROJECT_TEXT}</Text>
      {!signed && <MessageBar intent="warning" data-testid="first-project-signin"><MessageBarBody>{NOT_SIGNED_IN}</MessageBarBody></MessageBar>}
      {error && <MessageBar intent="error" data-testid="first-project-error"><MessageBarBody>{error}</MessageBarBody></MessageBar>}
      <div style={{ display: 'flex', gap: 8 }}>
        <Button appearance="primary" disabled={busy || !signed} onClick={() => void startFirst()} data-testid="first-project-start">{busy ? 'Starting…' : 'Start the guided project'}</Button>
        <Button appearance="subtle" disabled={busy} onClick={() => { try { localStorage.setItem(HIDDEN, '1'); } catch { /* private mode */ } setHidden(true); }} aria-label="Hide the first project offer">Not now</Button>
      </div>
    </Card>
  );
}
