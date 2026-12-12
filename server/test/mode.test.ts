import { describe, it, expect } from 'vitest';
import { currentMode } from '../src/routes/v2.js';

const RULE = '─'.repeat(60);
const box = (footer: string, above = 'Claude said something') => [above, RULE, '❯ ', RULE, footer].join('\n');

describe('currentMode reads only the footer badge', () => {
  it('reads each badge', () => {
    expect(currentMode(box('  ⏵⏵ accept edits on (shift+tab to cycle) · ← 1 agent'))).toBe('acceptEdits');
    expect(currentMode(box('  ⏵⏵ auto mode on (shift+tab to cycle) · esc to interrupt'))).toBe('auto');
    expect(currentMode(box('  ⏸ plan mode on (shift+tab to cycle)'))).toBe('plan');
    expect(currentMode(box('  ⏵⏵ bypass permissions on (shift+tab to cycle)'))).toBe('bypassPermissions');
  });
  it('no badge under the input box is manual', () => {
    expect(currentMode(box('  ? for shortcuts'))).toBe('manual');
    expect(currentMode(box(''))).toBe('manual');
  });
  it('text in Claude\'s reply never counts', () => {
    expect(currentMode(box('  ⏵⏵ bypass permissions on (shift+tab to cycle)', 'plan mode on\naccept edits on'))).toBe('bypassPermissions');
  });
  it('fails closed without an input box', () => {
    expect(currentMode('just output\nauto mode on')).toBeNull();
    expect(currentMode([RULE, '  ⏵⏵ auto mode on'].join('\n'))).toBe('auto');
    expect(currentMode(['x', RULE, '  something else (shift+tab to cycle) on'].join('\n'))).toBeNull();
  });
});
