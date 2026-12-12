/** What the server sends for one recipe (server/src/features/connector-recipes/recipes.ts), read field by field. */
export interface RecipeView {
  id: string; title: string; summary: string; name: string; type: 'stdio' | 'http';
  blanks: Array<{ id: string; label: string; example: string }>;
  secrets: Array<{ kind: 'env' | 'header'; name: string; why: string }>;
  pin: { kind: string; what: string };
  safeSettings: string[]; stillCan: string[]; doesNotStop: string[];
  sendsOff: string; needs: string | null; signIn: string | null;
  cost: { tokens: number | null; measuredOn: string | null; claudeCode: string | null; note: string };
  checked: { on: string; by: string; against: string[] };
  docs: string;
}

const isObj = (x: unknown): x is Record<string, unknown> => !!x && typeof x === 'object' && !Array.isArray(x);
const str = (x: unknown) => (typeof x === 'string' ? x : '');
const strs = (x: unknown) => (Array.isArray(x) ? x.filter((v): v is string => typeof v === 'string') : []);

/** The list read field by field: an older server or a broken answer gives fewer recipes, never an error. */
export function cleanRecipes(x: unknown): RecipeView[] {
  const list = isObj(x) && Array.isArray(x.recipes) ? x.recipes : [];
  const out: RecipeView[] = [];
  for (const r of list) {
    if (!isObj(r) || typeof r.id !== 'string' || !r.id || typeof r.title !== 'string' || (r.type !== 'stdio' && r.type !== 'http')) continue;
    const cost = isObj(r.cost) ? r.cost : {};
    const pin = isObj(r.pin) ? r.pin : {};
    const checked = isObj(r.checked) ? r.checked : {};
    out.push({
      id: r.id, title: r.title, summary: str(r.summary), name: str(r.name), type: r.type,
      blanks: (Array.isArray(r.blanks) ? r.blanks : []).filter(isObj).filter((b) => typeof b.id === 'string').map((b) => ({ id: b.id as string, label: str(b.label) || (b.id as string), example: str(b.example) })),
      secrets: (Array.isArray(r.secrets) ? r.secrets : []).filter(isObj).filter((s) => typeof s.name === 'string').map((s) => ({ kind: s.kind === 'header' ? 'header' : 'env', name: s.name as string, why: str(s.why) })),
      pin: { kind: str(pin.kind), what: str(pin.what) },
      safeSettings: strs(r.safeSettings), stillCan: strs(r.stillCan), doesNotStop: strs(r.doesNotStop),
      sendsOff: str(r.sendsOff), needs: str(r.needs) || null, signIn: str(r.signIn) || null,
      cost: { tokens: typeof cost.tokens === 'number' ? cost.tokens : null, measuredOn: str(cost.measuredOn) || null, claudeCode: str(cost.claudeCode) || null, note: str(cost.note) },
      checked: { on: str(checked.on), by: str(checked.by), against: strs(checked.against) },
      docs: str(r.docs),
    });
  }
  return out;
}

/** The cost line in plain words: a number only with its date and Claude Code version, otherwise that it is not measured. */
export function costLine(c: RecipeView['cost']): string {
  if (c.tokens === null || !c.measuredOn) return 'Cost per turn: not measured yet.';
  return `Cost per turn: about ${c.tokens} tokens, measured ${c.measuredOn}${c.claudeCode ? ` with Claude Code ${c.claudeCode}` : ''}.`;
}

/** A fill from the server's `build` answer, read field by field (null when it is not usable). */
export function cleanFill(x: unknown) {
  const f = isObj(x) && isObj(x.form) ? x.form : null;
  if (!f || (f.type !== 'stdio' && f.type !== 'http') || !['user', 'local', 'project'].includes(str(f.scope))) return null;
  return {
    name: str(f.name), scope: f.scope as 'user' | 'local' | 'project', type: f.type as 'stdio' | 'http', commandLine: str(f.commandLine), url: str(f.url), project: str(f.project),
    secretRows: (Array.isArray(f.secretRows) ? f.secretRows : []).filter(isObj).filter((s) => typeof s.name === 'string').map((s) => ({ kind: (s.kind === 'header' ? 'header' : 'env') as 'env' | 'header', name: s.name as string })),
  };
}
