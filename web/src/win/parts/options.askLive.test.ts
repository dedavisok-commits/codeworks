import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { parseAsk, askMatches, askIsAbout, parsePrompt, stripSidePanel, type AskQuestion } from './options';
import * as server from '../../../../server/src/lib/prompt';

// Real Claude Code 2.1.311 screens (server/test/fixtures/ask-live, read by server/test/askLiveScreens.test.ts too): wrapped
// hint lines, a Next row, "Chat about this" under the highlight, a scrolled list, sketches with notes, the review.
// The web copy of the parser must read every one the same way as the server's (the server re-checks every answer with its own).
const dir = path.join(import.meta.dirname, '../../../../server/test/fixtures');
const live = fs.readdirSync(path.join(dir, 'ask-live')).filter((f) => f.endsWith('.txt')).map((f) => [f.replace(/\.txt$/, ''), fs.readFileSync(path.join(dir, 'ask-live', f), 'utf8')] as const);
const old = ['ask-preview-screen.txt', 'ask-picker-screen.txt'].map((f) => [f, fs.readFileSync(path.join(dir, f), 'utf8')] as const);
// Screens with Claude Code's diff panel beside the conversation (server/test/sidePanel.test.ts reads them too).
const panel = fs.readdirSync(path.join(dir, 'side-panel')).filter((f) => f.endsWith('.txt')).map((f) => [`side-panel/${f}`, fs.readFileSync(path.join(dir, 'side-panel', f), 'utf8')] as const);
const opts = (...l: string[]) => l.map((label) => ({ label, description: label }));
const COLOR: AskQuestion = { question: 'Which color do you prefer?', header: 'Color', options: opts('Red', 'Green', 'Blue') };
const SIDES: AskQuestion = { question: 'Which sides do you want?', header: 'Sides', options: opts('Fries', 'Salad', 'Soup'), multiSelect: true };
const LAYOUT: AskQuestion = { question: 'Which layout?', header: 'Layout', options: opts('Left', 'Right', 'Top') };
const CHART: AskQuestion = { question: 'Which chart should the weather page open with? (each one works on phones)', options: opts('hourly-temperature', 'rain-chance-bars', 'wind-direction-rose', 'uv-index') };
const screen = (n: string) => live.find(([f]) => f === n)![1];

describe('parseAsk: real 2.1.311 screens', () => {
  it('there are captures to check', () => { expect(live.length).toBeGreaterThanOrEqual(20); });

  it('both parsers give the same result for every screen, and askMatches / askIsAbout agree', () => {
    for (const [name, text] of [...live, ...old, ...panel]) {
      const web = parseAsk(text), srv = server.parseAsk(text);
      expect(srv, name).toEqual(web);
      expect(server.stripSidePanel(text), name).toBe(stripSidePanel(text));
      expect(server.parsePrompt(text), name).toEqual(parsePrompt(text));
      for (const q of [COLOR, SIDES, LAYOUT, CHART]) {
        expect(server.askMatches(srv, q), `${name} / ${q.question}`).toBe(askMatches(web, q));
        expect(server.askIsAbout(srv, [q]), `${name} / ${q.question}`).toBe(askIsAbout(web, [q]));
      }
    }
  });

  it('reads the wrapped hint, the Next row, the Chat highlight, the scrolled list and the notes', () => {
    expect(parseAsk(screen('w72-type-wrapped'))).toMatchObject({ cursor: 4, question: 'Which color do you prefer?' });
    expect(parseAsk(screen('w80-type-wrapped'))).toMatchObject({ cursor: 4, other: { n: 4, label: '' } });
    expect(parseAsk(screen('w80-preview-wrapped'))).toMatchObject({ preview: true, cursor: 1 });
    expect(parseAsk(screen('w72-multi-next'))).toMatchObject({ multi: true, cursor: 'submit' });
    expect(parseAsk(screen('w72-on-chat'))!.cursor).toBe('chat');
    expect(parseAsk(screen('preview-on-chat'))!.cursor).toBe('chat');
    expect(parseAsk(screen('r16-scrolled-top'))).toMatchObject({ scrolled: true, other: null });
    expect(askMatches(parseAsk(screen('r16-scrolled-top')), CHART)).toBe(false);
    expect(parseAsk(screen('preview-notes-typed'))!.notes).toEqual({ editing: true, text: 'make the bar blue please' });
    expect(parseAsk(screen('w72-review-unanswered'))).toMatchObject({ kind: 'review', unanswered: true });
  });
});

describe('the diff panel beside the conversation (Claude Code 2.1.311)', () => {
  it("the question in the owner's screenshot reads with the panel open: the card shows instead of \"Answer it in the Terminal window\"", () => {
    const text = panel.find(([f]) => f === 'side-panel/w230-ask-cursor-1.txt')![1];
    const a = parseAsk(text)!;
    expect(a).toMatchObject({ kind: 'question', cursor: 1, other: { n: 3, label: '' } });
    expect(a.options.map((o) => o.label)).toEqual(['Leave it (Recommended)', 'Record the clip again']);
    expect(stripSidePanel(text)).not.toMatch(/files? changed|New file not yet staged|✕/);
  });
});
