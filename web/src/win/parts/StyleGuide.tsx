import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  Badge, Button, Input, Menu, MenuItem, MenuList, MenuPopover, MenuTrigger, MessageBar, MessageBarActions, MessageBarBody, Spinner, SpinButton,
  Tab, TabList, Text, Tooltip, makeStyles, tokens,
} from '@fluentui/react-components';
import { Add16Regular, ArrowReset20Regular, ChevronDown16Regular, Dismiss16Regular, DocumentSearch20Regular, Save20Regular, Send20Regular, Wand20Regular } from '@fluentui/react-icons';
import { api, ApiError } from '../../lib/api';
import type { SessionView } from '../../lib/types';
import { putInMessageBox } from './messageBox';
import {
  COLOR_KEYS, COLOR_LABELS, DEFAULT_GUIDE, FONT_LABELS, FONT_STACKS, KIND_LABEL, RADIUS_KEYS, RADIUS_LABELS, SIZE_KEYS, SIZE_LABELS,
  buildCheckPrompt, cleanFont, contrastReport, fieldProblems, groupByFile, normHex, safeGuide, sampleDoc, sampleHeight, validateGuide,
  type CheckResult, type Mode, type StyleGuide,
} from './styleGuide';

/**
 * Style guide window: one project's colours, fonts, sizes, spacing and corners, edited here and saved
 * as docs/style-guide.json + docs/STYLE.md (what Claude reads) + .claude/rules/style-guide.md. A live sample sheet
 * shows the guide; Scan suggests one from the project's own CSS; Check lists the places that don't follow it and
 * "Send to Claude" hands that list over. Saving never overwrites a change made on disk meanwhile (Keep mine / Load theirs).
 */

interface Paths { json: string; md: string; rules: string }
interface StyleGet { project: string; guide: StyleGuide | null; hash: string | null; error?: string; paths: Paths }
type Say = { intent: 'success' | 'error' | 'info' | 'warning'; text: string };

const enc = encodeURIComponent;
/** Side by side above this window width (CSS px), stacked below it. */
const WIDE = 820;
const SAMPLE_WORD = 'Sample';
const DEFAULT_JSON = JSON.stringify(DEFAULT_GUIDE);

/**
 * Unsaved edits outlive the window (switching sheet tab or view unmounts it, and Move to puts it in another browser
 * window): kept per project in this browser's storage and put back in the form when a window loads that
 * project again, for a day (`at`, when kept). `base` is the saved file's hash the edits started from.
 */
interface Draft { guide: StyleGuide; base: string | null; at?: number }
const draftKey = (project: string) => `cw-style-draft:${project}`;
const DRAFT_DAY = 24 * 3600_000;
function takeDraft(project: string): Draft | null {
  try {
    const raw = localStorage.getItem(draftKey(project));
    localStorage.removeItem(draftKey(project));
    const d = raw ? JSON.parse(raw) as Draft : null;
    if (!d || typeof d.at !== 'number' || Date.now() - d.at > DRAFT_DAY) return null; // over a day old: dropped
    const g = d.guide;
    return g && g.colors?.light && g.colors?.dark && g.fonts && g.sizes && Array.isArray(g.spacing) && g.radius ? { guide: g, base: d.base ?? null } : null;
  } catch { return null; }
}
function keepDraft(project: string, d: Draft) {
  try { localStorage.setItem(draftKey(project), JSON.stringify({ guide: d.guide, base: d.base, at: Date.now() })); } catch { /* storage blocked: the edits are lost as before */ }
}

