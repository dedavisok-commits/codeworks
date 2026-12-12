import { Button } from '@fluentui/react-components';
import { Phone20Filled } from '@fluentui/react-icons';
import { create } from 'zustand';
import { useApp } from '../../store/app';
import { useFeatureOn } from '../../features/state';
import { go } from '../nav';
import { useWorkbook } from '../workbook';
import { badgeDevice, badgeLabel, flat, useAndroidShared } from './android';

/**
 * A phone whose Wireless debugging could not be switched off when it was disconnected: debugging is still on although
 * adb no longer lists the phone. Kept (the badge stays red, the Phone window shows why) until the owner says it is off, or
 * a later "Turn off debugging" on that phone works.
 */
export interface StillOn { serial: string; name: string; text: string }
// Kept in this browser too, so a page reload (a CodeWorks restart) doesn't quietly drop the warning.
const STILL_KEY = 'cw-android-still-on';
function loadStill(): StillOn | null {
  try {
    const v = JSON.parse(localStorage.getItem(STILL_KEY) ?? 'null') as Partial<StillOn> | null;
    return v && typeof v.serial === 'string' && typeof v.name === 'string' ? { serial: v.serial, name: v.name, text: typeof v.text === 'string' ? v.text : '' } : null;
  } catch { return null; }
}
export const useStillOn = create<{ still: StillOn | null; set(still: StillOn | null): void }>((set) => ({
  still: loadStill(),
  set: (still) => set({ still }),
}));
useStillOn.subscribe((x, prev) => {
  if (x.still === prev.still) return;
  try { if (x.still) localStorage.setItem(STILL_KEY, JSON.stringify(x.still)); else localStorage.removeItem(STILL_KEY); } catch { /* storage blocked: this page only */ }
});

/**
 * Top-bar badge while adb sees a phone: Wireless debugging is on and should be switched off when the debugging is done.
 * Also while a phone's debugging couldn't be switched off (it left the list, but is still on). Emulators and the marked
 * test phone don't light it (see realPhones); a daily phone connected next to the test phone still does.
 * Steady red (no flashing). Clicking opens the Phone window in the current worksheet, on the phone the badge names (even
 * when that window had another phone picked, such as the test phone, or its "Add a phone or emulator" open).
 */
export default function AndroidBadge() {
  const on = useFeatureOn('android-tools'); // Settings › Features › Android tools: off, nothing of it shows
  const devices = useApp((a) => a.android?.devices);
  const still = useStillOn((x) => x.still);
  const label = (devices ? badgeLabel(devices) : null) ?? (still ? `Debugging still ON · ${flat(still.name, 40)}` : null);
  if (!on || !label) return null;
  const open = () => {
    const d = devices ? badgeDevice(devices) : null;
    const sheet = useWorkbook.getState().active;
    if (sheet) useAndroidShared.getState().showPhone(sheet, d?.serial);
    go({ page: 'sessions' }); void import('../pages/Workbook').then((m) => m.ensureWindow('phone'));
  };
  const lines = (devices ?? []).map((d) => `${d.model ?? d.serial} (${d.serial}, ${d.state}${d.testPhone ? ', test phone' : ''})`);
  if (still) lines.push(`${still.name} (${still.serial}): Wireless debugging could not be switched off; it is still on.`);
  return (
    <Button size="small" data-testid="android-badge" icon={<Phone20Filled />} onClick={open}
      title={`${lines.join('\n')}\nOpen the Phone window to turn debugging off.`}
      style={{ background: '#dc2626', color: '#fff', border: 'none', fontWeight: 700, flexShrink: 0, maxWidth: 320, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
      {label}
    </Button>
  );
}
