import { useEffect, useRef, useState } from 'react';
import {
  Badge, Button, Dialog, DialogActions, DialogBody, DialogContent, DialogSurface, DialogTitle, Dropdown, Field, Input, Link, MessageBar, MessageBarActions,
  MessageBarBody, Option, Spinner, Switch, Text, ToggleButton, makeStyles, shorthands, tokens,
} from '@fluentui/react-components';
import {
  ArrowClockwise16Regular, ArrowDownload20Regular, Camera20Filled, Play20Regular, Record20Regular, RecordStop20Filled, Send20Filled, Stop20Regular, ImageEdit20Regular,
  QrCode20Regular, PlugDisconnected20Regular, Live20Regular, Delete20Regular, Broom20Regular, PhoneCheckmark20Regular, Add20Regular, ArrowLeft20Regular,
} from '@fluentui/react-icons';
import QRCode from 'qrcode';
import { api } from '../../lib/api';
import { PROFILE } from '../../profile';
import { useApp } from '../../store/app';
import type { AndroidDevice, SessionView } from '../../lib/types';
import { putInMessageBox } from './messageBox';
import MarkupEditor from './markup/MarkupEditor';
import { pictureSaved } from './markup/pictures';
import MirrorView, { hasVideoDecoder } from './MirrorView';
import { useStillOn } from './AndroidBadge';
import { RECORD_MAX_SEC, deviceName, flat, fmtClock, pairFormProblem, readDetails, shownDevice, useAndroidShared, type DeviceDetails } from './android';
import {
  BATTERY_TEXT, ROLE_TEXT, asList, fmtBytes, isEmulator, latestApk, permName, updateText, versionText,
  type ActionResult, type AppDetail, type AppListItem, type AppOnDevice, type Avd, type InstallPick, type InstallResult,
} from './androidBuilds';

/**
 * Phone window (Android tools): status on the left, the phone's screen on the right.
 * No phone: pairing over Wireless debugging (QR code or pairing code), or starting an emulator. A phone: what it is, a
 * red "Debugging is ON", a big button that switches Wireless debugging off and disconnects, and the app the Logcat window
 * filters on, with what the phone says about it (version, running, battery, roles, permissions) and installing the
 * drop folder's latest build. An emulator: "Emulator" and a Stop emulator button instead (no "Debugging is ON").
 * Test phone (the spare that stays plugged in by USB): a switch marks a phone or emulator as the test phone (not a phone
 * on Wi-Fi: that is how the daily phone connects). A marked one shows a "Test phone" chip instead of the red "Debugging
 * is ON", a plain turn-off button, and its App section also has Uninstall and Clear app data (the server checks the
 * phone's serial number again on every call; other devices never get these buttons).
 * Which phone it shows is picked per worksheet, shared with the Logcat window and the red badge (see shownDevice); with
 * none picked, an open window keeps the phone it shows.
 * "Add a phone or emulator" brings back pairing and the emulators while a phone is shown; a phone that connects meanwhile
 * is shown at once, an emulator only when it was started there.
 * Right: the latest screenshot or recording, saved in the project's uploads, and Send to Claude; or, with Live on, the
 * phone's screen live (MirrorView), to tap, swipe, scroll and type on.
 */

const useStyles = makeStyles({
  wrap: { display: 'grid', gridTemplateColumns: 'minmax(280px, 2fr) 3fr', height: '100%', minHeight: 0 },
  left: { overflowY: 'auto', padding: '12px 14px', display: 'grid', gap: '12px', alignContent: 'start', borderRight: `1px solid ${tokens.colorNeutralStroke2}` },
  right: { display: 'grid', gridTemplateRows: 'auto auto 1fr', minHeight: 0 },
  bar: { display: 'flex', gap: '8px', alignItems: 'center', flexWrap: 'wrap', padding: '6px 10px', borderBottom: `1px solid ${tokens.colorNeutralStroke2}` },
  stage: { minHeight: 0, display: 'grid', placeItems: 'center', padding: '10px', background: tokens.colorNeutralBackground3, overflow: 'hidden' },
  media: { maxWidth: '100%', maxHeight: '100%', objectFit: 'contain', borderRadius: '8px', boxShadow: tokens.shadow8 },
  box: { display: 'grid', gap: '8px', padding: '10px 12px', borderRadius: '8px', border: `1px solid ${tokens.colorNeutralStroke2}`, background: tokens.colorNeutralBackground2 },
  kv: { display: 'grid', gridTemplateColumns: 'auto 1fr', gap: '4px 12px', fontSize: tokens.fontSizeBase200 },
  muted: { color: tokens.colorNeutralForeground3 },
  on: { color: '#dc2626', fontWeight: 700 },
  steps: { margin: 0, paddingLeft: '20px', display: 'grid', gap: '2px', fontSize: tokens.fontSizeBase200 },
  row: { display: 'flex', gap: '8px', flexWrap: 'wrap', alignItems: 'end' },
  // Uninstall and Clear app data: red text and border, also while hovered or pressed (Fluent's own hover colours would
  // win otherwise). Only on an enabled button, so a disabled one looks like its disabled neighbours.
  danger: {
    color: tokens.colorPaletteRedForeground1, ...shorthands.borderColor(tokens.colorPaletteRedBorder2),
    ':hover': { color: tokens.colorPaletteRedForeground1, ...shorthands.borderColor(tokens.colorPaletteRedBorder2) },
    ':hover:active,:active:focus-visible': { color: tokens.colorPaletteRedForeground1, ...shorthands.borderColor(tokens.colorPaletteRedBorder2) },
  },
});

/** A destructive button's confirm (Uninstall, Clear app data): red, like Turn off debugging. */
const DANGER_GO = { background: '#dc2626', border: 'none', color: '#fff' } as const;

interface Saved { path: string; name: string; bytes: number }
interface Shown extends Saved { kind: 'png' | 'mp4' }
type Note = { intent: 'success' | 'error' | 'warning' | 'info'; text: string } | null;

const mediaUrl = (sessionId: string, name: string) => `/api/android/media?session=${encodeURIComponent(sessionId)}&name=${encodeURIComponent(name)}`;
const devUrl = (serial: string, rest = '') => `/api/android/devices/${encodeURIComponent(serial)}${rest}`;

