import { useCallback, useEffect, useRef, useState } from 'react';
import { Badge, Button, Spinner, Text, makeStyles, mergeClasses, tokens } from '@fluentui/react-components';
import { ArrowClockwise16Regular, Open16Regular } from '@fluentui/react-icons';
import type { SessionView } from '../../lib/types';
import { IS_CLEAN } from '../../profile';
import { CopyButton } from '../views';
import {
  ABOUT_TEXT, BAR_TEXT, CLAUDE_CODE_ID, CLAUDE_CODE_NOTE, INSTALL_COMMAND, NOT_INSTALLED_CLEAN, NOT_INSTALLED_CLIENT_TIP, NOT_INSTALLED_THIS_BOX,
  START_COMMAND, STOPPED_TEXT, STORE_OFF_TEXT, actionError, changeAddOn, codeState, editorUrl, errorText, fetchAddOns, fetchStatus, frameTitle, projectName, rowLabels,
  type AddOn, type AddOnList, type CodeStatus,
} from './code';

/**
 * The Code window: the project's folder in code-server, shown in a frame from CodeWorks' own
 * address (the server proxies it for signed-in users only). A slim bar names the software and its licence; Editor / Add-ons
 * switch what shows. Add-ons come only from CodeWorks' checked, version-pinned list; the store inside the editor is off.
 * Project specific, as Artifacts is: `project` is the real folder path.
 */

