import { useMemo, useState } from 'react';
import { Field, Input, Select, makeStyles, mergeClasses } from '@fluentui/react-components';
import { categoryValue, countCategories, hasTitle, isCategoryName, nextNumber, titleParts, withCategory, type IdeaSort, type IdeaViewChoice } from './ideaView';

/**
 * The two picks over a list of ideas (Future ideas window, the Plan window's Idea column): which category shows and how the
 * list is sorted; and the Category field of the forms that add and edit an idea. Picks only change what shows. The field
 * changes the form's title, the one place a category is kept, so what it does shows in the Title box.
 */

const useStyles = makeStyles({
  // Its lists never set the window's smallest width (`contain`): a window can be as narrow as 260 px, and they shrink and wrap to fit it.
  picks: { display: 'flex', flexWrap: 'wrap', gap: '6px', minWidth: 0, flexShrink: 0, contain: 'inline-size' },
  /** In a bar, side by side with other things. */
  inBar: { flex: '1 1 380px', maxWidth: '530px' },
  pick: { flex: '1 1 150px', minWidth: 0, maxWidth: '260px' },
  // Wide enough for "Work required, smallest first" in full; two lists that don't fit side by side wrap.
  sort: { flex: '1 1 225px', minWidth: 0, maxWidth: '260px' },
  newRow: { display: 'grid', gap: '6px' },
});

/** The category filter. A category no idea has any more stays pickable, with 0, so a remembered filter never hides what it is doing. */
export function CategoryPick({ ideas, view, onView, className }: { ideas: ReadonlyArray<{ title: string }>; view: IdeaViewChoice; onView(v: IdeaViewChoice): void; className?: string }) {
  const { categories, none } = useMemo(() => countCategories(ideas), [ideas]);
  const on = view.category.startsWith('c:') ? view.category.slice(2) : null;
  const known = on === null ? null : categories.find((c) => c.name.toLowerCase() === on.toLowerCase());
  // A list with no categories has nothing to pick, unless the window was left showing one.
  if (!categories.length && view.category === 'all') return null;
  return (
    <Select size="small" className={className} value={known ? categoryValue(known.name) : view.category} aria-label="Category filter" data-testid="ideas-category"
      title="Show one category. This only changes what shows here, never the list." onChange={(_, d) => onView({ ...view, category: d.value })}>
      <option value="all">{`All categories (${ideas.length})`}</option>
      {categories.map((c) => <option key={c.name} value={categoryValue(c.name)}>{`${c.name} (${c.count})`}</option>)}
      {on !== null && !known && <option value={view.category}>{`${on} (0)`}</option>}
      <option value="none">{`No category (${none})`}</option>
    </Select>
  );
}

export function SortPick({ view, onView, className }: { view: IdeaViewChoice; onView(v: IdeaViewChoice): void; className?: string }) {
  return (
    <Select size="small" className={className} value={view.sort} aria-label="Sort ideas" data-testid="ideas-sort"
      title="Sort what shows here. This never changes the order of the list itself." onChange={(_, d) => onView({ ...view, sort: d.value as IdeaSort })}>
      <option value="mine">My order</option>
      <option value="work">Work required, smallest first</option>
    </Select>
  );
}

export function IdeaViewPicks({ ideas, view, onView, inBar }: { ideas: ReadonlyArray<{ title: string }>; view: IdeaViewChoice; onView(v: IdeaViewChoice): void; inBar?: boolean }) {
  const s = useStyles();
  return (
    <div className={mergeClasses(s.picks, inBar && s.inBar)} data-testid="ideas-picks">
      <CategoryPick ideas={ideas} view={view} onView={onView} className={s.pick} />
      <SortPick view={view} onView={onView} className={s.sort} />
    </div>
  );
}

const NEW = 'new';

/**
 * The Category field of an idea's form. It writes the category into `title` as the form goes (`onTitle`), so there is one
 * thing to save and nothing new to keep across a reload. Picking from a list needs no typing (on the tablet, no keyboard
 * over the form); New category… opens a box for the name.
 */
export function CategoryField({ title, onTitle, ideas, disabled }: { title: string; onTitle(t: string): void; ideas: ReadonlyArray<{ title: string }>; disabled?: boolean }) {
  const s = useStyles();
  const [typing, setTyping] = useState<string | null>(null);
  /** The category the title had when New category… was picked: a name that can't be used leaves it as it was. */
  const [before, setBefore] = useState('');
  const { names, next } = useMemo(() => ({ names: countCategories(ideas).categories.map((c) => c.name), next: nextNumber(ideas) }), [ideas]);
  const now = titleParts(title)?.category ?? '';
  const known = names.find((n) => n.toLowerCase() === now.toLowerCase());
  const bad = typing !== null && !!typing.trim() && !isCategoryName(typing);
  const name = (t: string) => {
    setTyping(t);
    // A name that can't be read back never stays half in the title (typing "Bad: name" would leave "Bad · …").
    onTitle(withCategory(title, isCategoryName(t) ? t : before, next));
  };
  return (
    <div className={s.newRow}>
      <Field label="Category" hint="Optional. It is saved at the start of the title, as Category · 4. Title">
        <Select value={typing !== null ? NEW : now ? categoryValue(known ?? now) : ''} disabled={disabled} aria-label="Idea category" data-testid="idea-category"
          onChange={(_, d) => {
            if (d.value === NEW) { setBefore(now); setTyping(''); return; }
            setTyping(null);
            onTitle(withCategory(title, d.value.slice(2), next));
          }}>
          <option value="">No category</option>
          {names.map((n) => <option key={n} value={categoryValue(n)}>{n}</option>)}
          {now && !known && <option value={categoryValue(now)}>{now}</option>}
          <option value={NEW}>New category…</option>
        </Select>
      </Field>
      {typing !== null && (
        <Field label="New category's name" validationState={bad ? 'error' : 'none'} validationMessage={bad ? 'Use a short name: it starts with a letter, up to 4 words and 32 characters, with no colon or ·.' : undefined}>
          <Input autoFocus value={typing} disabled={disabled} aria-label="New category name" data-testid="idea-category-new" onChange={(_, d) => name(d.value)} />
        </Field>
      )}
    </div>
  );
}

/** The title an Add form starts with: under a filter on a category, that category, so the new idea isn't hidden by the view it was added in. */
export function startTitle(category: string, ideas: ReadonlyArray<{ title: string }>): string {
  return category.startsWith('c:') ? withCategory('', category.slice(2), nextNumber(ideas)) : '';
}

/** A title waiting for its words puts the caret after the category, not in front of it. */
export function caretToEnd(e: React.FocusEvent<HTMLInputElement>) {
  const v = e.target.value;
  if (v && !hasTitle(v)) e.target.setSelectionRange(v.length, v.length);
}
