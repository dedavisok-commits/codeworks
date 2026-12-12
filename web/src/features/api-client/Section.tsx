import { useCallback, useEffect, useState } from 'react';
import { Button, Field, Input, Select, Text, Textarea, tokens } from '@fluentui/react-components';
import { ApiError, api } from '../../lib/api';
import { putInMessageBox } from '../../win/parts/messageBox';
import type { SlotProps } from '../types';
import { METHODS, METHOD_COLOUR, NAME, buildResponsePrompt, headersText, parseHeaders } from './text';
import type { ApiResult, RequestFile, RequestList } from './types';

/**
 * API client: a section of the Tools & connectors window. The project's `requests/<name>.request.json` files are listed; a
 * request is edited and saved on the person's press, Run sends it from the server and shows the answer, and Send response to Claude puts
 * the request and its answer in the message box. Tokens are never typed here: the file holds {{NAME}} and the value lives in
 * requests/.secrets.env. What came back was masked on the server and is drawn as plain text.
 */

const muted = { color: tokens.colorNeutralForeground3 } as const;
const err = (e: unknown) => (e instanceof Error ? e.message : String(e));

export function Answer({ r, onSend }: { r: ApiResult; onSend(): void }) {
  return (
    <div style={{ display: 'grid', gap: 4 }} data-testid="api-answer">
      <Text size={200} role="status"><b>{r.status} {r.statusText}</b> in {r.ms} ms: {r.method} {r.url}</Text>
      {r.redirects.length > 0 && <Text size={100} style={muted}>Redirected to: {r.redirects.join(', ')}</Text>}
      {r.notes.map((n, i) => <Text key={`${i}:${n}`} size={100} style={muted}>{n}</Text>)}
      <details>
        <summary>Headers ({r.requestHeaders.length} sent, {r.responseHeaders.length} received)</summary>
        <pre style={{ margin: 0, overflow: 'auto', maxHeight: 160, fontSize: tokens.fontSizeBase100 }}>
          {r.requestHeaders.map((h) => `> ${h.name}: ${h.value}`).join('\n')}{'\n'}{r.responseHeaders.map((h) => `< ${h.name}: ${h.value}`).join('\n')}
        </pre>
      </details>
      {r.body.kind === 'binary' && <Text size={200}>A binary answer, {r.body.bytes} bytes (not shown).</Text>}
      {r.body.kind === 'empty' && <Text size={200}>The answer has no body.</Text>}
      {(r.body.kind === 'json' || r.body.kind === 'text') && <pre data-testid="api-body" style={{ margin: 0, overflow: 'auto', maxHeight: 260, fontSize: tokens.fontSizeBase100, whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>{r.body.text}</pre>}
      <div><Button size="small" onClick={onSend} data-testid="api-send">Send response to Claude</Button></div>
    </div>
  );
}

export function ApiClient({ session }: SlotProps['tools.section']) {
  const project = session.cwd;
  const [open, setOpen] = useState(false);
  const [list, setList] = useState<RequestList | null>(null);
  const [name, setName] = useState('');
  const [desc, setDesc] = useState('');
  const [method, setMethod] = useState('GET');
  const [url, setUrl] = useState('');
  const [headers, setHeaders] = useState('');
  const [body, setBody] = useState('');
  const [bodyType, setBodyType] = useState<'json' | 'text'>('json');
  const [exists, setExists] = useState(false);
  const [answer, setAnswer] = useState<{ name: string; r: ApiResult } | null>(null);
  const [failure, setFailure] = useState('');
  const [msg, setMsg] = useState('');
  const [busy, setBusy] = useState('');
  const [confirmFor, setConfirmFor] = useState<{ name: string; sha: string } | null>(null);
  const reload = useCallback(() => api<RequestList>(`/api/api-client?project=${encodeURIComponent(project)}`).then(setList).catch((e) => setFailure(err(e))), [project]);
  useEffect(() => { if (open) void reload(); }, [open, reload]);

  const edit = async (n: string) => {
    setFailure(''); setMsg('');
    try {
      const r = await api<{ request: RequestFile }>(`/api/api-client/file?project=${encodeURIComponent(project)}&name=${encodeURIComponent(n)}`);
      const q = r.request;
      setName(q.name); setDesc(q.description); setMethod(q.method); setUrl(q.url); setHeaders(headersText(q.headers)); setBody(q.body?.text ?? ''); setBodyType(q.body?.type ?? 'json'); setExists(true);
    } catch (e) { setFailure(err(e)); }
  };
  const save = async () => {
    const h = parseHeaders(headers);
    if (h.bad) { setFailure(h.bad); return; }
    setBusy('save'); setFailure(''); setMsg('');
    const trimmed = body.trim();
    const request = { method, url: url.trim(), description: desc, headers: h.headers, ...(trimmed && !['GET', 'HEAD', 'OPTIONS'].includes(method) ? { body: { type: bodyType, text: body } } : {}) };
    try {
      const r = await api<{ saved: string; vars: string[]; ignored: string | null }>('/api/api-client/save', { body: { project, name, request, overwrite: exists } });
      setMsg(`Saved ${r.saved}.${r.vars.length ? ` It uses ${r.vars.map((v) => `{{${v}}}`).join(', ')}: put each value in requests/.secrets.env.${r.ignored === 'added' ? ' That file was added to .gitignore.' : r.ignored === 'refused' ? ' .gitignore could not be changed: keep requests/.secrets.env out of git yourself.' : ''}` : ''}`);
      setExists(true); void reload();
    } catch (e) { const m = err(e); setFailure(m); if (/already a request/.test(m)) setMsg('That name is taken. Load it from the list to change it, or choose another name.'); }
    setBusy('');
  };
  /** Runs what the list showed: the file's fingerprint goes with the press, and so does a confirmation (the same fingerprint). */
  const run = async (n: string, sha: string | undefined, confirm?: string) => {
    setBusy(`run:${n}`); setFailure(''); setMsg(''); setConfirmFor(null);
    try { setAnswer({ name: n, r: await api<ApiResult>('/api/api-client/run', { body: { project, name: n, sha, ...(confirm ? { confirm } : {}) } }) }); } catch (e) {
      const code = e instanceof ApiError ? e.code : undefined;
      if (code === 'needsConfirm' && sha) setConfirmFor({ name: n, sha });
      if (code === 'changed') void reload();
      setFailure(err(e));
    }
    setBusy('');
  };
  const send = () => {
    if (!answer) return;
    putInMessageBox(session, buildResponsePrompt(answer.name, answer.r)).then(() => setMsg('Put in the message box. It runs only when you send it.')).catch((e: unknown) => setMsg(err(e)));
  };

  return (
    <div data-testid="api-client" aria-label="API client" style={{ display: 'grid', gap: 6, paddingTop: 8, borderTop: `1px solid ${tokens.colorNeutralStroke2}` }}>
      <Button size="small" appearance="transparent" aria-expanded={open} data-testid="api-toggle" onClick={() => setOpen((o) => !o)} style={{ justifySelf: 'start' }}>
        <Text weight="semibold">API requests (files in this project)</Text>
      </Button>
      {open && (
        <>
          <Text size={200} style={muted}>Each request is a small file, requests/&lt;name&gt;.request.json, that goes into git with the code. Run sends it from this server and shows the answer. A token is never typed into the file: write {'{{TOKEN}}'} and put TOKEN=... in requests/.secrets.env (kept out of git). Claude can read that file, because it is in the project folder; this window can't prevent that.</Text>
          {list === null && !failure && <Text size={200}>Reading...</Text>}
          {list && list.requests.length === 0 && <Text size={200}>No requests saved yet.</Text>}
          {list?.requests.map((r) => (
            <div key={r.name} role="group" aria-label={`Request ${r.name}`} style={{ display: 'flex', gap: 8, alignItems: 'center', padding: '2px 6px', background: tokens.colorNeutralBackground1, borderRadius: 6 }}>
              <span style={{ color: METHOD_COLOUR[r.method] ?? 'inherit', fontWeight: 600, minWidth: 56 }}>{r.method || '?'}</span>
              <Text size={200} style={{ flex: 1, overflowWrap: 'anywhere' }}><b>{r.name}</b> {r.problem ? `can't be used: ${r.problem}` : r.url}</Text>
              <Button size="small" disabled={!!r.problem || !!busy} onClick={() => void run(r.name, r.sha)} data-testid={`api-run-${r.name}`}>{busy === `run:${r.name}` ? 'Running...' : 'Run'}</Button>
              <Button size="small" appearance="subtle" onClick={() => void edit(r.name)} aria-label={`Edit ${r.name}`}>Edit</Button>
            </div>
          ))}
          {confirmFor && (
            <div role="group" aria-label="Confirm" style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
              <Text size={200}>This call changes something. Send it anyway?</Text>
              <Button size="small" appearance="primary" onClick={() => void run(confirmFor.name, confirmFor.sha, confirmFor.sha)} data-testid="api-confirm">Send it anyway</Button>
              <Button size="small" appearance="subtle" onClick={() => setConfirmFor(null)}>Cancel</Button>
            </div>
          )}
          {answer && <Answer r={answer.r} onSend={send} />}
          <details open={!!name}>
            <summary>New or changed request</summary>
            <div style={{ display: 'grid', gap: 6, paddingTop: 6 }}>
              <div style={{ display: 'grid', gridTemplateColumns: 'minmax(0, 1fr) 110px', gap: 6 }}>
                <Field label="Name (lower-case letters, digits and hyphens)" validationMessage={name && !NAME.test(name) ? 'Use lower-case letters, digits and hyphens.' : undefined}>
                  <Input value={name} onChange={(_, d) => { setName(d.value); setExists(false); }} />
                </Field>
                <Field label="Method"><Select value={method} onChange={(_, d) => setMethod(d.value)}>{METHODS.map((m) => <option key={m}>{m}</option>)}</Select></Field>
              </div>
              <Field label="Address (http or https; may start with {{BASE}})"><Input value={url} onChange={(_, d) => setUrl(d.value)} /></Field>
              <Field label="Headers (one per line, Name: value; use {{TOKEN}} for secrets)"><Textarea rows={3} value={headers} onChange={(_, d) => setHeaders(d.value)} /></Field>
              {!['GET', 'HEAD', 'OPTIONS'].includes(method) && (
                <div style={{ display: 'grid', gridTemplateColumns: 'minmax(0, 1fr) 110px', gap: 6 }}>
                  <Field label="Body"><Textarea rows={4} value={body} onChange={(_, d) => setBody(d.value)} /></Field>
                  <Field label="Body type"><Select value={bodyType} onChange={(_, d) => setBodyType(d.value as 'json' | 'text')}><option value="json">JSON</option><option value="text">Text</option></Select></Field>
                </div>
              )}
              <Field label="What it is for (optional)"><Input value={desc} onChange={(_, d) => setDesc(d.value)} /></Field>
              <div><Button appearance="primary" size="small" disabled={!NAME.test(name) || !url.trim() || busy === 'save'} onClick={() => void save()} data-testid="api-save">{exists ? 'Save changes' : 'Save'}</Button></div>
            </div>
          </details>
          {failure && <Text size={200} role="alert" style={{ color: tokens.colorPaletteDarkOrangeForeground1 }}>{failure}</Text>}
          {msg && <Text size={200} role="status">{msg}</Text>}
          {list && list.valueNames.length > 0 && <Text size={100} style={muted}>Values set in requests/.secrets.env: {list.valueNames.join(', ')} (names only).</Text>}
        </>
      )}
    </div>
  );
}

/** Not for sessions on other boxes: the requests leave from this server. */
export default function ApiClientSection(p: SlotProps['tools.section']) {
  return p.session.host ? null : <ApiClient {...p} />;
}
