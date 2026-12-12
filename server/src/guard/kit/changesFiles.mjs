// Which tool calls change files: the edit tools always, Bash unless the command clearly only reads. Plain JavaScript with no
// imports (a guard kit file); the bridge mod gets a generated copy in hooks/kit/.
// Used by the bridge mod (checklist, Done gate) and the Learning dial.
/** Tools that always change files: a turn that used one did work the checklist should show. */
export const CHANGING_TOOLS = new Set(['Edit', 'Write', 'MultiEdit', 'NotebookEdit']);

/** Commands that only read (when nothing is redirected into a file); anything else run through Bash counts as a change. */
const READ_ONLY = new Set([
  'ls', 'cat', 'head', 'tail', 'grep', 'egrep', 'fgrep', 'rg', 'wc', 'pwd', 'echo', 'printf', 'stat', 'file', 'which', 'type',
  'du', 'df', 'tree', 'sort', 'uniq', 'cut', 'tr', 'diff', 'cmp', 'jq', 'date', 'whoami', 'id', 'uname', 'realpath', 'readlink',
  'basename', 'dirname', 'true', 'false', 'test', '[', 'nl', 'column', 'cd', 'ps', 'pgrep', 'free', 'uptime', 'printenv',
  'hostname', 'md5sum', 'sha1sum', 'sha256sum', 'git',
]);
/** git subcommands that only read. */
const GIT_READ = new Set([
  'status', 'log', 'diff', 'show', 'blame', 'ls-files', 'ls-tree', 'rev-parse', 'rev-list', 'grep', 'describe', 'shortlog',
  'cat-file', 'show-ref', 'merge-base', 'name-rev', 'whatchanged', 'count-objects', 'check-ignore', 'help', 'version',
]);
const FIND_ACTS = new Set(['-delete', '-exec', '-execdir', '-ok', '-okdir', '-fprint', '-fprint0', '-fprintf', '-fls']);
/** xargs options that take the next word as their value. */
const XARGS_VALUE = new Set(['-I', '-n', '-P', '-d', '-L', '-s', '-E', '-a']);

function gitReadOnly(args) {
  let k = 0;
  while (k < args.length && args[k].startsWith('-')) {
    const a = args[k];
    if (a === '-C' || a === '--git-dir' || a === '--work-tree') k += 2;
    else if (a === '--no-pager' || a === '-P' || a === '--no-optional-locks' || a.startsWith('--git-dir=') || a.startsWith('--work-tree=')) k++;
    else return false; // -c can set a config that runs commands
  }
  const sub = args[k];
  const rest = args.slice(k + 1);
  if (sub === undefined || rest.some(a => a.startsWith('--output') || a === '-o')) return false;
  // git grep -O / --open-files-in-pager runs a program on the matches.
  if (sub === 'grep' && rest.some(a => /^-[^-]*O/.test(a) || a.startsWith('--open-files-in-pager'))) return false;
  if (GIT_READ.has(sub)) return true;
  // Without a name these only list; with one they create, rename or delete.
  if (sub === 'branch') return rest.every(a => a.startsWith('-') && !/^-(d|D|m|M|c|C|f|u)$|^--(delete|move|copy|force|set-upstream|unset-upstream|edit-description)/.test(a));
  if (sub === 'remote') return rest.every(a => a === '-v' || a === '--verbose') || rest[0] === 'get-url' || rest[0] === 'show';
  if (sub === 'stash') return rest[0] === 'list' || rest[0] === 'show';
  if (sub === 'config') return rest.some(a => a === '--get' || a === '--get-all' || a === '--get-regexp' || a === '--list' || a === '-l');
  return false;
}

/**
 * Whether a sed script (or an option holding one) has a w, W or e command, or an s command whose flags include w or e (s/a/b/gw file).
 * One pass over the text; fails closed on a script it cannot read.
 */
function sedWrites(script) {
  if (/(^|[;{}\s\d$/])[wWe](\s|$)/.test(script)) return true;
  for (let i = 0; i + 1 < script.length; i++) {
    if (script[i] !== 's' || /[A-Za-z0-9\s\\]/.test(script[i + 1])) continue;
    const d = script[i + 1];
    let seen = 0;
    let j = i + 2;
    for (; j < script.length && seen < 2; j++) {
      if (script[j] === '\\') j++;
      else if (script[j] === d) seen++;
    }
    if (seen < 2) continue;
    let flags = '';
    while (j < script.length && /[A-Za-z0-9]/.test(script[j])) flags += script[j++];
    if (/[weW]/.test(flags)) return true;
  }
  return false;
}

/**
 * The sed scripts among a command's arguments: the values of -e / --expression (also written attached: -es/a/b/, --expression=...),
 * or, when there is none, the first word that is not an option. File names after the script are not scripts.
 */
function sedScripts(args) {
  const out = [];
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if ((!a.startsWith('--') && /^-[^-]*e$/.test(a)) || a === '--expression') { if (i + 1 < args.length) out.push(args[++i]); } else if (a.startsWith('--expression=')) out.push(a.slice(13));
    else if (/^-[^-]*e./.test(a) && !a.startsWith('--')) out.push(a.slice(a.indexOf('e') + 1));
  }
  if (!out.length) { const first = args.find(a => !a.startsWith('-')); if (first !== undefined) out.push(first); }
  return out;
}