const useStyles = makeStyles({
  root: { display: 'grid', gridTemplateRows: 'auto auto 1fr', height: '100%', minHeight: 0, background: tokens.colorNeutralBackground1, color: tokens.colorNeutralForeground1 },
  bar: { display: 'flex', flexWrap: 'wrap', gap: '6px', alignItems: 'center', padding: '6px 10px', borderBottom: `1px solid ${tokens.colorNeutralStroke2}` },
  pane: { overflowY: 'auto', minHeight: 0, minWidth: 0, padding: '10px 14px', display: 'grid', gap: '16px', alignContent: 'start' },
  section: { display: 'grid', gap: '6px', minWidth: 0 },
  head: { display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' },
  colorRow: { display: 'grid', gridTemplateColumns: 'minmax(120px, 1fr) auto minmax(96px, 130px)', gap: '4px 8px', alignItems: 'center' },
  swatch: {
    width: '40px', height: '28px', padding: '0', border: `1px solid ${tokens.colorNeutralStroke1}`, borderRadius: '4px', background: 'transparent', cursor: 'pointer',
  },
  problem: { gridColumn: '1 / -1', color: tokens.colorPaletteRedForeground1, fontSize: tokens.fontSizeBase200, marginTop: '-2px' },
  fontRow: { display: 'grid', gridTemplateColumns: 'minmax(70px, auto) 1fr auto', gap: '4px 8px', alignItems: 'center' },
  sizeRow: { display: 'grid', gridTemplateColumns: 'minmax(90px, auto) 84px 1fr', gap: '4px 8px', alignItems: 'center' },
  sample: { overflow: 'hidden', whiteSpace: 'nowrap', textOverflow: 'ellipsis', lineHeight: 1.2, color: tokens.colorNeutralForeground1 },
  chips: { display: 'flex', flexWrap: 'wrap', gap: '6px', alignItems: 'center' },
  chip: { display: 'grid', gap: '3px', padding: '4px', border: `1px solid ${tokens.colorNeutralStroke2}`, borderRadius: '6px' },
  bar2: { height: '4px', background: tokens.colorBrandBackground, borderRadius: '2px', maxWidth: '100%' },
  radiusBox: { width: '44px', height: '26px', border: `2px solid ${tokens.colorBrandStroke1}`, background: tokens.colorNeutralBackground3 },
  muted: { color: tokens.colorNeutralForeground3 },
  mono: { fontFamily: tokens.fontFamilyMonospace },
  badges: { display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(230px, 1fr))', gap: '4px 10px' },
  badgeRow: { display: 'flex', alignItems: 'center', gap: '6px', minWidth: 0, fontSize: tokens.fontSizeBase200 },
  aa: { width: '30px', height: '22px', display: 'grid', placeItems: 'center', borderRadius: '4px', fontWeight: 700, fontSize: '12px', flexShrink: 0, border: `1px solid ${tokens.colorNeutralStroke2}` },
  frame: { width: '100%', border: `1px solid ${tokens.colorNeutralStroke2}`, borderRadius: '6px', display: 'block', background: '#fff' },
  file: { display: 'grid', gap: '2px', borderTop: `1px solid ${tokens.colorNeutralStroke2}`, paddingTop: '6px' },
  finding: { display: 'grid', gap: '2px', padding: '4px 6px', borderRadius: '4px', ':hover': { background: tokens.colorSubtleBackgroundHover } },
  findMeta: { display: 'flex', flexWrap: 'wrap', gap: '6px', alignItems: 'center', fontSize: tokens.fontSizeBase200 },
  code: { fontFamily: tokens.fontFamilyMonospace, fontSize: tokens.fontSizeBase200, background: tokens.colorNeutralBackground3, borderRadius: '4px', padding: '2px 6px', whiteSpace: 'pre-wrap', wordBreak: 'break-all' },
  dot: { display: 'inline-block', width: '12px', height: '12px', borderRadius: '3px', border: `1px solid ${tokens.colorNeutralStroke1}`, verticalAlign: 'middle' },
});

/** Shorter paths for display: relative to the project when inside it. */
const rel = (p: string, project: string) => (p.startsWith(project + '/') ? p.slice(project.length + 1) : p);
const n = (d: { value?: number | null; displayValue?: string }) => { const v = d.value ?? (d.displayValue !== undefined ? Number(d.displayValue) : NaN); return Number.isFinite(v) ? v : null; };

/** `project`: the session's project folder (the worksheet opens this window only for a session in a project). */
export default function StyleGuideView({ session, project }: { session: SessionView; project: string }) {
  const s = useStyles();

  const [guide, setGuide] = useState<StyleGuide>(() => structuredClone(DEFAULT_GUIDE));
  /** The guide as saved on disk (JSON), null when there is none or it is invalid. */
  const [saved, setSaved] = useState<string | null>(null);
  const [hash, setHash] = useState<string | null>(null);
  const [diskError, setDiskError] = useState<string | null>(null);
  const [paths, setPaths] = useState<Paths | null>(null);
  /** The project folder as the server resolved it (the paths it returns start with this). */
  const [real, setReal] = useState(project);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [busy, setBusy] = useState<'scan' | 'check' | null>(null);
  const [mode, setMode] = useState<Mode>('light');
  const [msg, setMsg] = useState<Say | null>(null);
  const [scanNote, setScanNote] = useState<{ files: number; notes: string[] } | null>(null);
  const [theirs, setTheirs] = useState<{ guide: StyleGuide | null; hash: string | null; error?: string } | null>(null);
  const [check, setCheck] = useState<(CheckResult & { stale: boolean }) | null>(null);
  const [side, setSide] = useState<'sample' | 'check'>('sample');
  const [width, setWidth] = useState(1200);
  const root = useRef<HTMLDivElement>(null);

  // What async work reads: the latest values, whatever React has rendered. `gen` changes with the project.
  const live = useRef({ guide, hash, project, gen: 0, edited: false });
  live.current.guide = guide; live.current.hash = hash; live.current.project = project;

  const say = useCallback((intent: Say['intent'], text: string) => setMsg({ intent, text }), []);
  // Info and success notes clear themselves; warnings and errors stay until dismissed.
  useEffect(() => {
    if (!msg || msg.intent === 'error' || msg.intent === 'warning') return;
    const t = setTimeout(() => setMsg(null), 10_000);
    return () => clearTimeout(t);
  }, [msg]);

  // Side by side or stacked, by this window's own width.
  useLayoutEffect(() => {
    const el = root.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(([e]) => setWidth(e.contentRect.width));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  // The project's saved guide (or the default when there is none).
  useEffect(() => {
    const gen = ++live.current.gen;
    // Nothing of the previous project stays (a failed load must not show its guide as this one's), and a save
    // still in flight for it can't leave this one stuck in "Saving…".
    setLoading(true); setSaving(false); setMsg(null); setTheirs(null); setScanNote(null); setCheck(null); setSide('sample');
    setGuide(structuredClone(DEFAULT_GUIDE)); setSaved(null); setHash(null); setPaths(null); setReal(project); setDiskError(null);
    live.current.hash = null; live.current.edited = false;
    api<StyleGet>(`/api/style?project=${enc(project)}`).then((r) => {
      if (live.current.gen !== gen) return;
      const stored = takeDraft(project);
      const draft = stored && JSON.stringify(stored.guide) !== JSON.stringify(r.guide ?? DEFAULT_GUIDE) ? stored : null;
      setGuide(structuredClone(draft?.guide ?? r.guide ?? DEFAULT_GUIDE));
      setSaved(r.guide ? JSON.stringify(r.guide) : null);
      // A draft made before the file changed saves against the hash it was based on, so Save asks Keep mine / Load theirs.
      setHash(draft ? draft.base : r.hash); setPaths(r.paths); setReal(r.project); setDiskError(r.guide ? null : r.error ?? (r.hash ? 'The saved file could not be read.' : null));
      if (draft) say(draft.base === r.hash ? 'info' : 'warning', draft.base === r.hash ? 'Your unsaved changes are back in the form. Press Save to keep them.'
        : 'Your unsaved changes are back in the form, but the saved guide also changed since. Save will ask Keep mine or Load theirs.');
    }).catch((e) => { if (live.current.gen === gen) say('error', `Could not load the style guide: ${(e as Error).message}`); })
      .finally(() => { if (live.current.gen === gen) setLoading(false); });
    // Leaving this project (another project, or the window closes) with unsaved edits: keep them for next time.
    return () => { if (live.current.edited) keepDraft(project, { guide: live.current.guide, base: live.current.hash }); };
  }, [project, say]);

  // Reloading or closing the page with unsaved edits asks first.
  useEffect(() => {
    const leave = (e: BeforeUnloadEvent) => { if (live.current.edited) e.preventDefault(); };
    window.addEventListener('beforeunload', leave);
    return () => window.removeEventListener('beforeunload', leave);
  }, []);

  const problems = useMemo(() => fieldProblems(guide), [guide]);
  const firstProblem = useMemo(() => { const v = validateGuide(guide); return 'error' in v ? v.error : null; }, [guide]);
  const json = useMemo(() => JSON.stringify(guide), [guide]);
  const dirty = saved === null || json !== saved;
  const status = loading ? 'Loading…' : saving ? 'Saving…' : diskError && saved === null ? 'Invalid file on disk' : hash === null ? 'Not saved yet' : dirty ? 'Unsaved changes' : 'Saved';
  const canSave = !loading && !saving && !firstProblem && (dirty || saved === null);
  /** The form differs from what is saved (or, with nothing saved, from the default): something would be lost. */
  const edited = !loading && json !== (saved ?? DEFAULT_JSON);
  live.current.edited = edited;

  const save = useCallback(async (base: string | null = live.current.hash) => {
    const sent = live.current.guide, gen = live.current.gen, proj = live.current.project;
    const v = validateGuide(sent);
    if ('error' in v) { say('error', v.error); return; }
    setSaving(true);
    try {
      const r = await api<{ hash: string; paths: Paths }>('/api/style', { method: 'PUT', body: { project: proj, guide: v.guide, baseHash: base } });
      if (live.current.gen !== gen) return;
      setHash(r.hash); setPaths(r.paths); setSaved(JSON.stringify(v.guide)); setDiskError(null); setTheirs(null); setScanNote(null);
      if (live.current.guide === sent) setGuide(v.guide); // tidy (#abc → #aabbcc, spacing sorted) unless he kept typing
      setCheck((c) => (c ? { ...c, stale: true } : c)); // not a captured copy: a Check that finished meanwhile stays
      say('success', 'Saved. CodeWorks sessions in this project now get docs/STYLE.md automatically.');
    } catch (e) {
      if (live.current.gen !== gen) return;
      if (e instanceof ApiError && e.status === 409) {
        // Changed on disk since it was loaded (Claude, or another Style guide window): keep both until the owner picks.
        const cur = await api<StyleGet>(`/api/style?project=${enc(proj)}`).catch(() => null);
        if (live.current.gen === gen) setTheirs(cur ? { guide: cur.guide, hash: cur.hash, error: cur.error } : { guide: null, hash: null });
      } else say('error', `Not saved: ${(e as Error).message}`);
    } finally { if (live.current.gen === gen) setSaving(false); }
  }, [say]);

  const keepMine = () => { const h = theirs?.hash ?? null; setTheirs(null); setHash(h); live.current.hash = h; void save(h); };
  const loadTheirs = () => {
    if (!theirs?.guide) return;
    setGuide(structuredClone(theirs.guide)); setSaved(JSON.stringify(theirs.guide)); setHash(theirs.hash); setDiskError(null); setTheirs(null);
  };

  const scan = async () => {
    if (edited && !window.confirm('Scan replaces what is in the form with its suggestion. Your unsaved changes will be lost. Scan anyway?')) return;
    const gen = live.current.gen;
    setBusy('scan');
    try {
      const r = await api<{ suggestion: StyleGuide; files: number; colors: number; notes: string[] }>('/api/style/scan', { body: { project } });
      if (live.current.gen !== gen) return;
      setGuide(structuredClone(r.suggestion)); setScanNote({ files: r.files, notes: r.notes }); setSide('sample');
    } catch (e) { if (live.current.gen === gen) say('error', `Scan failed: ${(e as Error).message}`); } finally { setBusy(null); }
  };

  const runCheck = async () => {
    const gen = live.current.gen;
    setBusy('check');
    try {
      const r = await api<CheckResult>('/api/style/check', { body: { project } });
      if (live.current.gen !== gen) return;
      setCheck({ ...r, stale: dirty }); setSide('check');
    } catch (e) {
      if (live.current.gen !== gen) return;
      say(e instanceof ApiError && e.status === 404 ? 'warning' : 'error', e instanceof ApiError && e.status === 404
        ? 'Save a style guide first: Check compares the project against the saved guide.' : `Check failed: ${(e as Error).message}`);
    } finally { setBusy(null); }
  };

  const send = async () => {
    if (!check?.findings.length) return;
    if (session.status === 'needs_input') { say('warning', 'Claude is waiting for your answer in this session. Answer it first, then send this.'); return; }
    try {
      const where = await putInMessageBox(session, buildCheckPrompt(check));
      say('success', where === 'conversation' ? 'The list is in your message box (Conversation window). Add anything and press Send.'
        : where === 'other-tab' ? "The list is in this session's message box: switch to its tab and press Send."
        : "The list was typed into Claude's input line in the terminal (not sent). Press Enter there to send.");
    } catch (e) { say('error', (e as Error).message); }
  };

  const reset = () => { setGuide(structuredClone(DEFAULT_GUIDE)); setScanNote(null); say('info', 'Back to the default guide. Nothing is saved until you press Save.'); };

  // Ctrl+S saves after the next render, so a number still being typed in a SpinButton (it only reports its value on
  // blur or Enter) is committed and included first.
  const [saveAsk, setSaveAsk] = useState(0);
  const saveDone = useRef(0);
  useEffect(() => {
    if (saveAsk === saveDone.current) return;
    saveDone.current = saveAsk;
    if (canSave) void save();
  }, [saveAsk, canSave, save]);
  const onKey = (e: React.KeyboardEvent) => {
    if ((e.ctrlKey || e.metaKey) && !e.altKey && e.key.toLowerCase() === 's') {
      e.preventDefault();
      const t = e.target;
      if (t instanceof HTMLInputElement && t.getAttribute('role') === 'spinbutton') { t.blur(); t.focus(); }
      setSaveAsk((x) => x + 1);
    }
  };

  const edit = (fn: (g: StyleGuide) => void) => setGuide((cur) => { const g = structuredClone(cur); fn(g); return g; });

  const wide = width >= WIDE;
  const sampleWidth = wide ? width * 0.55 - 30 : width - 30;
  const editor = <Editor guide={guide} problems={problems} mode={mode} setMode={setMode} edit={edit} />;
  const right = (
    <SidePane guide={guide} mode={mode} setMode={setMode} side={side} setSide={setSide} check={check} sampleWidth={sampleWidth}
      busy={busy} onCheck={() => void runCheck()} onSend={() => void send()} />
  );
  const where = paths && hash !== null ? (
    <Text size={200} className={s.muted} data-testid="style-where">
      Saved in {rel(paths.json, real)}. Claude reads {rel(paths.md, real)} (made from it), and {rel(paths.rules, real)} points any Claude Code
      session working on UI files to it. CodeWorks sessions in this project get STYLE.md automatically.
    </Text>
  ) : null;

  return (
    <div ref={root} className={s.root} onKeyDown={onKey} data-testid="style-guide">
      <div className={s.bar}>
        <Tooltip content="Suggest a guide from the colours, fonts and sizes this project's styles already use. It replaces what is in the form (nothing is saved)" relationship="description">
          <Button size="small" icon={busy === 'scan' ? <Spinner size="extra-tiny" /> : <Wand20Regular />} disabled={!!busy || loading} onClick={() => void scan()} data-testid="style-scan">Scan</Button>
        </Tooltip>
        <Tooltip content="List the places in this project that use colours, fonts, sizes, spacing or corners not in the saved guide" relationship="description">
          <Button size="small" icon={busy === 'check' ? <Spinner size="extra-tiny" /> : <DocumentSearch20Regular />} disabled={!!busy || loading} onClick={() => void runCheck()} data-testid="style-check">Check</Button>
        </Tooltip>
        <Tooltip content="Put the default guide in the form (nothing is saved)" relationship="description">
          <Button size="small" appearance="subtle" icon={<ArrowReset20Regular />} disabled={loading} onClick={reset} data-testid="style-reset">Reset to default</Button>
        </Tooltip>
        <span style={{ flex: 1 }} />
        {Object.keys(problems).length > 0 && <Text size={200} style={{ color: tokens.colorPaletteRedForeground1 }}>{Object.keys(problems).length} field{Object.keys(problems).length === 1 ? ' needs' : 's need'} fixing</Text>}
        <Text size={200} role="status" data-testid="style-status" style={{ color: status === 'Invalid file on disk' ? tokens.colorPaletteRedForeground1 : tokens.colorNeutralForeground3 }}>{status}</Text>
        <Tooltip content={firstProblem ?? 'Save the guide to docs/ (Ctrl+S)'} relationship="description">
          <Button size="small" appearance="primary" icon={<Save20Regular />} disabled={!canSave} onClick={() => void save()} data-testid="style-save">Save</Button>
        </Tooltip>
      </div>
      <div>
        {theirs && (
          <MessageBar intent="warning" data-testid="style-conflict">
            <MessageBarBody>
              {theirs.guide ? 'The style guide changed on disk since it was loaded here (Claude or another window may have saved it).'
                : theirs.hash ? 'The style guide file on disk changed and is not valid now. Keep mine replaces it.'
                : 'The style guide file was deleted on disk. Keep mine saves it again.'}
            </MessageBarBody>
            <MessageBarActions>
              <Button size="small" onClick={keepMine}>Keep mine</Button>
              <Button size="small" onClick={loadTheirs} disabled={!theirs.guide}>Load theirs</Button>
            </MessageBarActions>
          </MessageBar>
        )}
        {diskError && saved === null && !theirs && (
          <MessageBar intent="error" data-testid="style-invalid">
            <MessageBarBody>The saved style guide can't be used: {diskError}. The form shows the default; Save replaces the file.</MessageBarBody>
          </MessageBar>
        )}
        {scanNote && (
          <MessageBar intent="info" data-testid="style-scan-note">
            <MessageBarBody>
              Suggested from {scanNote.files} file{scanNote.files === 1 ? '' : 's'} in the project: review and press Save.
              {scanNote.notes.map((t, i) => <div key={i}>{t}</div>)}
            </MessageBarBody>
            <MessageBarActions><Button size="small" appearance="transparent" onClick={() => setScanNote(null)}>Dismiss</Button></MessageBarActions>
          </MessageBar>
        )}
        {msg && (
          <MessageBar intent={msg.intent} data-testid="style-message">
            <MessageBarBody>{msg.text}</MessageBarBody>
            <MessageBarActions><Button size="small" appearance="transparent" onClick={() => setMsg(null)}>Dismiss</Button></MessageBarActions>
          </MessageBar>
        )}
      </div>
      {wide ? (
        <div style={{ display: 'grid', gridTemplateColumns: 'minmax(360px, 45fr) minmax(340px, 55fr)', minHeight: 0 }}>
          <div className={s.pane} style={{ borderRight: `1px solid ${tokens.colorNeutralStroke2}` }}>{editor}{where}</div>
          <div className={s.pane}>{right}</div>
        </div>
      ) : (
        <div className={s.pane}>{editor}{where}<div style={{ borderTop: `1px solid ${tokens.colorNeutralStroke2}`, paddingTop: 10 }}>{right}</div></div>
      )}
    </div>
  );
}

/* ---------------- the form ---------------- */

function Editor({ guide, problems, mode, setMode, edit }: {
  guide: StyleGuide; problems: Record<string, string>; mode: Mode; setMode(m: Mode): void; edit(fn: (g: StyleGuide) => void): void;
}) {
  const s = useStyles();
  const pal = guide.colors[mode];
  return <>
    <section className={s.section} aria-label="Colours">
      <div className={s.head}>
        <Text weight="semibold">Colours</Text>
        <TabList size="small" selectedValue={mode} onTabSelect={(_, d) => setMode(d.value as Mode)}>
          <Tab value="light" data-testid="style-mode-light">Light</Tab>
          <Tab value="dark" data-testid="style-mode-dark">Dark</Tab>
        </TabList>
      </div>
      {COLOR_KEYS.map((k) => {
        const bad = problems[`color.${mode}.${k}`];
        const label = `${COLOR_LABELS[k]} (${mode})`;
        return (
          <div key={k} className={s.colorRow}>
            <Text size={300}>{COLOR_LABELS[k]}</Text>
            <input type="color" className={s.swatch} aria-label={`${label}: pick a colour`} value={normHex(pal[k]) ?? '#000000'}
              onChange={(e) => { const v = e.target.value.toLowerCase(); edit((g) => { g.colors[mode][k] = v; }); }} />
            <Input size="small" value={pal[k]} aria-label={`${label}: hex`} aria-invalid={!!bad} data-testid={`style-hex-${mode}-${k}`}
              style={{ minWidth: 0, ...(bad ? { borderColor: tokens.colorPaletteRedBorder2 } : {}) }} input={{ style: { fontFamily: tokens.fontFamilyMonospace } }}
              onChange={(_, d) => edit((g) => { g.colors[mode][k] = d.value; })}
              onBlur={() => { const h = normHex(pal[k]); if (h && h !== pal[k]) edit((g) => { g.colors[mode][k] = h; }); }} />
            {bad && <span className={s.problem} role="alert">{label}: {bad}</span>}
          </div>
        );
      })}
    </section>

    <section className={s.section} aria-label="Fonts">
      <Text weight="semibold">Fonts</Text>
      {(['body', 'heading', 'mono'] as const).map((k) => {
        const bad = problems[`font.${k}`];
        return (
          <div key={k} className={s.fontRow}>
            <Text size={300}>{FONT_LABELS[k]}</Text>
            <Input size="small" value={guide.fonts[k]} aria-label={`${FONT_LABELS[k]} font`} aria-invalid={!!bad} data-testid={`style-font-${k}`} style={{ minWidth: 0 }}
              input={{ style: { fontFamily: cleanFont(guide.fonts[k]) ?? undefined } }} onChange={(_, d) => edit((g) => { g.fonts[k] = d.value; })} />
            <Menu positioning="below-end">
              <MenuTrigger disableButtonEnhancement>
                <Button size="small" appearance="subtle" icon={<ChevronDown16Regular />} aria-label={`Pick a common ${FONT_LABELS[k].toLowerCase()} font`} />
              </MenuTrigger>
              <MenuPopover><MenuList>
                {FONT_STACKS.map((f) => <MenuItem key={f.label} onClick={() => edit((g) => { g.fonts[k] = f.stack; })}><span style={{ fontFamily: f.stack }}>{f.label}</span></MenuItem>)}
              </MenuList></MenuPopover>
            </Menu>
            {bad && <span className={s.problem} role="alert">{FONT_LABELS[k]} font: {bad}</span>}
          </div>
        );
      })}
    </section>

    <section className={s.section} aria-label="Text sizes">
      <Text weight="semibold">Text sizes (px)</Text>
      {SIZE_KEYS.map((k) => {
        const bad = problems[`size.${k}`];
        const font = cleanFont(k === 'xl' || k === 'xxl' ? guide.fonts.heading : guide.fonts.body) ?? undefined;
        return (
          <div key={k} className={s.sizeRow}>
            <Text size={300}>{SIZE_LABELS[k]}</Text>
            <SpinButton size="small" min={8} max={96} step={1} value={guide.sizes[k]} aria-label={`${SIZE_LABELS[k]} size in px`} data-testid={`style-size-${k}`}
              onChange={(_, d) => { const v = n(d); if (v !== null) edit((g) => { g.sizes[k] = v; }); }} />
            <span className={s.sample} style={{ fontSize: Math.max(8, Math.min(96, guide.sizes[k] || 16)), fontFamily: font, fontWeight: k === 'xl' || k === 'xxl' ? 600 : 400 }}>{SAMPLE_WORD}</span>
            {bad && <span className={s.problem} role="alert">{SIZE_LABELS[k]}: {bad}</span>}
          </div>
        );
      })}
      <div className={s.sizeRow}>
        <Text size={300}>Line height</Text>
        <SpinButton size="small" min={1} max={2.5} step={0.05} precision={2} value={guide.lineHeight} aria-label="Body line height" data-testid="style-line-height"
          onChange={(_, d) => { const v = n(d); if (v !== null) edit((g) => { g.lineHeight = Math.round(v * 100) / 100; }); }} />
        <Text size={200} className={s.muted}>times the text size</Text>
        {problems.lineHeight && <span className={s.problem} role="alert">Line height: {problems.lineHeight}</span>}
      </div>
    </section>

    <section className={s.section} aria-label="Spacing">
      <div className={s.head}>
        <Text weight="semibold">Spacing steps (px)</Text>
        <Text size={200} className={s.muted}>margins, padding and gaps use only these</Text>
      </div>
      <div className={s.chips}>
        {guide.spacing.map((v, i) => (
          <div key={i} className={s.chip}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 2 }}>
              <SpinButton size="small" min={0} max={256} step={1} value={v} aria-label={`Spacing step ${i + 1} in px`} style={{ width: 74 }}
                onChange={(_, d) => { const x = n(d); if (x !== null) edit((g) => { g.spacing[i] = x; }); }} />
              <Tooltip content="Remove this step" relationship="label">
                <Button size="small" appearance="subtle" icon={<Dismiss16Regular />} disabled={guide.spacing.length <= 2} onClick={() => edit((g) => { g.spacing.splice(i, 1); })} />
              </Tooltip>
            </div>
            <div className={s.bar2} style={{ width: Math.max(1, Math.min(v, 96)) }} title={`${v}px`} />
          </div>
        ))}
        <Button size="small" icon={<Add16Regular />} disabled={guide.spacing.length >= 12}
          onClick={() => edit((g) => { const last = g.spacing[g.spacing.length - 1] ?? 8; g.spacing.push(Math.min(256, Math.round(last * 1.5) || 4)); })}>Add step</Button>
      </div>
      {problems.spacing && <Text size={200} role="alert" style={{ color: tokens.colorPaletteRedForeground1 }}>Spacing: {problems.spacing}</Text>}
    </section>

    <section className={s.section} aria-label="Corner radius">
      <Text weight="semibold">Corner radius (px)</Text>
      {RADIUS_KEYS.map((k) => (
        <div key={k} className={s.sizeRow}>
          <Text size={300}>{RADIUS_LABELS[k]}</Text>
          <SpinButton size="small" min={0} max={999} step={1} value={guide.radius[k]} aria-label={`Corner radius ${k} in px`} data-testid={`style-radius-${k}`}
            onChange={(_, d) => { const v = n(d); if (v !== null) edit((g) => { g.radius[k] = v; }); }} />
          <span className={s.radiusBox} style={{ borderRadius: Math.max(0, Math.min(999, guide.radius[k] || 0)) }} />
          {problems[`radius.${k}`] && <span className={s.problem} role="alert">Corner radius {k}: {problems[`radius.${k}`]}</span>}
        </div>
      ))}
    </section>
  </>;
}

/* ---------------- sample sheet, contrast and Check results ---------------- */

function SidePane({ guide, mode, setMode, side, setSide, check, sampleWidth, busy, onCheck, onSend }: {
  guide: StyleGuide; mode: Mode; setMode(m: Mode): void; side: 'sample' | 'check'; setSide(v: 'sample' | 'check'): void;
  check: (CheckResult & { stale: boolean }) | null; sampleWidth: number; busy: 'scan' | 'check' | null; onCheck(): void; onSend(): void;
}) {
  const s = useStyles();
  const sg = useMemo(() => safeGuide(guide), [guide]);
  const report = useMemo(() => contrastReport(guide.colors[mode]), [guide, mode]);
  // The iframe reloads on each change, so changes are gathered for a moment first.
  const [doc, setDoc] = useState(() => sampleDoc(sg, mode));
  useEffect(() => { const t = setTimeout(() => setDoc(sampleDoc(sg, mode)), 150); return () => clearTimeout(t); }, [sg, mode]);
  const total = check ? Math.max(check.findings.length, Object.values(check.counts).reduce((a, b) => a + b, 0)) : 0;
  const groups = useMemo(() => (check ? groupByFile(check.findings) : []), [check]);

  return (
    <div style={{ display: 'grid', gap: 10, alignContent: 'start', minWidth: 0 }}>
      <TabList size="small" selectedValue={side} onTabSelect={(_, d) => setSide(d.value as 'sample' | 'check')}>
        <Tab value="sample">Sample</Tab>
        <Tab value="check" data-testid="style-tab-check">Check results{check ? ` (${total})` : ''}</Tab>
      </TabList>
      {side === 'sample' ? <>
        <div className={s.head}>
          <Text size={200} className={s.muted}>Showing</Text>
          <TabList size="small" selectedValue={mode} onTabSelect={(_, d) => setMode(d.value as Mode)} aria-label="Sample mode">
            <Tab value="light" data-testid="style-sample-light">Light</Tab>
            <Tab value="dark" data-testid="style-sample-dark">Dark</Tab>
          </TabList>
        </div>
        <section className={s.section} aria-label="Contrast">
          <Text size={200} weight="semibold">Contrast ({mode}): WCAG AA needs 4.5:1 for text</Text>
          <div className={s.badges}>
            {report.map((r) => (
              <div key={r.id} className={s.badgeRow}>
                <span className={s.aa} style={{ color: normHex(r.fg) ?? undefined, background: normHex(r.bg) ?? undefined }} aria-hidden>Aa</span>
                <span style={{ flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }} title={r.label}>{r.label}</span>
                <Badge size="medium" appearance="tint" color={r.ratio === null ? 'subtle' : r.pass ? 'success' : 'danger'} data-testid={`style-contrast-${r.id}`}>
                  {r.ratio === null ? 'not a colour yet' : `${r.ratio.toFixed(2)}:1 ${r.pass ? 'AA pass' : 'fail'}`}
                </Badge>
              </div>
            ))}
          </div>
        </section>
        <iframe title={`Sample sheet (${mode})`} sandbox="" srcDoc={doc} className={s.frame} data-testid="style-sample"
          style={{ height: sampleHeight(sg, Math.max(280, sampleWidth)), background: sg.colors[mode].bg }} />
      </> : (
        <div style={{ display: 'grid', gap: 8 }}>
          {!check ? <Text size={200} className={s.muted}>Press Check to list the places in this project that don't follow the saved guide.</Text> : <>
            <div className={s.head}>
              <Text weight="semibold">{total} place{total === 1 ? '' : 's'} in {groups.length} file{groups.length === 1 ? '' : 's'}</Text>
              <Text size={200} className={s.muted}>({check.files} UI files looked at)</Text>
              {(Object.keys(KIND_LABEL) as Array<keyof typeof KIND_LABEL>).filter((k) => check.counts[k]).map((k) => (
                <Badge key={k} appearance="outline" data-testid={`style-count-${k}`}>{KIND_LABEL[k]} {check.counts[k]}</Badge>
              ))}
              <span style={{ flex: 1 }} />
              <Button size="small" onClick={onCheck} disabled={!!busy}>Check again</Button>
              <Tooltip content="Put this list in your message box with instructions for Claude (at most 60 places at a time)" relationship="description">
                <Button size="small" appearance="primary" icon={<Send20Regular />} disabled={!check.findings.length} onClick={onSend} data-testid="style-send">Send to Claude</Button>
              </Tooltip>
            </div>
            {check.stale && <Text size={200} style={{ color: tokens.colorPaletteMarigoldForeground2 }}>Check used the saved guide, not the changes in the form: save, then Check again.</Text>}
            {check.truncated && <Text size={200} className={s.muted}>Showing the first {check.findings.length} of {total}.</Text>}
            <div data-testid="style-findings" style={{ display: 'grid', gap: 8 }}>
              {!check.findings.length && <Text size={200} className={s.muted}>Nothing found: the project's UI files use only the guide's values (or are marked style-guide-ignore).</Text>}
              {groups.map(([file, list]) => (
                <div key={file} className={s.file}>
                  <Text size={200} weight="semibold" className={s.mono} style={{ wordBreak: 'break-all' }}>{file} <span className={s.muted}>({list.length})</span></Text>
                  {list.map((f, i) => (
                    <div key={i} className={s.finding} data-testid="style-finding">
                      <div className={s.findMeta}>
                        <span className={s.muted}>line {f.line}</span>
                        <Badge size="small" appearance="tint" color="informative">{KIND_LABEL[f.kind] ?? f.kind}</Badge>
                        {f.kind === 'color' && normHex(f.value.slice(0, 7)) && <span className={s.dot} style={{ background: normHex(f.value.slice(0, 7))! }} aria-hidden />}
                        <span className={s.mono}>{f.value}</span>
                        {f.suggest && <>
                          <span className={s.muted}>→</span>
                          {f.kind === 'color' && normHex(f.suggest) && <span className={s.dot} style={{ background: f.suggest }} aria-hidden />}
                          <span className={s.mono}>{f.suggest}</span>
                        </>}
                      </div>
                      <div className={s.code}>{f.text}</div>
                    </div>
                  ))}
                </div>
              ))}
            </div>
          </>}
        </div>
      )}
    </div>
  );
}
