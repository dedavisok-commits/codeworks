import { webDarkTheme, webLightTheme, type Theme } from '@fluentui/react-components';

/** Windows 11 accent (default blue) on Fluent's web themes, Segoe UI Variable first like the OS. */
const font = '"Segoe UI Variable Text", "Segoe UI Variable", "Segoe UI", system-ui, -apple-system, sans-serif';

export const lightTheme: Theme = { ...webLightTheme, fontFamilyBase: font, colorNeutralBackground2: '#f3f3f3', colorNeutralBackground3: '#ebebeb' };
export const darkTheme: Theme = { ...webDarkTheme, fontFamilyBase: font, colorNeutralBackground2: '#202020', colorNeutralBackground3: '#1c1c1c' };

/** Status colors (also used by reused panels through CSS variables in theme.css). */
export const STATUS = {
  working: { label: 'Working', color: 'success' as const, dot: '#0f7b0f' },
  needs_input: { label: 'Needs you', color: 'warning' as const, dot: '#c19c00' },
  idle: { label: 'Idle', color: 'informative' as const, dot: '#8a8a8a' },
  done: { label: 'Finished', color: 'brand' as const, dot: '#2563eb' },
  failed: { label: 'Error', color: 'danger' as const, dot: '#c42b1c' },
};

/** Auto text scale for big screens (a very wide screen = 5120 px wide). Settings can override. */
export function autoScale(): number {
  const w = window.screen?.width ?? 1920;
  if (w >= 4000) return 1.2;
  if (w >= 3000) return 1.15;
  if (w >= 2400) return 1.12;
  return 1;
}