/** One simple command (its words, quotes removed): true when it only reads. */
function readOnlyWords(w) {
  let k = 0;
  while (k < w.length && /^[A-Za-z_][A-Za-z0-9_]*=/.test(w[k])) k++;
  const cmd = w[k];
  const args = w.slice(k + 1);
  if (cmd === undefined) return true;
  if (!READ_ONLY.has(cmd) && cmd !== 'sed' && cmd !== 'find' && cmd !== 'xargs') return false;
  if (cmd === 'git') return gitReadOnly(args);
  if (cmd === 'find') return !args.some(a => FIND_ACTS.has(a));
  // sort: --output / -o write a file; --compress-program runs a program; -T / --temporary-directory write temporary files there.
  if (cmd === 'sort') return !args.some(a => /^-[^-]*[oT]/.test(a) || a.startsWith('--output') || a.startsWith('--compress-program') || a.startsWith('--temporary-directory'));
  if (cmd === 'tree') return !args.some(a => /^-[^-]*o/.test(a) || a.startsWith('--output'));
  // rg: --pre and --pre-glob run a program on each file.
  if (cmd === 'rg') return !args.some(a => a === '--pre' || a.startsWith('--pre=') || a.startsWith('--pre-glob'));
  // sed only prints with -n and no -i; a w/W/e command in the script would write or run something.
  if (cmd === 'sed') return args.some(a => a === '-n' || a === '--quiet' || a === '--silent' || /^-[^-]*n/.test(a)) && !args.some(a => /^-[^-]*[if]|^--in-place|^--file/.test(a)) && sedScripts(args).every(t => !sedWrites(t));
  if (cmd === 'xargs') {
    let j = 0;
    while (j < args.length && args[j].startsWith('-')) j += XARGS_VALUE.has(args[j]) ? 2 : 1;
    return j < args.length && readOnlyWords(args.slice(j));
  }
  return true;
}

/**
 * Whether a Bash command clearly only reads (ls, cat, grep, git status/log/diff, sed -n …): every command in it is one
 * of those, nothing is redirected into a file (except /dev/null), and nothing is substituted ($(…), `…`, <(…)), which
 * could run anything. When in doubt it is not read-only, so the turn counts as having changed things.
 */
export function isReadOnlyCommand(command) {
  const segs = [[]];
  let word = '';
  let inWord = false;
  let q = '';
  const end = () => { if (inWord) segs[segs.length - 1].push(word); word = ''; inWord = false; };
  const split = () => { end(); if (segs[segs.length - 1].length) segs.push([]); };
  const n = command.length;
  for (let i = 0; i < n; i++) {
    const c = command[i];
    if (q === "'") { if (c === "'") q = ''; else word += c; continue; }
    if (q === '"') {
      if (c === '"') q = '';
      else if (c === '`' || (c === '$' && command[i + 1] === '(')) return false;
      else if (c === '\\' && i + 1 < n) word += command[++i];
      else word += c;
      continue;
    }
    if (c === '\\') { if (command[i + 1] === '\n') i++; else if (i + 1 < n) { word += command[++i]; inWord = true; } continue; }
    if (c === "'" || c === '"') { q = c; inWord = true; continue; }
    if (c === '`' || (c === '$' && command[i + 1] === '(') || ((c === '<' || c === '>') && command[i + 1] === '(')) return false;
    if (c === '#' && !inWord) { while (i + 1 < n && command[i + 1] !== '\n') i++; continue; }
    if (c === '>' || (c === '&' && command[i + 1] === '>')) {
      if (c === '&') i++;
      else if (inWord && /^\d+$/.test(word)) { word = ''; inWord = false; } // 2>…: the fd number isn't a word
      end();
      let j = i + 1;
      if (command[j] === '>' || command[j] === '|') j++;
      if (command[j] === '&' && /[\d-]/.test(command[j + 1] ?? '')) { j++; while (/[\d-]/.test(command[j] ?? '')) j++; i = j - 1; continue; } // >&2, 2>&1
      while (command[j] === ' ' || command[j] === '\t') j++;
      let target = '';
      while (j < n && !/[\s;&|<>()]/.test(command[j])) target += command[j++];
      if (target !== '/dev/null') return false;
      i = j - 1;
      continue;
    }
    if (c === '&' || c === '|') { if (command[i + 1] === c) i++; split(); continue; }
    if (c === ';' || c === '\n' || c === '(' || c === ')') { split(); continue; }
    if (c === ' ' || c === '\t' || c === '\r') { end(); continue; }
    word += c;
    inWord = true;
  }
  if (q) return false;
  end();
  return segs.every(readOnlyWords);
}

/** Whether a tool call changed (or may have changed) files: the edit tools always, Bash unless it clearly only read. */
export function changesFiles(tool, input) {
  if (CHANGING_TOOLS.has(tool)) return true;
  if (tool !== 'Bash') return false;
  const command = input?.command;
  return typeof command !== 'string' || !isReadOnlyCommand(command);
}