const useStyles = makeStyles({
  root: { display: 'flex', flexDirection: 'column', height: '100%', minHeight: 0, background: tokens.colorNeutralBackground1 },
  bar: { display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: '6px', padding: '4px 8px', borderBottom: `1px solid ${tokens.colorNeutralStroke2}`, borderLeft: '4px solid #0e7490', flexShrink: 0 },
  barText: { flex: '1 1 220px', minWidth: 0, color: tokens.colorNeutralForeground3, fontSize: tokens.fontSizeBase200, overflowWrap: 'anywhere' },
  buttons: { display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '4px' },
  stage: { flex: '1 1 0', minHeight: 0, minWidth: 0, position: 'relative', overflow: 'hidden', background: tokens.colorNeutralBackground3, '& iframe': { width: '100%', height: '100%', border: 0, display: 'block' } },
  center: { position: 'absolute', inset: 0, overflowY: 'auto', display: 'grid', alignContent: 'center', justifyItems: 'start', gap: '8px', padding: '16px', maxWidth: '640px', margin: '0 auto' },
  command: { display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' },
  code: { fontFamily: tokens.fontFamilyMonospace, padding: '4px 8px', borderRadius: '4px', background: tokens.colorNeutralBackground1, border: `1px solid ${tokens.colorNeutralStroke2}`, overflowWrap: 'anywhere' },
  muted: { color: tokens.colorNeutralForeground3 },
  error: { color: tokens.colorPaletteRedForeground1 },
  addons: { height: '100%', overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: '8px', padding: '8px 10px 12px', background: tokens.colorNeutralBackground1, '& > *': { flexShrink: 0 } },
  item: { display: 'grid', gap: '3px', padding: '8px 10px', borderRadius: '6px', border: `1px solid ${tokens.colorNeutralStroke2}`, minWidth: 0 },
  itemHead: { display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' },
  grow: { flex: '1 1 auto', minWidth: 0 },
  note: { fontSize: tokens.fontSizeBase200, color: tokens.colorNeutralForeground3, overflowWrap: 'anywhere' },
  list: { margin: 0, paddingLeft: '18px', display: 'grid', gap: '2px', overflowWrap: 'anywhere' },
});

/** How often the status is asked again while code-server is not running (so the editor appears once it is started). */
const STATUS_POLL_MS = 5000;
const BUSY_POLL_MS = 3000;

function openInTab(url: string): void {
  window.open(url, '_blank', 'noopener');
}

export default function CodeView({ session, project, winId }: { session: SessionView; project: string; winId: string }) {
  const s = useStyles();
  const [view, setView] = useState<'editor' | 'addons'>('editor');
  const [status, setStatus] = useState<CodeStatus | null>(null);
  const [statusError, setStatusError] = useState('');
  // Reload remounts the frame (a new key) and asks the status again.
  const [reloads, setReloads] = useState(0);
  const seq = useRef(0);

  const loadStatus = useCallback(async () => {
    const n = ++seq.current;
    try {
      const st = await fetchStatus();
      if (n === seq.current) { setStatus(st); setStatusError(''); }
    } catch (e) {
      if (n === seq.current) setStatusError(errorText(e));
    }
  }, []);
  useEffect(() => { void loadStatus(); }, [loadStatus]);
  const state = codeState(status, statusError);
  useEffect(() => {
    if (state === 'running' || state === 'loading') return;
    const h = setInterval(() => { if (typeof document === 'undefined' || !document.hidden) void loadStatus(); }, STATUS_POLL_MS);
    return () => clearInterval(h);
  }, [state, loadStatus]);

  const url = editorUrl(project);
  const reload = () => { setReloads((n) => n + 1); void loadStatus(); };

  return (
    <div className={s.root} data-testid="code-window" data-session={session.id} data-win={winId} data-state={state}>
      <div className={s.bar}>
        <Text className={s.barText} data-testid="code-bar">{BAR_TEXT}</Text>
        <div className={s.buttons}>
          <Button size="small" appearance={view === 'editor' ? 'primary' : 'secondary'} aria-pressed={view === 'editor'} data-testid="code-tab-editor" onClick={() => setView('editor')}>Editor</Button>
          <Button size="small" appearance={view === 'addons' ? 'primary' : 'secondary'} aria-pressed={view === 'addons'} data-testid="code-tab-addons" onClick={() => setView('addons')}>Add-ons</Button>
          <Button size="small" appearance="secondary" icon={<ArrowClockwise16Regular />} data-testid="code-reload" onClick={reload} title="Load the editor again">Reload</Button>
          <Button size="small" appearance="secondary" icon={<Open16Regular />} data-testid="code-newtab" onClick={() => openInTab(url)} title="Open the editor on its own in a new browser tab">Open in a new tab</Button>
        </div>
      </div>
      <div className={s.stage} data-testid="code-stage">
        {state === 'running' && (
          <iframe key={reloads} src={url} title={frameTitle(projectName(project))} allow="clipboard-read; clipboard-write" data-testid="code-frame"
            style={view === 'editor' ? undefined : { display: 'none' }} />
        )}
        {view === 'editor' && state !== 'running' && <Notice state={state} error={statusError} onRetry={reload} />}
        {view === 'addons' && <AddOns />}
      </div>
    </div>
  );
}

function Command({ text, label }: { text: string; label: string }) {
  const s = useStyles();
  return (
    <div className={s.command}>
      <span className={s.code} data-testid="code-command">{text}</span>
      <CopyButton text={text} label="Copy" title={`Copy the ${label} to the clipboard`} />
    </div>
  );
}

/** What shows in place of the editor while it can't. */
function Notice({ state, error, onRetry }: { state: ReturnType<typeof codeState>; error: string; onRetry: () => void }) {
  const s = useStyles();
  if (state === 'loading') return <div className={s.center} data-testid="code-loading"><Spinner size="small" label="Checking code-server…" /></div>;
  if (state === 'error') {
    return (
      <div className={s.center} data-testid="code-error">
        <Text className={s.error} role="alert">{`Could not check code-server: ${error}`}</Text>
        <Button size="small" appearance="primary" onClick={onRetry}>Try again</Button>
      </div>
    );
  }
  if (state === 'not-installed') {
    return (
      <div className={s.center} data-testid="code-not-installed">
        <Text weight="semibold" size={400}>Code is not set up yet</Text>
        <Text>{ABOUT_TEXT}</Text>
        {IS_CLEAN ? <Text data-testid="code-ask-owner">{NOT_INSTALLED_CLEAN}</Text> : (
          <>
            <Text>{NOT_INSTALLED_THIS_BOX}</Text>
            <Command text={INSTALL_COMMAND} label="install command" />
            <Text className={s.note}>{NOT_INSTALLED_CLIENT_TIP}</Text>
          </>
        )}
      </div>
    );
  }
  return (
    <div className={s.center} data-testid="code-stopped">
      <Text weight="semibold" size={400}>code-server is not running</Text>
      <Text>{STOPPED_TEXT}</Text>
      <Command text={START_COMMAND} label="start command" />
      <Text className={s.note}>This window shows the editor by itself a few seconds after it starts.</Text>
    </div>
  );
}

/** The checked list of add-ons: install and remove, one at a time. */
function AddOns() {
  const s = useStyles();
  const [list, setList] = useState<AddOnList | null>(null);
  const [error, setError] = useState('');
  const [working, setWorking] = useState<string | null>(null);
  const [problem, setProblem] = useState('');

  useEffect(() => {
    let live = true;
    fetchAddOns().then(
      (l) => { if (live) { setList(l); setError(''); } },
      (e: unknown) => { if (live) setError(errorText(e)); },
    );
    return () => { live = false; };
  }, []);
  // A job someone started earlier (or in another window): the list is asked again until it has finished.
  const running = list?.busy ?? null;
  useEffect(() => {
    if (!running || working) return;
    const h = setInterval(() => { fetchAddOns().then(setList, () => { /* the next look says */ }); }, BUSY_POLL_MS);
    return () => clearInterval(h);
  }, [running, working]);

  const act = async (a: AddOn, what: 'install' | 'uninstall') => {
    setWorking(a.id);
    setProblem('');
    try {
      setList(await changeAddOn(a.id, what));
    } catch (e) {
      setProblem(actionError(what === 'install' ? 'install' : 'remove', a.name, e));
    } finally {
      setWorking(null);
    }
  };
  const otherBusy = (id: string) => !!working || (!!list?.busy && list.busy !== id);

  return (
    <div className={s.addons} data-testid="code-addons">
      <Text className={s.muted}>{ABOUT_TEXT}</Text>
      {error && !list && <Text className={s.error} role="alert">{`Could not load the add-ons: ${error}`}</Text>}
      {!list && !error && <Spinner size="tiny" label="Loading…" />}
      {problem && <Text className={s.error} role="alert" data-testid="code-addon-error">{problem}</Text>}
      {list && list.items.length === 0 && <Text className={s.muted} data-testid="code-addons-empty">No add-ons are on the checked list yet.</Text>}
      {list?.items.map((a) => {
        const t = rowLabels(a);
        const busyHere = working === a.id || list.busy === a.id;
        return (
          <div key={a.id} className={s.item} data-testid="code-addon" data-id={a.id}>
            <div className={s.itemHead}>
              <Text weight="semibold" className={s.grow} data-testid="code-addon-name">{t.title}</Text>
              {t.installed && <Badge appearance="tint" color="success" size="small" data-testid="code-addon-installed">{t.installed}</Badge>}
              {busyHere ? <Spinner size="tiny" label={a.installed ? 'Removing…' : 'Installing…'} data-testid="code-addon-busy" />
                : a.installed
                  ? <>
                    {a.installed !== a.version && <Button size="small" appearance="primary" disabled={otherBusy(a.id)} data-testid="code-addon-update" onClick={() => void act(a, 'install')}>Update</Button>}
                    <Button size="small" appearance="secondary" disabled={otherBusy(a.id)} data-testid="code-addon-remove" onClick={() => void act(a, 'uninstall')}>Remove</Button>
                  </>
                  : <Button size="small" appearance="primary" disabled={otherBusy(a.id)} data-testid="code-addon-install" onClick={() => void act(a, 'install')}>Install</Button>}
            </div>
            {a.what && <Text>{a.what}</Text>}
            <Text className={s.note} data-testid="code-addon-facts">{[t.version, t.licence, t.publisher].filter(Boolean).join(' · ')}</Text>
            {t.checked && <Text className={s.note} data-testid="code-addon-checked">{t.checked}</Text>}
            {a.id === CLAUDE_CODE_ID && !a.installed && <Text className={s.note} data-testid="code-addon-claude-note">{CLAUDE_CODE_NOTE}</Text>}
          </div>
        );
      })}
      {list && list.others.length > 0 && (
        <div data-testid="code-addons-others">
          <Text weight="semibold">Add-ons you installed another way</Text>
          <ul className={mergeClasses(s.list, s.note)}>
            {list.others.map((o) => <li key={o.id} data-testid="code-addon-other">{o.version ? `${o.id} (version ${o.version})` : o.id}</li>)}
          </ul>
        </div>
      )}
      <Text className={s.note} data-testid="code-store-off">{STORE_OFF_TEXT}</Text>
    </div>
  );
}