export default function PhoneView({ session }: { session: SessionView }) {
  const s = useStyles();
  const devices = useApp((a) => a.android?.devices) ?? [];
  // The phone shown: the one picked (here, in the Logcat window or by the red badge), else the one this window already
  // shows (it doesn't jump when the daily phone connects), else the daily phone the badge names, else the first one that
  // is connected, else the first one adb sees.
  const picked = useAndroidShared((x) => x.serial[session.id] ?? '');
  const setPicked = useAndroidShared((x) => x.setSerial);
  const shownSerial = useRef('');
  const dev = shownDevice(devices, picked, shownSerial.current);
  shownSerial.current = dev?.serial ?? '';
  // What disconnecting said: kept here, because the phone leaves the list (and its status panel goes) before the answer comes.
  const [note, setNote] = useState<Note>(null);
  useEffect(() => { if (dev) setNote(null); }, [dev?.serial]); // a phone (re)connected: the old answer is stale
  // Debugging that couldn't be switched off stays up (with the badge) until the owner says it's off: the phone has left
  // the list, so nothing else would show that it is still on.
  const still = useStillOn((x) => x.still);
  const setStill = useStillOn((x) => x.set);
  // "Add a phone or emulator": pairing and the emulators, also while a phone is shown (the test phone stays plugged in,
  // so without this the window would never get back to them). Holds the serials listed when it was opened. A phone that
  // connects meanwhile (plugged in by USB, or on Wi-Fi: paired here, or paired before and back by itself) is shown at
  // once; an emulator only when it was started here. App sessions start emulators of their own for their tests: those
  // only join the Phone dropdown, and the panel (a QR code, a half-typed pairing code) and the pick stay as they are.
  const [adding, setAdding] = useState<Set<string> | null>(null);
  const [started, setStarted] = useState<string[]>([]); // emulators started here since Add was opened (their serials)
  useEffect(() => {
    if (!adding) return;
    const fresh = devices.find((d) => !adding.has(d.serial) && (!isEmulator(d.serial) || started.includes(d.serial)));
    if (fresh) { setPicked(session.id, fresh.serial); setAdding(null); }
  }, [devices, adding, started]); // started too: adb can list the emulator before Start answers
  // The red badge's click shows its phone, also while adding (see showPhone): a pick alone doesn't close the panel.
  const showTick = useAndroidShared((x) => x.show[session.id] ?? 0);
  useEffect(() => { setAdding(null); }, [showTick]);
  return (
    <div className={s.wrap} data-testid="phone-view">
      <div className={s.left}>
        {still && (
          <MessageBar intent="error" layout="multiline" data-testid="phone-still-on">
            <MessageBarBody><b>Wireless debugging is still ON on {still.name}: switch it off on the phone</b> (Settings › System › Developer options › Wireless debugging).{still.text ? ` ${still.text}` : ''}</MessageBarBody>
            <MessageBarActions><Button size="small" onClick={() => setStill(null)} data-testid="still-on-done">It's off now</Button></MessageBarActions>
          </MessageBar>
        )}
        {note && <MessageBar intent={note.intent} data-testid="phone-note"><MessageBarBody>{note.text}</MessageBarBody></MessageBar>}
        {dev && !adding
          ? <DeviceStatus session={session} dev={dev} devices={devices} onPick={(serial) => setPicked(session.id, serial)} onNote={setNote}
            onAdd={() => { setAdding(new Set(devices.map((d) => d.serial))); setStarted([]); }} />
          : <Pairing onBack={dev ? () => setAdding(null) : undefined} onStarted={(serial) => setStarted((x) => [...x, serial])} />}
      </div>
      <Screen session={session} dev={dev && dev.state === 'device' ? dev : null} />
    </div>
  );
}

/* ---------------- no phone: pairing ---------------- */

interface AdbInfo { adb: { path: string; ok: boolean; version?: string }; mdns: boolean }
interface QrState { state: 'waiting' | 'pairing' | 'connected' | 'failed' | 'expired'; message?: string; serial?: string }

/**
 * Pairing and the emulators: the whole window with no phone, or "Add a phone or emulator" (with Back) next to one.
 * onStarted gets the serial of each emulator started here.
 */
