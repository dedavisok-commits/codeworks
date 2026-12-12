import type { Step, Target } from './types';

const target = (t: Target): string => t.desc ?? (t.role && t.name ? `${t.role} "${t.name}"` : t.label ? `field "${t.label}"` : t.placeholder ? `field "${t.placeholder}"` : t.text ? `"${t.text}"` : t.testId ? `[${t.testId}]` : t.css ?? 'an element');

/** One line saying what a step does (the same words the server uses in failure messages). */
export function describeStep(s: Step): string {
  switch (s.do) {
    case 'go': return `Open ${s.path}`;
    case 'click': return `Click ${target(s.target)}`;
    case 'fill': return 'secret' in s ? `Type ${s.secret} (a secret, not kept) into ${target(s.target)}` : `Type "${s.value.slice(0, 60)}" into ${target(s.target)}`;
    case 'press': return `Press ${s.key}`;
    case 'expectText': return `Check the text "${s.text.slice(0, 80)}" is on the page`;
    case 'expectVisible': return `Check ${target(s.target)} is showing`;
    case 'expectAddress': return `Check the address is ${s.path}`;
  }
}
export const isCheck = (s: Step) => s.do === 'expectText' || s.do === 'expectVisible' || s.do === 'expectAddress';

/** The file as it will be written (the person reads this before pressing Save). */
export function fileText(name: string, description: string, steps: Step[]): string {
  return `${JSON.stringify({ version: 1, name, description, steps }, null, 2)}\n`;
}
export const FLOW_NAME = /^[a-z0-9][a-z0-9-]{0,48}$/;
export const SKIPPED_NOTE = 'Not recorded: scrolling, hovering, dragging, double clicks, the Back, Forward and Reload buttons and shortcut keys.';
