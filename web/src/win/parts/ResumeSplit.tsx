import { useState, type ReactElement } from 'react';
import { Button, Menu, MenuItem, MenuList, MenuPopover, MenuTrigger, SplitButton, type ButtonProps, type MenuButtonProps } from '@fluentui/react-components';
import { openOrContinue } from './actions';
import { useApp } from '../../store/app';
import { useAccounts } from './AccountTag';

type Opts = NonNullable<Parameters<typeof openOrContinue>[1]>;

/**
 * Resume / Continue last. With one Claude account it is the plain button it always was. With two, the button itself
 * resumes on the account the session last ran on (the server's rule), and its small arrow offers "Resume on Main" /
 * "Resume on claude2" (a choice "on all the start pages and the continue pages").
 * `opts` carries the callers' confirm questions (confirmOutside, confirmMates) into openOrContinue unchanged.
 */
export function ResumeSplit({ row, label, title, size = 'small', appearance = 'primary', icon, disabled, opts, onError }: {
  row: { id: string; cwd: string }; label: string; size?: 'small' | 'medium'; appearance?: ButtonProps['appearance'];
  icon?: ReactElement; disabled?: boolean; title?: string; opts?: Omit<Opts, 'account'>; onError?: (msg: string) => void;
}) {
  const accounts = useAccounts();
  // A session that is already running here, or lives on a box with its own login, is just opened: no account to pick.
  const live = useApp((s) => s.sessions.find((x) => x.id === row.id));
  const justOpens = !!live && (!!live.host || (!!live.tmux && live.status !== 'done'));
  const [busy, setBusy] = useState(false);
  const go = async (account?: '1' | '2') => {
    setBusy(true);
    try { await openOrContinue(row, { ...opts, ...(account ? { account } : {}) }); }
    catch (e) { (onError ?? ((m: string) => alert(`Couldn't continue: ${m}`)))((e as Error).message); }
    finally { setBusy(false); }
  };
  const text = busy ? 'Starting…' : label;
  const off = disabled || busy;
  if (accounts.length < 2 || justOpens) {
    return <Button size={size} appearance={appearance} icon={icon} disabled={off} onClick={() => void go()} title={title} data-testid="resume-split">{text}</Button>;
  }
  return (
    <Menu positioning="below-end">
      <MenuTrigger disableButtonEnhancement>
        {(triggerProps: MenuButtonProps) => (
          <SplitButton size={size} appearance={appearance} icon={icon} menuButton={triggerProps} disabled={off} data-testid="resume-split"
            primaryActionButton={{ onClick: () => void go(), disabled: off }}
            title={title ? `${title}. It continues on the account it last ran on; the arrow picks an account.` : 'Continue this conversation on the account it last ran on; the arrow picks an account'}>{text}</SplitButton>
        )}
      </MenuTrigger>
      <MenuPopover><MenuList>
        {accounts.map((a) => (
          <MenuItem key={a.id} disabled={!a.loggedIn} data-testid={`resume-on-${a.id}`} onClick={() => void go(a.id)}>
            {a.loggedIn ? `Resume on ${a.name}` : `Resume on ${a.name} · not signed in`}
          </MenuItem>
        ))}
      </MenuList></MenuPopover>
    </Menu>
  );
}
