import type { WebFeature } from '../types';
import { FirstProjectRow } from './FirstProjectRow';
import { RoleCard } from './RoleCard';
import { RoleSettingsCard } from './RoleSettingsCard';
import { useRoleState, useRoleSync } from './useRole';

const SR_ONLY = { position: 'absolute', width: 1, height: 1, margin: -1, padding: 0, overflow: 'hidden', clip: 'rect(0 0 0 0)', whiteSpace: 'nowrap', border: 0 } as const;

/** Keeps the window menus, starting layout and tour in step with the choice. Shows nothing; says the role to a screen reader. */
function RoleSync() {
  useRoleSync();
  const { state } = useRoleState();
  const label = state?.roles.find((r) => r.id === state.role)?.label;
  return label ? <span role="status" style={SR_ONLY} data-testid="role-status">Starting role: {label}</span> : null;
}

/** Role presets and a first project. Its title, group (Education) and switch come from the server definition. */
export const feature: WebFeature = {
  id: 'role-presets',
  slots: [
    { slot: 'topbar.item', label: 'Role presets', order: 900, render: RoleSync },
    { slot: 'home.card', label: 'How do you want to start?', order: 5, render: RoleCard },
    { slot: 'newProject.row', label: 'Guided first project', order: 30, render: FirstProjectRow },
    { slot: 'settings.card', label: 'Starting role', render: RoleSettingsCard },
  ],
};
