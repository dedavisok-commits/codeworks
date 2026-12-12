import { useCallback, useEffect, useRef, useState } from 'react';
import { Button, Dropdown, Field, MessageBar, MessageBarBody, Option, OptionGroup, Text, tokens } from '@fluentui/react-components';
import { api } from '../../lib/api';
import { browsableSkills, fillOf, missingSkills, skillMessage, type RoleBrief, type RolesAnswer, type SkillBrief } from './roles';
import type { NewSessionFill } from '../types';

const NONE = '';
const SKILL = 'skill:';
const MODE_LABEL: Record<string, string> = { manual: 'Ask me first', acceptEdits: 'Accept file edits', auto: 'Auto', plan: 'Plan only' };
const red = { color: tokens.colorPaletteRedForeground1 };

/**
 * Role (slot newSession.row, drawn at the top of New session): picks a named job and fills the model, mode, effort and first
 * message of the dialog, all still editable. A role is a plain file CodeWorks reads; the second group lists skills, and picking one
 * makes the first message `/skill-name`. Nothing here starts a session or sends anything but the dialog's own boxes.
 */
export function RoleRow({ project, folder, fill, coordinator }: { project: string | null; folder: string | null; fill?(f: NewSessionFill | null): void; coordinator?: boolean }) {
  const [data, setData] = useState<RolesAnswer | null>(null);
  const [error, setError] = useState('');
  const [skills, setSkills] = useState<{ list: SkillBrief[]; complete: boolean } | null>(null);
  const [picked, setPicked] = useState(NONE);
  const [busy, setBusy] = useState('');

  const load = useCallback(async () => {
    try {
      const r = await api<RolesAnswer>(`/api/session-roles${folder ? `?project=${encodeURIComponent(folder)}` : ''}`);
      setData(r); setError(''); return r;
    } catch (e) { setData(null); setError((e as Error).message); return null; }
  }, [folder]);
  // A new folder is a new set of roles: the old role's filled values go back, and the pick is cleared.
  const first = useRef(true);
  useEffect(() => { if (first.current) first.current = false; else fill?.(null); setPicked(NONE); void load(); }, [load]);
  useEffect(() => {
    let live = true;
    api<{ skills?: SkillBrief[]; complete?: boolean }>('/api/control/claude/skills')
      .then((r) => { if (live) setSkills({ list: r.skills ?? [], complete: r.complete === true }); }).catch(() => { if (live) setSkills(null); });
    return () => { live = false; };
  }, []);

  const all: RoleBrief[] = [...(data?.roles ?? []), ...(data?.starters ?? [])];
  const chosen = picked.startsWith(SKILL) ? null : all.find((r) => `${r.source}:${r.name}` === picked || (picked === `starter:${r.name}` && data?.starters.includes(r)));
  const key = (r: RoleBrief) => (data?.starters.includes(r) ? `starter:${r.name}` : `${r.source}:${r.name}`);
  const browse = browsableSkills(skills?.list ?? null, project);
  const missing = chosen ? missingSkills(chosen, skills?.list ?? null, skills?.complete === true, project) : null;
  const unusable = (data?.roles ?? []).filter((r) => !r.usable);

  const choose = (v: string) => {
    setPicked(v);
    if (v === NONE) { fill?.(null); return; }
    if (v.startsWith(SKILL)) { fill?.({ prompt: skillMessage(v.slice(SKILL.length)) }); return; }
    const r = all.find((x) => key(x) === v);
    if (r && r.usable) fill?.(fillOf(r));
  };
  const label = chosen ? `${chosen.name}${data?.starters.includes(chosen) ? ' (starter)' : chosen.source === 'project' ? ' (this project)' : ''}` : picked.startsWith(SKILL) ? `/${picked.slice(SKILL.length)}` : 'No role';
  const copy = async (name: string) => {
    setBusy(name); setError('');
    try {
      await api('/api/session-roles/copy', { body: { name } });
      // The role now in use under that name: the new file of yours, or this project's when it replaces yours. The dialog
      // is filled from it, so what it holds matches the role the box names.
      const roles = (await load())?.roles ?? [];
      const now = roles.find((r) => r.name === name && r.usable && r.source === 'user') ?? roles.find((r) => r.name === name && r.usable);
      setPicked(now ? `${now.source}:${now.name}` : NONE);
      fill?.(now ? fillOf(now) : null);
    } catch (e) { setError((e as Error).message); } finally { setBusy(''); }
  };

  return (
    <div style={{ display: 'grid', gap: 6 }} data-testid="role-row">
      <Field label="Role" hint="Fills in the model, mode, effort and first message below for a named job. You can change anything it fills in before you press Start.">
        <Dropdown aria-label="Role" data-testid="role-pick" value={label} selectedOptions={[picked]} style={{ minWidth: 0, width: '100%' }}
          onOptionSelect={(_, d) => choose(d.optionValue ?? NONE)}>
          <Option value={NONE} text="No role">No role</Option>
          {(data?.roles ?? []).length > 0 && (
            <OptionGroup label="Your roles and this project's">
              {data!.roles.map((r) => <Option key={key(r)} value={key(r)} text={r.name} disabled={!r.usable}>{r.name}{r.source === 'project' ? ' (this project)' : ''}{r.description ? <Text size={200} style={{ marginLeft: 8, opacity: .6 }}>{r.description}</Text> : null}</Option>)}
            </OptionGroup>
          )}
          {(data?.starters ?? []).length > 0 && (
            <OptionGroup label="Starter roles">
              {data!.starters.map((r) => <Option key={key(r)} value={key(r)} text={`${r.name} (starter)`}>{r.name}<Text size={200} style={{ marginLeft: 8, opacity: .6 }}>{r.description}</Text></Option>)}
            </OptionGroup>
          )}
          {browse.length > 0 && (
            <OptionGroup label="Skills (the first message becomes the command)">
              {browse.map((s) => <Option key={s.name} value={`${SKILL}${s.name}`} text={`/${s.name}`}>/{s.name}</Option>)}
            </OptionGroup>
          )}
        </Dropdown>
      </Field>
      {data?.note && <Text size={200} style={{ color: tokens.colorNeutralForeground3 }}>{data.note}</Text>}
      {error && <Text size={200} role="alert" style={red} data-testid="role-error">{error}</Text>}
      {chosen && (
        <div style={{ display: 'grid', gap: 4 }} data-testid="role-details">
          {chosen.description && <Text size={200}>{chosen.description}</Text>}
          <Text size={200} style={{ color: tokens.colorNeutralForeground3 }}>
            Filled in: {[chosen.model && `model ${chosen.model}`, chosen.mode && `mode ${chosen.mode}`, chosen.effort && `effort ${chosen.effort}`, 'the first message', 'the session name'].filter(Boolean).join(', ')}.
          </Text>
          {chosen.source === 'project' && !data?.starters.includes(chosen) && (
            <Text size={200} data-testid="role-project-note" style={{ color: tokens.colorPaletteMarigoldForeground1 }}>
              This role comes from a file in the project folder, which someone else may have written. It sets {[chosen.mode && `the mode to ${MODE_LABEL[chosen.mode] ?? chosen.mode}`, chosen.model && `the model to ${chosen.model}`, chosen.effort && `the effort to ${chosen.effort}`, 'the first message'].filter(Boolean).join(', ')}. Read them below before you press Start.
            </Text>
          )}
          {chosen.shadows && <Text size={200} data-testid="role-shadows" style={{ color: tokens.colorNeutralForeground3 }}>This project's role replaces your own role called {chosen.name}.</Text>}
          {coordinator && chosen.model && <Text size={200} data-testid="role-coordinator-note" style={{ color: tokens.colorNeutralForeground3 }}>Coordinator is ticked, so the model stays Opus.</Text>}
          {chosen.problems.map((p) => <Text key={p} size={200} style={{ color: tokens.colorPaletteMarigoldForeground1 }}>{p}.</Text>)}
          {missing && missing.length > 0 && <Text size={200} role="alert" data-testid="role-missing" style={red}>This role names skills this machine does not have: {missing.join(', ')}.</Text>}
          {data?.starters.includes(chosen) && (
            <div><Button size="small" data-testid="role-copy" disabled={busy === chosen.name} onClick={() => void copy(chosen.name)}>Copy to my roles</Button>
              <Text size={200} style={{ marginLeft: 8, color: tokens.colorNeutralForeground3 }}>Saves it as a file in your own roles folder, so you can edit it.</Text></div>
          )}
        </div>
      )}
      {unusable.length > 0 && (
        <MessageBar intent="warning" data-testid="role-problems"><MessageBarBody>
          {unusable.map((r) => <div key={key(r)}><b>{r.name}</b> can't be used: {r.problems.join('; ')}.</div>)}
        </MessageBarBody></MessageBar>
      )}
    </div>
  );
}
