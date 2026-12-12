import { api, ApiError } from '../../lib/api';

/**
 * The Code window's logic: the address the editor frame shows, the state
 * of code-server from what the server says, and the add-on list. Everything the server answers with is treated as untrusted
 * text: the cleaners drop what is malformed. No product name here is anything but "Code" or "code-server".
 */

/** Where CodeWorks' own server proxies code-server (server/src/services/code/settings.ts CODE_PREFIX, with the slash). */
export const CODE_PATH = '/code-server/';

/** The frame's address for a project folder. */
export function editorUrl(projectPath: string): string {
  return `${CODE_PATH}?folder=${encodeURIComponent(projectPath)}`;
}

/** The frame's title, which a screen reader announces. */
export const frameTitle = (projectName: string): string => `Code: ${projectName}`;

/** The project's folder name, for the frame's title. */
export const projectName = (path: string): string => path.replace(/\/+$/, '').split('/').pop() || path;

/** The slim bar's words (the licence facts are stated plainly, as the contract has them). */
export const BAR_TEXT = 'Code · runs code-server (free, open-source, MIT, by Coder) · not a Microsoft product';
export const ABOUT_TEXT = 'This window runs code-server, free open-source software by Coder under the MIT licence. It is installed at no charge, under its own licence. It is not a Microsoft product.';
export const STORE_OFF_TEXT = 'The store inside the editor is turned off: CodeWorks only offers add-ons it has checked.';
export const CLAUDE_CODE_ID = 'anthropic.claude-code';
export const CLAUDE_CODE_NOTE = "Not installed for you: Anthropic's own add-on; install it yourself if you want it, under Anthropic's terms.";

export const INSTALL_COMMAND = 'sudo deploy/dos/codeworks-code-install --user <you>';
export const START_COMMAND = 'sudo systemctl start codeworks-code';
export const NOT_INSTALLED_THIS_BOX = 'code-server is not installed on this box yet. To add it, run this on the server:';
export const NOT_INSTALLED_CLIENT_TIP = 'On a client server, press Add code-server on its row in the Client servers window instead (or tick "code-server" under Installs when renting one).';
export const NOT_INSTALLED_CLEAN = 'code-server is not installed on this server yet. Ask whoever set up this server to add code-server: they have a button for it.';
export const STOPPED_TEXT = "code-server is installed but isn't running. To start it, run this on the server:";

export interface CodeStatus { installed: boolean; running: boolean; version: string; pinnedVersion: string; path: string }
export type CodeState = 'loading' | 'not-installed' | 'stopped' | 'running' | 'error';

const str = (v: unknown): string => (typeof v === 'string' ? v : '');
const obj = (v: unknown): Record<string, unknown> => (v && typeof v === 'object' ? (v as Record<string, unknown>) : {});

export function cleanStatus(raw: unknown): CodeStatus {
  const r = obj(raw);
  return { installed: r.installed === true, running: r.running === true, version: str(r.version), pinnedVersion: str(r.pinnedVersion), path: str(r.path) };
}

/** The window's state: nothing heard yet is loading, a failed ask is error, then by what the server says. */
export function codeState(status: CodeStatus | null, error: string): CodeState {
  if (error) return 'error';
  if (!status) return 'loading';
  if (!status.installed) return 'not-installed';
  return status.running ? 'running' : 'stopped';
}

export const errorText = (e: unknown): string => (e instanceof Error ? e.message : String(e));

export interface AddOn {
  id: string; name: string; what: string; version: string; licence: string; publisher: string; publisherVerified: boolean;
  checkedOn: string; checkedNotes: string;
  /** The version installed for this user, or null. */
  installed: string | null;
}
export interface OtherAddOn { id: string; version: string }
export interface AddOnList { items: AddOn[]; others: OtherAddOn[]; busy: string | null }

function cleanAddOn(raw: unknown): AddOn | null {
  const r = obj(raw);
  const id = str(r.id);
  if (!id) return null;
  const c = obj(r.checked);
  return {
    id, name: str(r.name) || id, what: str(r.what), version: str(r.version), licence: str(r.licence), publisher: str(r.publisher),
    publisherVerified: r.publisherVerified === true, checkedOn: str(c.on), checkedNotes: str(c.notes),
    installed: typeof r.installed === 'string' && r.installed ? r.installed : null,
  };
}

export function cleanAddOns(raw: unknown): AddOnList {
  const r = obj(raw);
  return {
    items: (Array.isArray(r.items) ? r.items : []).map(cleanAddOn).filter((a): a is AddOn => !!a),
    others: (Array.isArray(r.others) ? r.others : []).map(obj).filter((o) => str(o.id)).map((o) => ({ id: str(o.id), version: str(o.version) })),
    busy: typeof r.busy === 'string' && r.busy ? r.busy : null,
  };
}

/** The lines of one add-on's row. */
export function rowLabels(a: AddOn): { title: string; version: string; licence: string; publisher: string; checked: string; installed: string } {
  return {
    title: a.name,
    version: a.version ? `Version ${a.version}` : '',
    licence: a.licence ? `Licence: ${a.licence}` : '',
    publisher: a.publisher ? `Publisher: ${a.publisher} (${a.publisherVerified ? 'verified' : 'not verified'})` : '',
    checked: a.checkedOn || a.checkedNotes ? `Checked ${a.checkedOn || 'earlier'}${a.checkedNotes ? `: ${a.checkedNotes}` : ''}` : '',
    installed: a.installed ? (a.installed === a.version ? 'Installed' : `Installed (version ${a.installed})`) : '',
  };
}

/** What a failed install or removal says, in plain words. */
export function actionError(verb: 'install' | 'remove', name: string, e: unknown): string {
  // 409 is the server's own full sentence: busy with another add-on, or still needed by one.
  if (e instanceof ApiError && e.status === 409) return errorText(e);
  return `Could not ${verb} ${name}: ${errorText(e)}`;
}

export const fetchStatus = async (): Promise<CodeStatus> => cleanStatus(await api<unknown>('/api/code/status'));
export const fetchAddOns = async (): Promise<AddOnList> => cleanAddOns(await api<unknown>('/api/code/extensions'));
export const changeAddOn = async (id: string, what: 'install' | 'uninstall'): Promise<AddOnList> =>
  cleanAddOns(await api<unknown>(`/api/code/extensions/${encodeURIComponent(id)}/${what}`, { method: 'POST', body: {} }));