function Pairing({ onBack, onStarted }: { onBack?: () => void; onStarted?: (serial: string) => void }) {
  const s = useStyles();
  const [info, setInfo] = useState<AdbInfo | null>(null);
  const [infoErr, setInfoErr] = useState('');
  useEffect(() => { void api<AdbInfo>('/api/android').then(setInfo).catch((e) => setInfoErr((e as Error).message)); }, []);
  return (
    <>
      {onBack && <Button size="small" appearance="subtle" icon={<ArrowLeft20Regular />} onClick={onBack} data-testid="phone-back" style={{ justifySelf: 'start' }}>Back</Button>}
      <Text size={500} weight="semibold">{onBack ? 'Connect another phone' : 'Connect a phone'}</Text>
      <Text size={200} className={s.muted}>
        Turn on Wireless debugging only while you are debugging, and switch it off when you're done. For Wireless debugging,
        the phone has to be on your home Wi-Fi ({PROFILE.lanExample}).
      </Text>
      {/* Next to a phone only, and aimed at the spare: the daily phone isn't invited onto USB. */}
      {onBack && (
        <Text size={200} className={s.muted} data-testid="spare-usb">
          The spare test phone connects by USB instead: turn on USB debugging in its Developer options, plug it in and tap
          Allow on the phone; it then shows up here by itself. Your daily phone stays on Wireless debugging.
        </Text>
      )}
      {infoErr && <MessageBar intent="error"><MessageBarBody>Couldn't check adb: {infoErr}</MessageBarBody></MessageBar>}
      {info && !info.adb.ok && <MessageBar intent="error"><MessageBarBody>adb isn't working ({info.adb.path}).</MessageBarBody></MessageBar>}
      <QrPairing mdns={info?.mdns ?? true} />
      <CodePairing />
      <Emulators onStarted={onStarted} />
    </>
  );
}

/** "Or use an emulator": the AVDs on this box, Start, and a running one's Stop. CodeWorks never stops one on its own. */
function Emulators({ onStarted }: { onStarted?: (serial: string) => void }) {
  const s = useStyles();
  const [avds, setAvds] = useState<Avd[] | null>(null);
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState('');
  const [note, setNote] = useState<Note>(null);
  const load = async () => {
    try { setAvds(asList<Avd>(await api<unknown>('/api/android/emulators'), 'emulators')); setErr(''); }
    catch (e) { setErr((e as Error).message); setAvds([]); }
  };
  useEffect(() => {
    void load();
    const h = setInterval(() => void load(), 5000);
    return () => clearInterval(h);
  }, []);
  const act = async (name: string, what: 'start' | 'stop') => {
    setBusy(name); setNote(null);
    try {
      const r = await api<{ serial?: string; ok?: boolean; output?: string }>(`/api/android/emulators/${encodeURIComponent(name)}/${what}`, { body: {} });
      if (what === 'start' && r.serial) onStarted?.(r.serial);
      setNote(what === 'start'
        ? { intent: 'success', text: `Starting ${name}${r.serial ? ` (${r.serial})` : ''}. It shows here as soon as it is up; the first start takes a minute or two.` }
        : { intent: r.ok === false ? 'warning' : 'success', text: r.ok === false ? `${name} didn't stop${r.output ? `: ${r.output}` : '.'}` : `${name} stopped.` });
    } catch (e) { setNote({ intent: 'error', text: (e as Error).message }); } finally { setBusy(''); void load(); }
  };
  return (
    <div className={s.box} data-testid="emulators">
      <Text weight="semibold">Or use an emulator</Text>
      <Text size={200} className={s.muted}>An emulator is a pretend phone that runs on this computer (no screen of its own: use Screenshot and Record here). It keeps running until you stop it.</Text>
      {err && <Text size={200} style={{ color: tokens.colorPaletteRedForeground1 }}>Couldn't list the emulators: {err}</Text>}
      {avds === null ? <Spinner size="tiny" /> : !avds.length ? <Text size={200} className={s.muted}>There are no emulators set up on this computer.</Text> : (
        <div style={{ display: 'grid', gap: 6 }}>
          {avds.map((a) => (
            <div key={a.name} className={s.row} style={{ alignItems: 'center' }} data-testid={`avd-${a.name}`}>
              <Text weight="semibold">{flat(a.name, 64)}</Text>
              {a.target && <Text size={200} className={s.muted}>{flat(a.target, 80)}</Text>}
              {a.running && <Badge appearance="tint" color="success">running · {a.running}</Badge>}
              <span style={{ flex: 1 }} />
              {a.running
                ? <Button size="small" icon={<Stop20Regular />} disabled={!!busy} onClick={() => void act(a.name, 'stop')}>{busy === a.name ? 'Stopping…' : 'Stop'}</Button>
                : <Button size="small" appearance="primary" icon={<Play20Regular />} disabled={!!busy} onClick={() => void act(a.name, 'start')}>{busy === a.name ? 'Starting…' : 'Start'}</Button>}
            </div>
          ))}
        </div>
      )}
      {note && <MessageBar intent={note.intent} layout="multiline"><MessageBarBody>{note.text}</MessageBarBody></MessageBar>}
    </div>
  );
}

function QrPairing({ mdns }: { mdns: boolean }) {
  const s = useStyles();
  const [qr, setQr] = useState<{ id: string; img: string; expiresAt: number } | null>(null);
  const [st, setSt] = useState<QrState | null>(null);
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const [now, setNow] = useState(Date.now());
  const start = async () => {
    setBusy(true); setErr(''); setSt(null); setQr(null);
    try {
      const r = await api<{ id: string; qr: string; name: string; expiresAt: number }>('/api/android/qr', { body: {} });
      const svg = await QRCode.toString(r.qr, { type: 'svg', margin: 2, errorCorrectionLevel: 'M' });
      setQr({ id: r.id, img: `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`, expiresAt: r.expiresAt });
      setSt({ state: 'waiting' });
    } catch (e) { setErr((e as Error).message); } finally { setBusy(false); }
  };
  // Live state while the server waits for the phone to scan it.
  const live = !!qr && (!st || st.state === 'waiting' || st.state === 'pairing');
  useEffect(() => {
    if (!qr || !live) return;
    let alive = true;
    const h = setInterval(() => {
      setNow(Date.now());
      void api<QrState>(`/api/android/qr/${encodeURIComponent(qr.id)}`).then((r) => { if (alive) setSt(r); }).catch((e) => { if (alive) setSt({ state: 'failed', message: (e as Error).message }); });
    }, 1000);
    return () => { alive = false; clearInterval(h); };
  }, [qr?.id, live]);
  const left = qr ? Math.max(0, Math.round((qr.expiresAt - now) / 1000)) : 0;
  const stateText: Record<QrState['state'], string> = {
    waiting: `Waiting for the phone to scan it${left ? ` (${fmtClock(left)} left)` : ''}…`, pairing: 'The phone scanned it: pairing…',
    connected: 'Paired and connected.', failed: "Pairing didn't work.", expired: 'The code expired. Make a new one to try again.',
  };
  return (
    <div className={s.box} data-testid="qr-pairing">
      <Text weight="semibold">Pair with QR code</Text>
      <ol className={s.steps}>
        <li>Phone: Settings › System › Developer options › Wireless debugging</li>
        <li>Tap "Pair device with QR code" and scan this code</li>
      </ol>
      {!mdns && <Text size={200} style={{ color: tokens.colorPaletteDarkOrangeForeground1 }}>adb can't see phones announcing themselves on the network (mDNS) right now, so the QR code may not work. The pairing code below always does.</Text>}
      {qr && (live || st?.state === 'connected') && <img src={qr.img} alt="QR code for Wireless debugging pairing" data-testid="pair-qr" style={{ width: 220, height: 220, background: '#fff', borderRadius: 8, justifySelf: 'start' }} />}
      {st && <Text size={200} data-testid="qr-state" style={{ color: st.state === 'failed' || st.state === 'expired' ? tokens.colorPaletteRedForeground1 : st.state === 'connected' ? tokens.colorPaletteGreenForeground1 : undefined }}>
        {stateText[st.state] ?? st.state}{st.message ? ` ${st.message}` : ''}
      </Text>}
      {err && <Text size={200} style={{ color: tokens.colorPaletteRedForeground1 }}>{err}</Text>}
      <div><Button icon={<QrCode20Regular />} disabled={busy || live} onClick={() => void start()}>{qr ? 'New QR code' : 'Show QR code'}</Button>{busy && <Spinner size="tiny" style={{ display: 'inline-flex', marginLeft: 8 }} />}</div>
    </div>
  );
}

function CodePairing() {
  const s = useStyles();
  const [f, setF] = useState({ host: '', port: '', code: '', connectPort: '' });
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<Note>(null);
  const problem = pairFormProblem(f);
  const set = (k: keyof typeof f) => (_: unknown, d: { value: string }) => setF((x) => ({ ...x, [k]: d.value }));
  const pair = async () => {
    if (problem) return;
    setBusy(true); setNote(null);
    try {
      const body = { host: f.host.trim(), port: +f.port, code: f.code.trim(), ...(f.connectPort.trim() ? { connectPort: +f.connectPort } : {}) };
      const r = await api<{ ok: boolean; message?: string }>('/api/android/pair', { body });
      setNote({ intent: r.ok ? 'success' : 'error', text: r.message || (r.ok ? 'Paired.' : "Pairing didn't work.") });
    } catch (e) { setNote({ intent: 'error', text: (e as Error).message }); } finally { setBusy(false); }
  };
  const touched = Object.values(f).some((v) => v.trim());
  return (
    <div className={s.box} data-testid="code-pairing">
      <Text weight="semibold">Pair with pairing code</Text>
      <Text size={200} className={s.muted}>Phone: Wireless debugging › "Pair device with pairing code" shows an IP address, a port and a 6-digit code.</Text>
      <div className={s.row}>
        <Field label="IP address" size="small" style={{ flex: '2 1 140px' }}><Input size="small" value={f.host} onChange={set('host')} placeholder={PROFILE.lanExample} aria-label="IP address" /></Field>
        <Field label="Port" size="small" style={{ flex: '1 1 70px' }}><Input size="small" value={f.port} onChange={set('port')} inputMode="numeric" aria-label="Port" /></Field>
        <Field label="Code" size="small" style={{ flex: '1 1 90px' }}><Input size="small" value={f.code} onChange={set('code')} inputMode="numeric" maxLength={6} aria-label="Pairing code" /></Field>
      </div>
      <Field label="Connect port (optional)" hint={'The port on the main Wireless debugging screen ("IP address & port"); it differs from the pairing port.'} size="small">
        <Input size="small" value={f.connectPort} onChange={set('connectPort')} inputMode="numeric" aria-label="Connect port" style={{ maxWidth: 120 }} />
      </Field>
      {touched && problem && <Text size={200} style={{ color: tokens.colorPaletteRedForeground1 }}>{problem}</Text>}
      <div><Button appearance="primary" disabled={busy || !!problem} onClick={() => void pair()}>{busy ? 'Pairing…' : 'Pair'}</Button></div>
      {note && <MessageBar intent={note.intent}><MessageBarBody>{note.text}</MessageBarBody></MessageBar>}
    </div>
  );
}

/* ---------------- a phone: status ---------------- */

const STATE_HINT: Record<string, string> = {
  unauthorized: 'The phone is asking whether to allow debugging from this computer: answer it on the phone.',
  offline: "The phone isn't answering. Check that it is on the Wi-Fi and Wireless debugging is still on.",
  authorizing: 'Waiting for the phone to allow debugging…',
  connecting: 'Connecting…',
};
/** A phone plugged in by USB (the test phone): no Wi-Fi involved. */
const USB_HINT: Record<string, string> = { offline: "The phone isn't answering. Check the USB cable, and that USB debugging is still on." };
const EMULATOR_HINT: Record<string, string> = { offline: 'The emulator is starting. The first start takes a minute or two.' };

function DeviceStatus({ session, dev, devices, onPick, onNote: setNote, onAdd }: {
  session: SessionView; dev: AndroidDevice; devices: AndroidDevice[]; onPick: (serial: string) => void; onNote: (n: Note) => void; onAdd: () => void;
}) {
  const s = useStyles();
  const ready = dev.state === 'device';
  const emu = isEmulator(dev.serial);
  const [details, setDetails] = useState<DeviceDetails | null>(null);
  const [pkgs, setPkgs] = useState<string[] | null>(null);
  // Bumped after an install: the phone's list is read again, so the picker stops saying "not on the phone".
  const [pkgsTick, setPkgsTick] = useState(0);
  // The drop folder's apps (~/android/apps): offered in the picker too, so one not on the phone yet can be installed.
  const [dropApps, setDropApps] = useState<AppListItem[]>([]);
  const [avd, setAvd] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const pkg = useAndroidShared((x) => x.pkg[session.id] ?? '');
  const setPkg = useAndroidShared((x) => x.setPkg);
  useEffect(() => {
    setDetails(null); setPkgs(null);
    if (!ready) return;
    let alive = true;
    void api<unknown>(devUrl(dev.serial)).then((r) => { if (alive) setDetails(readDetails(r)); }).catch(() => undefined);
    return () => { alive = false; };
  }, [dev.serial, ready]);
  // The phone's apps: again after an install too, without blanking the list meanwhile (only a new phone does that, above).
  useEffect(() => {
    if (!ready) return;
    let alive = true;
    void api<{ packages: string[] } | string[]>(devUrl(dev.serial, '/packages')).then((r) => { if (alive) setPkgs(Array.isArray(r) ? r : r.packages ?? []); })
      .catch(() => { if (alive) setPkgs((p) => (pkgsTick && p) || []); }); // a failed re-read keeps the list it had
    return () => { alive = false; };
  }, [dev.serial, ready, pkgsTick]);
  useEffect(() => {
    let alive = true;
    void api<unknown>('/api/android/apps').then((r) => { if (alive) setDropApps(asList<AppListItem>(r, 'apps')); }).catch(() => undefined);
    return () => { alive = false; };
  }, [dev.serial]);
  // An emulator's AVD name (what Stop emulator stops), while it boots too.
  useEffect(() => {
    setAvd(null);
    if (!emu) return;
    let alive = true;
    const find = () => void api<unknown>('/api/android/emulators').then((r) => { if (alive) setAvd(asList<Avd>(r, 'emulators').find((a) => a.running === dev.serial)?.name ?? null); }).catch(() => undefined);
    find();
    const h = setInterval(find, 5000);
    return () => { alive = false; clearInterval(h); };
  }, [dev.serial, emu]);

  const name = emu && avd ? avd : deviceName({ serial: dev.serial, model: details?.model ?? dev.model });
  // The heading: the maker too, unless the model already starts with it.
  const fullName = `${!emu && details?.manufacturer && !name.toLowerCase().startsWith(details.manufacturer.toLowerCase()) ? `${details.manufacturer} ` : ''}${name}`;
  const setStill = useStillOn((x) => x.set);
  const disconnect = async (turnOff: boolean) => {
    setBusy(true); setNote(null);
    // The answer names the phone as it was when clicked: by then it has usually left the list, and the window shows
    // another one (the test phone, say) under the answer.
    const serial = dev.serial, shownName = name;
    try {
      const r = await api<{ ok?: boolean; message?: string; turnedOff?: boolean }>('/api/android/disconnect', { body: { serial, turnOff } });
      if (turnOff && r.turnedOff === false) {
        // Disconnected (maybe) but debugging is still on: never a green bar. It stays until the owner dismisses it.
        setStill({ serial, name: shownName, text: r.message ?? '' });
        return;
      }
      if (turnOff && useStillOn.getState().still?.serial === serial) setStill(null);
      setNote({ intent: r.ok === false ? 'warning' : 'success', text: `${shownName}: ${r.message || (turnOff ? 'Wireless debugging is off and the phone is disconnected.' : 'Disconnected. Wireless debugging is still on on the phone.')}` });
    } catch (e) { setNote({ intent: 'error', text: `${shownName}: ${(e as Error).message}` }); } finally { setBusy(false); }
  };
  const stopEmulator = async () => {
    if (!avd) return;
    setBusy(true); setNote(null);
    try {
      const r = await api<{ ok?: boolean; output?: string }>(`/api/android/emulators/${encodeURIComponent(avd)}/stop`, { body: {} });
      setNote(r.ok === false ? { intent: 'warning', text: `The emulator didn't stop${r.output ? `: ${r.output}` : '.'}` } : { intent: 'success', text: `Emulator ${avd} stopped.` });
    } catch (e) { setNote({ intent: 'error', text: (e as Error).message }); } finally { setBusy(false); }
  };

  const onPhone = new Set(pkgs ?? []);
  const notInstalled = dropApps.map((a) => a.package).filter((p) => !onPhone.has(p));
  const hint = (emu ? EMULATOR_HINT[dev.state] : dev.wireless ? undefined : USB_HINT[dev.state]) ?? STATE_HINT[dev.state] ?? (emu ? 'The emulator is not ready.' : 'The phone is not ready.');
  return (
    <>
      <div className={s.row} style={{ alignItems: 'center' }}>
        {devices.length > 1 && (
          <Dropdown size="small" aria-label="Phone" value={`${deviceName(dev)} · ${dev.serial}${dev.testPhone ? ' · test phone' : ''}`} selectedOptions={[dev.serial]} onOptionSelect={(_, d) => d.optionValue && onPick(d.optionValue)}>
            {devices.map((d) => <Option key={d.serial} value={d.serial} text={`${deviceName(d)} · ${d.serial}`}>{`${deviceName(d)} · ${d.serial}${d.testPhone ? ' · test phone' : ''}${d.state !== 'device' ? ` (${d.state})` : ''}`}</Option>)}
          </Dropdown>
        )}
        <Button size="small" appearance="subtle" icon={<Add20Regular />} onClick={onAdd} data-testid="phone-add" title="Pair another phone (QR code or pairing code) or start an emulator">Add a phone or emulator</Button>
      </div>
      <div>
        <Text size={500} weight="semibold" block data-testid="phone-name">{fullName}</Text>
        <Text size={200} className={s.muted} style={{ wordBreak: 'break-all' }} data-testid="phone-kind">{dev.serial}{emu ? ' · Emulator' : dev.wireless ? ' · Wi-Fi' : ' · USB'}</Text>
      </div>
      {/* One per phone (key): an answer that comes back after another phone was picked goes nowhere. */}
      <TestPhoneRow key={dev.serial} dev={dev} name={name} fullName={fullName} emu={emu} ready={ready} />
      {!ready && <MessageBar intent="warning"><MessageBarBody><Badge appearance="outline" color="warning" style={{ marginRight: 6 }}>{dev.state}</Badge>{hint}</MessageBarBody></MessageBar>}
      {ready && (
        <div className={s.kv} data-testid="phone-details">
          <span className={s.muted}>Android</span><span>{details?.release ? `${details.release}${details.sdk ? ` (SDK ${details.sdk})` : ''}` : details ? '—' : '…'}</span>
          <span className={s.muted}>Battery</span><span>{details?.battery !== undefined ? `${details.battery}%${details.charging ? ' · charging' : ''}` : details ? '—' : '…'}</span>
          {details?.ssid && <><span className={s.muted}>Wi-Fi</span><span>{details.ssid}</span></>}
        </div>
      )}
      {/* The test phone keeps debugging on on purpose: a plain chip instead of the red "Debugging is ON". */}
      {dev.testPhone && <Badge appearance="filled" color="brand" size="large" icon={<PhoneCheckmark20Regular />} data-testid="test-phone-chip" style={{ justifySelf: 'start' }}>Test phone</Badge>}
      {emu ? (
        <div style={{ display: 'grid', gap: 6, justifyItems: 'start' }}>
          <Button size="large" icon={<Stop20Regular />} disabled={busy || !avd} data-testid="stop-emulator" onClick={() => void stopEmulator()}
            title={avd ? undefined : "CodeWorks can't tell which emulator this is yet."}>{busy ? 'Stopping…' : 'Stop emulator'}</Button>
        </div>
      ) : (
        <>
          {!dev.testPhone && <Text className={s.on} data-testid="debugging-on">Debugging is ON</Text>}
          <div style={{ display: 'grid', gap: 6, justifyItems: 'start' }}>
            {/* Big and red on a daily phone; a plain button on the test phone, which keeps debugging on on purpose. */}
            <Button appearance={dev.testPhone ? 'secondary' : 'primary'} size={dev.testPhone ? 'medium' : 'large'} icon={<PlugDisconnected20Regular />} disabled={busy} data-testid="turn-off"
              onClick={() => void disconnect(true)} style={dev.testPhone ? undefined : { background: '#dc2626', border: 'none' }}>{busy ? 'Working…' : 'Turn off debugging & disconnect'}</Button>
            {/* A phone paired by QR code reconnects by itself while Wireless debugging is on: only turning it off sticks. */}
            {!dev.serial.includes('._adb-tls-connect._tcp') && <Link as="button" disabled={busy} onClick={() => void disconnect(false)} data-testid="disconnect-only" style={{ fontSize: tokens.fontSizeBase200 }}>Disconnect only</Link>}
          </div>
        </>
      )}
      {ready && (
        <Field label="App (the Logcat window shows this app)" size="small">
          <Dropdown size="small" aria-label="App" value={pkg || 'All apps'} selectedOptions={[pkg]} onOptionSelect={(_, d) => setPkg(session.id, d.optionValue ?? '')} disabled={pkgs === null}
            placeholder={pkgs === null ? 'Loading apps…' : undefined}>
            <Option value="" text="All apps">All apps</Option>
            {(pkgs ?? []).map((p) => <Option key={p} value={p} text={p}>{p}</Option>)}
            {notInstalled.map((p) => <Option key={`drop:${p}`} value={p} text={p}>{`${p} (not on the ${emu ? 'emulator' : 'phone'}; in the drop folder)`}</Option>)}
          </Dropdown>
        </Field>
      )}
      {/* One per phone and app (key): an answer that comes back after another phone or app was picked goes nowhere. */}
      {ready && pkg && <AppSection key={`${dev.serial}|${pkg}`} serial={dev.serial} pkg={pkg} where={emu ? 'emulator' : 'phone'} testPhone={!!dev.testPhone} phoneName={name}
        onInstalled={() => setPkgsTick((t) => t + 1)} />}
    </>
  );
}

/* ---------------- the test phone switch ---------------- */

/**
 * "Test phone": marks this phone (or emulator) as the spare that stays plugged in by USB. On asks first, naming the phone,
 * how it is connected and its serial number (an emulator: its ID); off doesn't. The server reads the phone's serial
 * number to mark it, so the phone has to be connected and ready (to be turned off too). A phone on Wi-Fi can't be marked
 * (the daily phone connects over Wi-Fi; the server refuses it too), but a marked one can be turned off over any
 * connection. The server broadcasts the device list again afterwards; until then the switch shows what was asked for.
 */
function TestPhoneRow({ dev, name, fullName, emu, ready }: { dev: AndroidDevice; name: string; fullName: string; emu: boolean; ready: boolean }) {
  const s = useStyles();
  const [confirm, setConfirm] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const [want, setWant] = useState<boolean | null>(null);
  useEffect(() => { setWant(null); }, [dev.testPhone]);
  const on = want ?? !!dev.testPhone;
  const send = async (next: boolean) => {
    setConfirm(false); setBusy(true); setErr('');
    try { await api(devUrl(dev.serial, '/test-phone'), { body: { on: next } }); setWant(next); }
    catch (e) { setWant(null); setErr((e as Error).message); } finally { setBusy(false); }
  };
  return (
    <div style={{ display: 'grid', gap: 2 }} data-testid="test-phone-row">
      <div className={s.row} style={{ alignItems: 'center' }}>
        <Text weight="semibold">Test phone</Text>
        {/* Not ready: why the switch can't be used (a phone on Wi-Fi can't be marked anyway: the caption says so). */}
        <Switch checked={on} disabled={busy || !ready || (!on && dev.wireless)} aria-label="Test phone" data-testid="test-phone-switch"
          title={ready ? undefined : on ? 'The phone has to be connected and ready (see below) before it can be turned off.'
            : dev.wireless ? undefined : 'The phone has to be connected and ready (see below): CodeWorks asks it for its serial number, the ID built into the phone, to remember it.'}
          onChange={(_, d) => { if (d.checked) setConfirm(true); else void send(false); }} />
        {busy && <Spinner size="tiny" />}
      </div>
      <Text size={200} className={s.muted}>
        {on ? (emu ? 'Uninstall and Clear app data work on it.' : 'Uninstall and Clear app data work on it, and app sessions may use it for their tests.')
          : dev.wireless ? 'Mark the test phone while it\'s plugged in by USB (your daily phone uses Wi-Fi).'
            : emu ? 'For a test emulator: Uninstall and Clear app data then work on it.'
              : 'For the spare phone that stays plugged in. Never your daily phone.'}
      </Text>
      {err && <Text size={200} style={{ color: tokens.colorPaletteRedForeground1 }} data-testid="test-phone-error">{err}</Text>}
      {confirm && (
        <Dialog open onOpenChange={(_, d) => { if (!d.open) setConfirm(false); }}>
          <DialogSurface aria-label="Mark as the test phone" style={{ maxWidth: 520 }}>
            <DialogBody>
              <DialogTitle>Mark as the test phone?</DialogTitle>
              <DialogContent style={{ display: 'grid', gap: 8 }} data-testid="test-phone-confirm">
                {/* An emulator is never listed for app sessions (test-phones.json is for the real spare): no promise about them. */}
                <Text>
                  {emu ? <>Mark {name} as a test emulator? CodeWorks will allow Uninstall and Clear app data on it.</> : <>
                    Mark {name} as the test phone? CodeWorks will allow Uninstall and Clear app data on it, and app sessions may use it
                    for their tests. Only do this for the spare phone, never your daily one.
                  </>}
                </Text>
                <div className={s.kv}>
                  <span className={s.muted}>Phone</span><span style={{ wordBreak: 'break-all' }}>{fullName}</span>
                  <span className={s.muted}>Connected</span><span>{emu ? 'emulator' : dev.wireless ? 'over Wi-Fi' : 'by USB'}</span>
                  {/* Over USB adb names a phone by its own serial number (the confirm only opens for USB phones and emulators). */}
                  <span className={s.muted}>{emu ? 'Emulator ID' : 'Serial number'}</span><span style={{ wordBreak: 'break-all' }}>{dev.serial}</span>
                </div>
              </DialogContent>
              <DialogActions>
                <Button appearance="secondary" onClick={() => setConfirm(false)}>Cancel</Button>
                <Button appearance="primary" onClick={() => void send(true)} data-testid="test-phone-go">Mark as the test phone</Button>
              </DialogActions>
            </DialogBody>
          </DialogSurface>
        </Dialog>
      )}
    </div>
  );
}

/* ---------------- the picked app on the phone ---------------- */

type AppNote = { intent: 'success' | 'error' | 'warning' | 'info'; text: string; output?: string } | null;

/**
 * The app picked above, as the phone sees it next to the drop folder's builds: installed version vs the latest build,
 * Install latest debug/release (APK only, after a confirm), Launch, Stop, running, installer, battery, roles and runtime
 * permissions. Never changes permissions or roles. Only on the marked test phone also Uninstall and Clear app data (each
 * after a confirm naming the app and the phone); other devices don't get those buttons at all.
 */
function AppSection({ serial, pkg, where, testPhone, phoneName, onInstalled }: {
  serial: string; pkg: string; where: 'phone' | 'emulator'; testPhone: boolean; phoneName: string; onInstalled?: () => void;
}) {
  const s = useStyles();
  const [app, setApp] = useState<AppOnDevice | null>(null);
  const [appErr, setAppErr] = useState('');
  const [detail, setDetail] = useState<AppDetail | null>(null);
  const [busy, setBusy] = useState<'' | 'debug' | 'release' | 'launch' | 'stop' | 'uninstall' | 'clear'>('');
  const [confirm, setConfirm] = useState<(InstallPick & { which: 'debug' | 'release' }) | null>(null);
  const [wipe, setWipe] = useState<'' | 'uninstall' | 'clear'>('');
  const [note, setNote] = useState<AppNote>(null);
  const [tick, setTick] = useState(0);
  const appUrl = devUrl(serial, `/apps/${encodeURIComponent(pkg)}`);
  // The phone stopped being the test phone (unmarked in another window, say): an open Uninstall/Clear confirm goes, and
  // doesn't come back by itself if it is marked again.
  useEffect(() => { if (!testPhone) setWipe(''); }, [testPhone]);
  useEffect(() => {
    let alive = true;
    const load = () => void api<AppOnDevice>(appUrl).then((r) => { if (alive) { setApp(r); setAppErr(''); } }).catch((e) => { if (alive) setAppErr((e as Error).message); });
    load();
    // Running/stopped changes on the phone by itself: look again now and then while the window is open.
    const h = setInterval(() => { if (document.visibilityState !== 'hidden') load(); }, 15_000);
    return () => { alive = false; clearInterval(h); };
  }, [appUrl, tick]);
  useEffect(() => {
    let alive = true;
    void api<AppDetail>(`/api/android/apps/${encodeURIComponent(pkg)}`).then((r) => { if (alive) setDetail(r && Array.isArray(r.builds) ? r : null); }).catch(() => { if (alive) setDetail(null); });
    return () => { alive = false; };
  }, [pkg, tick]);

  const builds = detail?.builds ?? [];
  const picks = { debug: latestApk(builds, 'debug'), release: latestApk(builds, 'release') };
  const update = updateText(app, builds);
  const installed = !!app?.installed;

  const install = async (p: InstallPick, which: 'debug' | 'release') => {
    setConfirm(null); setBusy(which); setNote({ intent: 'info', text: `Installing ${p.file}… (up to 3 minutes; the ${where} may ask you to confirm)` });
    try {
      const r = await api<InstallResult>(devUrl(serial, '/install'), { body: { package: pkg, build: p.build, file: p.file } });
      setNote(r.ok ? { intent: 'success', text: `Installed ${versionText(p)} on the ${where}.` } : { intent: 'error', text: r.message || 'The install failed.', output: r.output });
      setTick((t) => t + 1);
      if (r.ok) onInstalled?.();
    } catch (e) { setNote({ intent: 'error', text: (e as Error).message }); } finally { setBusy(''); }
  };
  const run = async (what: 'launch' | 'stop') => {
    setBusy(what); setNote(null);
    try {
      const r = await api<ActionResult>(`${appUrl}/${what}`, { body: {} });
      setNote(r.ok ? { intent: 'success', text: r.message || (what === 'launch' ? 'Started.' : 'Stopped.') } : { intent: 'error', text: r.message || 'It didn\'t work.', output: r.output });
      // The app needs a moment to start or stop before pidof sees it (a process can take a few seconds to go away).
      for (const ms of [1200, 3000, 6000]) setTimeout(() => setTick((t) => t + 1), ms);
    } catch (e) { setNote({ intent: 'error', text: (e as Error).message }); } finally { setBusy(''); }
  };

  // Test phone only (the server refuses it on any other device, and system apps everywhere). Shows adb's own words.
  const doWipe = async (what: 'uninstall' | 'clear') => {
    setWipe(''); setBusy(what); setNote(null);
    try {
      const r = await api<Partial<ActionResult>>(`${appUrl}/${what}`, { body: {} });
      // Success names the app and the phone; a failure says what the server said.
      const done = what === 'uninstall' ? `Uninstalled ${pkg} from ${phoneName}.` : `Cleared the app data of ${pkg} on ${phoneName}.`;
      setNote(r.ok === false ? { intent: 'error', text: r.message || 'It didn\'t work.', output: r.output } : { intent: 'success', text: done, output: r.output });
      setTick((t) => t + 1);
      if (what === 'uninstall' && r.ok !== false) onInstalled?.(); // the picker's list changed
    } catch (e) { setNote({ intent: 'error', text: (e as Error).message }); } finally { setBusy(''); }
  };

  const wipeOff = !!busy || !installed;
  const yesNo = (v: boolean | undefined) => (v === undefined ? '—' : v ? 'Yes' : 'No');
  const installer = !app?.installed ? '—' : app.fromPlay ? 'Play Store' : app.installer ? `Not from Play (${flat(app.installer, 80)})` : app.fromPlay === false ? 'Not from Play (installed directly)' : '—';
  const installBtn = (variant: 'debug' | 'release') => {
    const p = picks[variant];
    return (
      <Button size="small" icon={<ArrowDownload20Regular />} disabled={!!busy || !p} onClick={() => p && setConfirm({ ...p, which: variant })} data-testid={`install-${variant}`}
        title={p ? `${p.file} · ${versionText(p)} · ${fmtBytes(p.bytes)}` : `No ${variant} APK in the drop folder for this app.`}>
        {busy === variant ? 'Installing…' : `Install latest ${variant}`}
      </Button>
    );
  };
  return (
    <div className={s.box} data-testid="app-section">
      <div className={s.row} style={{ alignItems: 'center' }}>
        <Text weight="semibold">App</Text>
        <Text size={200} className={s.muted} style={{ wordBreak: 'break-all', flex: 1 }}>{pkg}</Text>
        <Button size="small" appearance="subtle" icon={<ArrowClockwise16Regular />} aria-label="Look again" title="Look again" onClick={() => setTick((t) => t + 1)} />
      </div>
      {update && <Text weight="semibold" data-testid="app-update" style={{ color: installed ? tokens.colorPaletteDarkOrangeForeground1 : undefined }}>{update}</Text>}
      {appErr && <Text size={200} style={{ color: tokens.colorPaletteRedForeground1 }}>Couldn't read the app from the {where}: {appErr}</Text>}
      <div className={s.kv} data-testid="app-info">
        <span className={s.muted}>On the {where}</span><span>{app ? (installed ? versionText(app) : 'Not installed') : appErr ? '—' : '…'}</span>
        <span className={s.muted}>Latest build</span><span>{builds[0] ? `${versionText(builds[0])}${builds[0].ok ? '' : ' (failed)'}` : 'None in the drop folder'}</span>
        {installed && <>
          <span className={s.muted}>Running</span><span data-testid="app-running">{yesNo(app?.running)}</span>
          <span className={s.muted}>Installed from</span><span>{installer}</span>
          {app?.lastUpdateTime && <><span className={s.muted}>Last updated</span><span>{app.lastUpdateTime}</span></>}
          <span className={s.muted} title="Settings › Apps › this app › Battery">Battery use</span><span>{app?.battery ? BATTERY_TEXT[app.battery] : '—'}</span>
          <span className={s.muted} title="Default apps this app is set as (Settings › Apps › Default apps)">Default app for</span>
          <span>{app?.roles === undefined ? '—' : app.roles.length ? app.roles.map((r) => ROLE_TEXT[r] ?? r).join(', ') : 'Nothing'}</span>
        </>}
      </div>
      <div className={s.row}>
        {installBtn('debug')}
        {installBtn('release')}
        <Button size="small" icon={<Play20Regular />} disabled={!!busy || !installed} onClick={() => void run('launch')} data-testid="app-launch">{busy === 'launch' ? 'Starting…' : 'Launch'}</Button>
        <Button size="small" icon={<Stop20Regular />} disabled={!!busy || !installed} onClick={() => void run('stop')} data-testid="app-stop" title="Force stop (nothing is deleted)">{busy === 'stop' ? 'Stopping…' : 'Stop'}</Button>
        {testPhone && <>
          <Button size="small" className={wipeOff ? undefined : s.danger} icon={<Delete20Regular />} disabled={wipeOff} onClick={() => setWipe('uninstall')} data-testid="app-uninstall"
            title="Remove the app and all its data from the test phone">{busy === 'uninstall' ? 'Uninstalling…' : 'Uninstall'}</Button>
          <Button size="small" className={wipeOff ? undefined : s.danger} icon={<Broom20Regular />} disabled={wipeOff} onClick={() => setWipe('clear')} data-testid="app-clear"
            title="Delete the app's data on the test phone (like a fresh install); the app stays">{busy === 'clear' ? 'Clearing…' : 'Clear app data'}</Button>
        </>}
      </div>
      {note && (
        <MessageBar intent={note.intent} layout="multiline" data-testid="app-note" data-intent={note.intent}>
          <MessageBarBody>
            {note.text}
            {note.output && <pre data-testid="app-output" style={{ margin: '6px 0 0', whiteSpace: 'pre-wrap', wordBreak: 'break-word', fontFamily: tokens.fontFamilyMonospace, fontSize: tokens.fontSizeBase200, maxHeight: 200, overflowY: 'auto' }}>{note.output}</pre>}
          </MessageBarBody>
        </MessageBar>
      )}
      {installed && app?.permissions && (
        <div data-testid="app-permissions">
          <Text size={200} className={s.muted} block title="Permissions the app asks for while it runs (Settings › Apps › this app › Permissions)">Permissions it asks for</Text>
          {app.permissions.length ? (
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: '2px 12px', fontSize: tokens.fontSizeBase200 }}>
              {app.permissions.map((p) => (
                <span key={p.name} title={p.name} style={{ color: p.granted ? tokens.colorPaletteGreenForeground1 : tokens.colorPaletteRedForeground1 }}>{p.granted ? '✓' : '✗'} {permName(p.name)}</span>
              ))}
            </div>
          ) : <Text size={200}>None</Text>}
        </div>
      )}
      {testPhone && wipe && (
        <Dialog open onOpenChange={(_, d) => { if (!d.open) setWipe(''); }}>
          <DialogSurface aria-label={wipe === 'uninstall' ? 'Uninstall this app' : 'Clear this app\'s data'} style={{ maxWidth: 520 }}>
            <DialogBody>
              <DialogTitle>{wipe === 'uninstall' ? `Uninstall ${pkg}?` : `Clear the app data of ${pkg}?`}</DialogTitle>
              <DialogContent style={{ display: 'grid', gap: 8 }} data-testid={`${wipe}-confirm`}>
                <div className={s.kv}>
                  <span className={s.muted}>App</span><span style={{ wordBreak: 'break-all' }}>{pkg}{installed ? ` · ${versionText(app!)}` : ''}</span>
                  <span className={s.muted}>Test phone</span><span style={{ wordBreak: 'break-all' }}>{phoneName} · {serial}</span>
                </div>
                <Text size={200}>{wipe === 'uninstall'
                  ? 'It removes the app and everything it saved on the phone (logins, settings, files). This can\'t be undone; install a build again to get it back.'
                  : 'It deletes everything the app saved on the phone (logins, settings, files), as if it were just installed. The app stays. This can\'t be undone.'}</Text>
              </DialogContent>
              <DialogActions>
                <Button appearance="secondary" onClick={() => setWipe('')}>Cancel</Button>
                <Button appearance="primary" style={DANGER_GO} onClick={() => void doWipe(wipe)} data-testid={`${wipe}-go`}>{wipe === 'uninstall' ? 'Uninstall' : 'Clear app data'}</Button>
              </DialogActions>
            </DialogBody>
          </DialogSurface>
        </Dialog>
      )}
      {confirm && (
        <Dialog open onOpenChange={(_, d) => { if (!d.open) setConfirm(null); }}>
          <DialogSurface aria-label="Install this build" style={{ maxWidth: 520 }}>
            <DialogBody>
              <DialogTitle>Install on the {where}?</DialogTitle>
              <DialogContent style={{ display: 'grid', gap: 8 }}>
                <div className={s.kv} data-testid="install-confirm">
                  <span className={s.muted}>File</span><span style={{ wordBreak: 'break-all' }}>{confirm.file}</span>
                  <span className={s.muted}>Version</span><span>{versionText(confirm)} · {confirm.variant}</span>
                  <span className={s.muted}>Size</span><span>{fmtBytes(confirm.bytes)}</span>
                  <span className={s.muted}>Now on the {where}</span><span>{installed ? versionText(app!) : 'Not installed'}</span>
                </div>
                <Text size={200} className={s.muted}>It replaces the installed version and keeps the app's data. If the {where} has it signed with a different key (for example from the Play Store), the {where} refuses and nothing changes.</Text>
              </DialogContent>
              <DialogActions>
                <Button appearance="secondary" onClick={() => setConfirm(null)}>Cancel</Button>
                <Button appearance="primary" onClick={() => void install(confirm, confirm.which)} data-testid="install-go">Install</Button>
              </DialogActions>
            </DialogBody>
          </DialogSurface>
        </Dialog>
      )}
    </div>
  );
}

/* ---------------- the phone's screen ---------------- */

function Screen({ session, dev }: { session: SessionView; dev: AndroidDevice | null }) {
  const s = useStyles();
  const [shown, setShown] = useState<Shown | null>(null);
  const [busy, setBusy] = useState<'' | 'shot' | 'start' | 'stop' | 'send'>('');
  const [marking, setMarking] = useState(false);
  // The screenshot marked up somewhere else (its thumbnail under the message box), or removed by a blur there: this
  // window shows the marked copy, so Mark up and Send to Claude never use the old (perhaps deleted) picture.
  useEffect(() => {
    const h = (e: Event) => {
      const d = (e as CustomEvent<{ sessionId: string; from: string; to: string }>).detail;
      if (d.sessionId !== session.id) return;
      setShown((cur) => (cur?.kind === 'png' && cur.path === d.from ? { ...cur, path: d.to, name: d.to.split('/').pop() ?? d.to } : cur));
    };
    window.addEventListener('cw-picture-replaced', h);
    return () => window.removeEventListener('cw-picture-replaced', h);
  }, [session.id]);
  // ended: it stopped on the phone (3:00, or a window closed before Stop) and is waiting to be copied off it.
  const [rec, setRec] = useState<{ startedAt: number; ended?: boolean; elsewhere?: boolean } | null>(null);
  const [now, setNow] = useState(Date.now());
  const [note, setNote] = useState<Note>(null);
  const serial = dev?.serial ?? '';
  // Live: the screen streamed into the window (one stream per phone on the server). Off: back to the last screenshot.
  // Another phone (or none) turns it off.
  const [live, setLive] = useState(false);
  useEffect(() => { setLive(false); }, [serial]);
  const toggleLive = () => {
    if (live) { setLive(false); return; }
    if (!hasVideoDecoder()) {
      setNote({ intent: 'warning', text: "This browser can't show the live screen (it has no WebCodecs video decoder). Screenshot and Record still work." });
      return;
    }
    setNote(null);
    setLive(true);
  };
  const liveOn = live && !!dev;
  const savedNote = (r: Saved, what: string) => {
    if (liveOn) setNote({ intent: 'success', text: `${what} saved (${r.name}). Turn Live off to see it, or Send to Claude.` });
  };

  // A recording started earlier (another window, before a reload) shows as running.
  useEffect(() => {
    setRec(null);
    if (!serial) return;
    let alive = true;
    void api<{ recording: boolean; startedAt?: number | null; mine?: boolean }>(`${devUrl(serial, '/record')}?session=${encodeURIComponent(session.id)}`).then((r) => {
      if (!alive) return;
      const at = typeof r.startedAt === 'number' ? r.startedAt : null;
      // Started from another project's window: shown, but only that window saves it (into its own project).
      const elsewhere = r.mine === false;
      setRec(r.recording ? { startedAt: at ?? Date.now(), elsewhere } : at !== null ? { startedAt: at, ended: true, elsewhere } : null);
    }).catch(() => undefined);
    return () => { alive = false; };
  }, [serial]);
  useEffect(() => {
    if (!rec || rec.ended) return;
    setNow(Date.now());
    const h = setInterval(() => setNow(Date.now()), 500);
    return () => clearInterval(h);
  }, [rec]);
  const elapsed = rec ? (now - rec.startedAt) / 1000 : 0;

  const shot = async () => {
    if (!serial) return;
    setBusy('shot'); setNote(null);
    try { const r = await api<Saved>(devUrl(serial, '/screenshot'), { body: { session: session.id } }); setShown({ ...r, kind: 'png' }); savedNote(r, 'Screenshot'); }
    catch (e) { setNote({ intent: 'error', text: (e as Error).message }); } finally { setBusy(''); }
  };
  const startRec = async () => {
    if (!serial) return;
    setBusy('start'); setNote(null);
    try { await api(devUrl(serial, '/record/start'), { body: { session: session.id } }); setRec({ startedAt: Date.now() }); }
    catch (e) { setNote({ intent: 'error', text: (e as Error).message }); } finally { setBusy(''); }
  };
  const stopping = useRef(false);
  const stopRec = async () => {
    if (!serial || stopping.current) return;
    stopping.current = true;
    setBusy('stop'); setNote(null);
    try { const r = await api<Saved>(devUrl(serial, '/record/stop'), { body: { session: session.id } }); setShown({ ...r, kind: 'mp4' }); setRec(null); savedNote(r, 'Recording'); }
    catch (e) { setNote({ intent: 'error', text: (e as Error).message }); setRec(null); } finally { setBusy(''); stopping.current = false; }
  };
  // A recording ends by itself at 3:00 on the phone: fetch it then.
  useEffect(() => { if (rec && !rec.ended && !rec.elsewhere && elapsed >= RECORD_MAX_SEC + 1) void stopRec(); }, [rec, elapsed >= RECORD_MAX_SEC + 1]);

  const sendToClaude = async () => {
    if (!shown) return;
    setBusy('send'); setNote(null);
    const text = `${shown.path} (${shown.kind === 'png' ? 'screenshot' : 'screen recording'} from the phone)`;
    try {
      // The Conversation message box (docked or floating), else Claude's input line in the terminal.
      const where = await putInMessageBox(session, text);
      setNote({ intent: 'success', text: where === 'terminal' ? "Typed into Claude's input line in the terminal (not sent). Press Enter there to send."
        : where === 'other-tab' ? "In this session's message box: switch to its tab and press Send." : 'Added to the message box. Type a note and press Send.' });
      setTimeout(() => setNote(null), 6000);
    } catch (e) {
      setNote({ intent: 'warning', text: `It is saved at ${shown.path}, but its path wasn't put in the message box: ${(e as Error).message}` });
    } finally { setBusy(''); }
  };

  return (
    <div className={s.right}>
      <div className={s.bar}>
        <Button size="small" icon={<Camera20Filled />} disabled={!dev || !!busy || !!rec} onClick={() => void shot()} data-testid="phone-shot">{busy === 'shot' ? 'Taking it…' : 'Screenshot'}</Button>
        {rec ? (
          <Button size="small" icon={<RecordStop20Filled style={{ color: '#dc2626' }} />} disabled={!dev || busy === 'stop' || rec.elsewhere} onClick={() => void stopRec()} data-testid="phone-stop"
            title={rec.elsewhere ? 'Recording from another project\'s window: stop it there (it is saved into that project).' : undefined}>
            {rec.elsewhere ? 'Recording in another window' : busy === 'stop' ? 'Saving…' : rec.ended ? 'Save the recording' : `Stop · ${fmtClock(Math.min(elapsed, RECORD_MAX_SEC))} / ${fmtClock(RECORD_MAX_SEC)}`}
          </Button>
        ) : (
          <Button size="small" icon={<Record20Regular />} disabled={!dev || !!busy} onClick={() => void startRec()} data-testid="phone-record">{busy === 'start' ? 'Starting…' : 'Record'}</Button>
        )}
        <ToggleButton size="small" icon={<Live20Regular />} checked={liveOn} disabled={!dev} onClick={toggleLive} data-testid="phone-live"
          title={liveOn ? 'Back to the last screenshot' : 'Show the screen live here, and tap, swipe and type on it'}>{liveOn ? 'Live: on' : 'Live'}</ToggleButton>
        <span style={{ flex: 1 }} />
        <Button size="small" icon={<ImageEdit20Regular />} disabled={shown?.kind !== 'png' || !!busy || liveOn} onClick={() => setMarking(true)} data-testid="phone-markup"
          title={liveOn ? 'Turn Live off to mark up the last screenshot' : 'Draw on the screenshot (pen, arrow, box, circle, text), crop it or blur part of it before it goes to Claude'}>Mark up</Button>
        <Button size="small" appearance="primary" icon={<Send20Filled />} disabled={!shown || !!busy} onClick={() => void sendToClaude()} data-testid="phone-send"
          style={{ background: 'linear-gradient(135deg,#f97316,#db2777)', border: 'none' }}>Send to Claude</Button>
      </div>
      <div>{note && <MessageBar intent={note.intent}><MessageBarBody>{note.text}</MessageBarBody></MessageBar>}</div>
      {marking && shown?.kind === 'png' && (
        <MarkupEditor sessionId={session.id} file={shown.path} onClose={() => setMarking(false)}
          onSaved={(r, from) => {
            const name = r.path.split('/').pop() ?? r.path;
            setShown({ path: r.path, name, bytes: r.bytes, kind: 'png' });
            // Already in the message box: the marked copy takes its place there.
            pictureSaved(session.id, from, r);
            setNote({ intent: 'success', text: `Marked copy saved (${name})${r.removed.length ? '; the original was removed from the uploads folder' : ''}. Send to Claude sends the marked copy.` });
          }} />
      )}
      <div className={s.stage}>
        {liveOn ? <MirrorView key={serial} serial={serial} /> : shown ? (shown.kind === 'png'
          ? <img className={s.media} src={mediaUrl(session.id, shown.name)} alt={`Phone screenshot ${shown.name}`} data-testid="phone-media" />
          : <video className={s.media} src={mediaUrl(session.id, shown.name)} controls data-testid="phone-media" />)
          : <Text className={s.muted}>{dev ? 'Take a screenshot or record the screen: it shows here and is saved in the project.' : 'Connect a phone to see its screen here.'}</Text>}
      </div>
    </div>
  );
}
