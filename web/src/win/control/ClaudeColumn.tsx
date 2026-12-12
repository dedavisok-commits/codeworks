import { useContext, useState } from 'react';
import { Code24Color } from '@fluentui/react-icons';
import PluginsCard from './Plugins';
import ConnectorsCard from './Connectors';
import { AgentsCard, SkillsCard } from './Catalog';
import SettingsCard from './ClaudeSettings';
import { API, type AgentsResp, type ClaudeSettings, type McpResp, type PluginsResp, type SkillsResp } from './types';
import { Column, TickCtx, useResource } from './ui';

function Cards({ onChanged, refresh }: { onChanged: () => void; refresh: () => void }) {
  const plugins = useResource<PluginsResp>(`${API.claude}/plugins`);
  const mcp = useResource<McpResp>(`${API.claude}/mcp`);
  const skills = useResource<SkillsResp>(`${API.claude}/skills`);
  const agents = useResource<AgentsResp>(`${API.claude}/agents`);
  const settings = useResource<ClaudeSettings>(`${API.claude}/settings`);
  const all = [plugins, mcp, skills, agents, settings];
  const n = (x: unknown[] | undefined, one: string, many: string) => (x ? `${x.length} ${x.length === 1 ? one : many}` : null);
  const summary = [
    settings.data?.model ? `${settings.data.model}${settings.data.effortLevel ? ` · ${settings.data.effortLevel}` : ''}` : null,
    n(plugins.data?.plugins, 'plugin', 'plugins'), n(mcp.data?.servers, 'connector', 'connectors'),
    n(skills.data?.skills, 'skill', 'skills'), n(agents.data?.agents, 'agent', 'agents'),
  ].filter(Boolean).join(' · ');
  return (
    <Column title="Claude Code" icon={<Code24Color />} hue="pumpkin" testid="col-claude" summary={summary || 'Plugins, connectors, skills, agents and settings'}
      onRefresh={refresh} busy={all.some((r) => r.busy)}>
      <PluginsCard res={plugins} onChanged={onChanged} />
      <ConnectorsCard res={mcp} onChanged={onChanged} />
      <SkillsCard res={skills} onChanged={onChanged} half />
      <AgentsCard res={agents} onChanged={onChanged} half />
      <SettingsCard res={settings} onChanged={onChanged} />
    </Column>
  );
}

/** CLAUDE CODE column. A change applied in any card reloads the whole column (a plugin brings skills, agents, connectors). */
export default function ClaudeColumn() {
  const outer = useContext(TickCtx);
  const [tick, setTick] = useState(0);
  const bump = () => setTick((t) => t + 1);
  return (
    <TickCtx.Provider value={outer * 1000 + tick}>
      <Cards onChanged={bump} refresh={bump} />
    </TickCtx.Provider>
  );
}
