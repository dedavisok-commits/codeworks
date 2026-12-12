import { describe, it, expect } from 'vitest';
import { isShort } from './shortWindow';
import { landOnCard } from '../views';

describe('a short window', () => {
  it('is measured on the window, and one with no height keeps the answer it had (a tab behind another)', () => {
    expect(isShort(300, 460, false)).toBe(true);
    expect(isShort(600, 460, true)).toBe(false);
    expect(isShort(0, 460, true)).toBe(true);
    expect(isShort(0, 460, false)).toBe(false);
  });
});

describe('landing on a question', () => {
  const list = (height: number, cardHeight: number | null, cardTop = 900) => {
    const el = document.createElement('div');
    Object.defineProperty(el, 'clientHeight', { value: height });
    Object.defineProperty(el, 'scrollHeight', { value: 2000 });
    if (cardHeight !== null) {
      const c = document.createElement('div');
      c.dataset.testid = 'question-card';
      Object.defineProperty(c, 'offsetHeight', { value: cardHeight });
      Object.defineProperty(c, 'offsetTop', { value: cardTop });
      el.appendChild(c);
    }
    return el;
  };

  it('a list with no height says so: it lands when it is shown', () => {
    const el = list(0, 300);
    expect(landOnCard(el)).toBe(false);
    expect(el.scrollTop).toBe(0);
  });

  it('a card taller than the list: its top, where the question is', () => {
    const el = list(200, 500);
    expect(landOnCard(el)).toBe(true);
    expect(el.scrollTop).toBe(892);
  });

  it('a box being typed in: its question above it when both fit, always clear of the Send bar', () => {
    const el = list(300, 800, 100);
    const card = el.firstElementChild as HTMLElement;
    const q = document.createElement('div');
    q.dataset.question = '';
    const box = document.createElement('input');
    Object.defineProperty(q, 'offsetTop', { value: 200 });
    Object.defineProperty(q, 'offsetParent', { value: card });
    Object.defineProperty(box, 'offsetTop', { value: 60, configurable: true });
    Object.defineProperty(box, 'offsetParent', { value: q });
    Object.defineProperty(box, 'offsetHeight', { value: 40 });
    Object.defineProperty(card, 'offsetParent', { value: el });
    q.appendChild(box); card.appendChild(q);
    document.body.appendChild(el);
    box.focus();
    landOnCard(el);
    expect(el.scrollTop).toBe(292);
    Object.defineProperty(box, 'offsetTop', { value: 500 }); // a question too tall to show with its box: the box wins
    landOnCard(el);
    expect(el.scrollTop).toBe(604);
    el.remove();
  });

  it('a card that fits, or none: the end', () => {
    const a = list(600, 300), b = list(600, null);
    landOnCard(a); landOnCard(b);
    expect(a.scrollTop).toBe(2000);
    expect(b.scrollTop).toBe(2000);
  });
});
