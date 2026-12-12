import type { On } from 'claude-code'

import { KEYWORDS, base, parse } from '../kit/bashWords.mjs'
import { call, isOn, withTimeout, type BridgePart } from './kit.ts'

/**
 * Secret scan on the way out (server: server/src/features/secret-scan/). Before a shell command that runs `git commit`
 * or `git push`, this part reads the command with the guard kit's Bash reader (kit/bashWords.mjs, the one reader the mod has),
 * and asks CodeWorks (/api/mod/secret-scan/check) to read what would go out. CodeWorks answers 'go', or 'deny' with a text that
 * names each finding (rule, file, line, fingerprint) and never a value; the command is then refused with that text.
 *
 * It also sends the folder the command runs git in (the session's folder, or what a leading `cd`, `pushd`, `git -C` or `env -C` named),
 * which CodeWorks accepts only inside the project (an own copy under .worktrees is). It only lets the command go as it would have, or refuses it. It fails shut once the feature is on: an answer that does not
 * come, or comes badly, refuses a commit or push it read ("try again"); the feature off, or CodeWorks not yet having said which
 * features are on, lets it go. A command the reader cannot read but that names git and commit or push is scanned as a commit
 * of everything and a push, never waved through. It is not a sandbox: it reads command text, so a script that commits, a git
 * alias or a program it cannot see gets past it (Help says so). The matcher `{ tool: 'Bash', command: /\bgit\b/ }` is its own:
 * the other PreToolUse parts' are `{ tool: 'Bash' }`, `{ tool: ['Bash'] }` and `{ tool: /^Bash$/ }`; it also keeps this part
 * from running on commands that do not mention git. Order 392: after the risky-action approval (390) and before the
 * New-package check (395).
 */
export const part: BridgePart = { id: 'secret-scan', feature: 'secret-scan', order: 392 }

/** The longest the answer is waited for (CodeWorks' own deadline is 25 s). */
export const CHECK_MS = 30_000
const FAIL = "CodeWorks didn't answer the secret scan of this git command, so it was not run. Try the same command again in a moment; if it keeps failing, tell the owner."

export type Act = {
  action: 'commit' | 'push' | 'alias'
  all: boolean
  /** The folder git runs in (relative to the session's folder, or absolute). */
  dir?: string
  /** A GIT_INDEX_FILE the command sets. */
  index?: string
  /** The command stages files (git add, rm, mv) or may; untracked files past a limit then refuse the action. */
  stages?: boolean
  /** For an alias act: the git command name that is not one git ships (CodeWorks looks up whether it is an alias). */
  name?: string
  /** The git folder, work tree and common folder the command names (--git-dir, --work-tree, GIT_DIR, GIT_WORK_TREE, GIT_COMMON_DIR), like dir. */
  gitDir?: string
  workTree?: string
  commonDir?: string
}
/** What the bridge sends for a command it could not read exactly: CodeWorks refuses it (fail shut). */
export type Marker = { action: 'unreadable'; all: false; why: string }
export type Found = { acts: Array<Act | Marker>; unreadable: boolean; stages: boolean }
type Raw = { acts: Act[]; unreadable: boolean; stages: boolean; /** Why the marker goes, when the reader knows exactly. */ why?: string }

const WRAPPERS: Record<string, { withArg: string; skip?: number }> = {
  sudo: { withArg: 'ughpCrtDRT' }, doas: { withArg: 'uC' }, env: { withArg: 'uCS' }, command: { withArg: '' }, builtin: { withArg: '' }, exec: { withArg: 'a' }, nohup: { withArg: '' }, time: { withArg: 'fo' },
  stdbuf: { withArg: 'ioe' }, nice: { withArg: 'n' }, ionice: { withArg: 'cnp' }, timeout: { withArg: 'ks', skip: 1 }, xargs: { withArg: 'aEeIiLlnPsd' },
  flock: { withArg: 'wEn', skip: 1 }, watch: { withArg: 'ndp' }, setsid: { withArg: '' }, chronic: { withArg: '' },
}
const SHELLS = /^(bash|sh|dash|zsh|ksh|ash)$/
/** git's own options (before the command) that take the next word as their value. */
const GIT_WITH_VALUE = new Set(['-C', '-c', '--git-dir', '--work-tree', '--namespace', '--exec-path', '--super-prefix', '--config-env', '--attr-source'])
/** `git commit` options that take the next word as their value (-S and --gpg-sign take theirs attached, if any). */
const COMMIT_WITH_VALUE = new Set(['-m', '-F', '-C', '-c', '-t', '--message', '--file', '--author', '--date', '--template', '--reedit-message', '--reuse-message', '--fixup', '--squash', '--cleanup', '--trailer'])
/** The commands git ships: any other name after `git` may be an alias, and CodeWorks looks it up. */
const KNOWN = new Set(('add am annotate apply archive bisect blame branch bundle cat-file check-attr checkout cherry cherry-pick clean clone commit config count-objects describe diff difftool fetch for-each-ref format-patch fsck gc grep help init log ls-files ls-remote ls-tree merge merge-base mergetool mv name-rev notes pull push range-diff rebase reflog remote repack replace reset restore rev-list rev-parse revert rm shortlog show show-branch sparse-checkout stash status submodule switch tag update-index update-ref var version whatchanged worktree').split(' '))
const MAX_DEPTH = 8
/** A `git` word followed, in the same simple command, by a whole `commit` or `push` word (not a branch name like fix-push). */
const GIT_OUT = /\bgit\b[^;&|\n]{0,400}?\s(?:commit|push)(?=[\s;&|)'"`]|$)/g
/** Does this text hold `git … commit` or `git … push`? */
const namesGitOut = (t: string): boolean => { GIT_OUT.lastIndex = 0; return GIT_OUT.test(t.slice(0, 64 * 1024)) }
/** git settings whose value is a program git runs on its own (hooks, the file-system monitor): never readable here. */
const RUNS_PROGRAM_KEY = /^core\.(?:hookspath|fsmonitor)$/i

/**
 * Settings that may run a commit or push where the reader can't see (fail shut): a shell variable or environment setting whose value
 * holds `git … commit|push` (then `$x`, `eval "$cmd"`, `bash -c "$cmd"`, GIT_EDITOR, EDITOR or GIT_PAGER could run it), or one that
 * names core.hooksPath or core.fsmonitor for git (GIT_CONFIG_KEY_<n>). Takes NAME=value words; others are left alone.
 */
function settingsRun(tokens: string[], out: Raw): boolean {
  for (const t of tokens) {
    const m = /^([A-Za-z_][A-Za-z0-9_]*)=([\s\S]*)$/.exec(t)
    if (!m) continue
    if (namesGitOut(m[2])) { out.unreadable = true; out.why ??= `the setting ${m[1].slice(0, 40)} holds git commit or git push, which may run where the reader can't follow`; return true }
    if (/^GIT_CONFIG_KEY_\d+$/.test(m[1]) && RUNS_PROGRAM_KEY.test(m[2].trim())) { out.unreadable = true; out.why ??= `the setting ${m[1]} names ${m[2].trim().slice(0, 40)}, which runs a program of its own`; return true }
  }
  return false
}

type Word = { text: string; subs: Cmd[][] }
type Cmd = { words: Word[]; heredocs: string[]; herestrings: string[]; subs?: Cmd[][]; /** Set by the reader: a lone `cat` whose output is a git commit's message. */ messageCat?: boolean }
/** What the environment says about where git works: GIT_DIR, GIT_WORK_TREE, GIT_COMMON_DIR and GIT_INDEX_FILE, as written. */
type GitEnv = { gitDir?: string; workTree?: string; commonDir?: string; index?: string }
/** Where the commands read so far run: the folder a `cd` last named (relative to the session's), and the GIT_* settings made so far. */
type Where = { dir: string; env: GitEnv }

const join = (dir: string, v: string): string => (v.startsWith('/') || !dir ? v : `${dir.replace(/\/$/, '')}/${v}`)

const ENV_KEY: Record<string, keyof GitEnv> = { GIT_DIR: 'gitDir', GIT_WORK_TREE: 'workTree', GIT_COMMON_DIR: 'commonDir', GIT_INDEX_FILE: 'index' }

/** The GIT_DIR, GIT_WORK_TREE, GIT_COMMON_DIR and GIT_INDEX_FILE settings among these words (NAME=value), on top of `into`. */
function envOf(tokens: string[], into: GitEnv): GitEnv {
  const e: GitEnv = { ...into }
  for (const t of tokens) {
    const m = /^(GIT_DIR|GIT_WORK_TREE|GIT_COMMON_DIR|GIT_INDEX_FILE)=(.*)$/.exec(t)
    if (m) e[ENV_KEY[m[1]]] = m[2]
  }
  return e
}

function skip(words: string[], from: number, withArg: string): number {
  let i = from
  while (i < words.length) {
    const w = words[i]
    if (w === '--') return i + 1
    if (/^[A-Za-z_][A-Za-z0-9_]*=/.test(w)) { i++; continue }
    if (w.startsWith('--')) { i++; continue }
    if (!w.startsWith('-') || w === '-') return i
    const k = [...w.slice(1)].findIndex(c => withArg.includes(c))
    i += k >= 0 && k === w.length - 2 ? 2 : 1
  }
  return i
}

function gitWords(a: string[], out: Raw, st: Where, env: GitEnv): void {
  let k = 0
  let at = st.dir
  const opt: { gitDir?: string; workTree?: string } = {}
  while (k < a.length && a[k].startsWith('-')) {
    const w = a[k]
    // A setting given to git for this run (-c name=value, --config-env name=ENV): a value that runs git commit or push (core.editor,
    // core.pager, core.sshCommand...), or a hooks folder or file-system monitor (programs git runs itself), can't be followed.
    const setting = w === '-c' || w === '--config-env' ? a[k + 1] ?? '' : w.startsWith('--config-env=') ? w.slice(13) : w.startsWith('-c') && w.length > 2 ? w.slice(2) : null
    if (setting !== null) {
      const key = setting.split('=')[0] ?? ''
      if (RUNS_PROGRAM_KEY.test(key)) { out.unreadable = true; out.why ??= `git is given ${key.slice(0, 40)}, which runs a program of its own`; return }
      if (namesGitOut(setting)) { out.unreadable = true; out.why ??= `git is given a setting (${key.slice(0, 40)}) that holds git commit or git push`; return }
    }
    if (w === '-C' && k + 1 < a.length) at = join(at, a[k + 1])
    else if (w === '--git-dir' && k + 1 < a.length) opt.gitDir = join(at, a[k + 1])
    else if (w === '--work-tree' && k + 1 < a.length) opt.workTree = join(at, a[k + 1])
    else if (w.startsWith('--git-dir=')) opt.gitDir = join(at, w.slice(10))
    else if (w.startsWith('--work-tree=')) opt.workTree = join(at, w.slice(12))
    k += GIT_WITH_VALUE.has(w) ? 2 : 1
  }
  const sub = a[k]
  if (sub === undefined) return
  // Relative GIT_* values are read from the folder git ends up in (after its -C), as git reads them; the options win over them.
  const gitDir = opt.gitDir ?? (env.gitDir !== undefined ? join(at, env.gitDir) : undefined)
  const workTree = opt.workTree ?? (env.workTree !== undefined ? join(at, env.workTree) : undefined)
  const commonDir = env.commonDir !== undefined ? join(at, env.commonDir) : undefined
  const where = {
    dir: at,
    ...(env.index !== undefined ? { index: env.index } : {}),
    ...(gitDir !== undefined ? { gitDir } : {}), ...(workTree !== undefined ? { workTree } : {}), ...(commonDir !== undefined ? { commonDir } : {}),
  }
  // git's own ways to run any command (a shell command per submodule, after each rebased commit, at each bisect step): what they run
  // can't be read here, so the marker goes.
  const after = a.slice(k + 1)
  const runsCommand = (sub === 'submodule' && after.includes('foreach'))
    || (sub === 'rebase' && after.some(w => w === '--exec' || w.startsWith('--exec=') || /^-[A-Za-z]*x/.test(w)))
    || (sub === 'bisect' && after[0] === 'run')
  if (runsCommand) { out.unreadable = true; out.why ??= `git ${sub} runs a command of its own, which the reader can't follow`; return }
  // git config stores a setting for later git commands: one that runs git commit or push (core.editor 'git push'), or a hooks folder or
  // file-system monitor, can't be followed.
  if (sub === 'config' && (namesGitOut(after.join(' ')) || after.some(w => RUNS_PROGRAM_KEY.test(w.split('=')[0])))) { out.unreadable = true; out.why ??= 'git config is given a setting that runs a program or holds git commit or git push'; return }
  if (sub === 'push') { out.acts.push({ action: 'push', all: false, ...where }); return }
  if (sub === 'add' || sub === 'rm' || sub === 'mv') { out.stages = true; return }
  if (sub !== 'commit') {
    if (!KNOWN.has(sub) && /^[A-Za-z]/.test(sub)) out.acts.push({ action: 'alias', all: false, name: sub, ...where })
    return
  }
  const rest = a.slice(k + 1)
  let all = false
  for (let i = 0; i < rest.length; i++) {
    const w = rest[i]
    if (w === '--') { all = all || i + 1 < rest.length; break }
    if (COMMIT_WITH_VALUE.has(w)) { i++; continue }
    if (w === '--all' || w === '--only' || w === '--include' || /^-[A-Za-z]*[aoi][A-Za-z]*$/.test(w)) { all = true; continue }
    if (!w.startsWith('-')) all = true // a path: its working-tree changes are committed
  }
  out.acts.push({ action: 'commit', all, ...where })
}

function words(all: string[], c: Cmd, out: Raw, depth: number, st: Where): void {
  if (depth > MAX_DEPTH) { out.unreadable = true; return }
  let i = 0
  while (i < all.length && (/^[A-Za-z_][A-Za-z0-9_]*=/.test(all[i]) || KEYWORDS.has(all[i]))) i++ // VAR=value, then shell words like if, then, do, {
  const prefix = envOf(all.slice(0, i), st.env)
  if (settingsRun(all.slice(0, i), out)) return
  if (i >= all.length) { st.env = prefix; return } // only assignments: the settings last for the commands after
  const prog = base(all[i])
  const a = all.slice(i + 1)
  if (prog === 'cd' || prog === 'pushd') { const t = a.find(x => !x.startsWith('-')); if (t) st.dir = join(st.dir, t); return }
  if (prog === 'export' || prog === 'declare' || prog === 'typeset' || prog === 'readonly' || prog === 'local') { if (settingsRun(a, out)) return; st.env = envOf(a, st.env); return }
  if (Object.hasOwn(WRAPPERS, prog)) {
    let dir = st.dir
    if (prog === 'env') { const k = a.findIndex(x => x === '-C' || x === '--chdir'); if (k >= 0 && a[k + 1]) dir = join(dir, a[k + 1]) }
    const from = skip(all, i + 1, WRAPPERS[prog].withArg) + (WRAPPERS[prog].skip ?? 0)
    if (settingsRun(all.slice(i + 1, from), out)) return
    if (from < all.length) words(all.slice(from), c, out, depth + 1, { dir, env: envOf(all.slice(i + 1, from), prefix) })
    return
  }
  if (SHELLS.test(prog) || prog === 'eval') {
    if (prog === 'eval') { line(a.join(' '), out, depth + 1, { dir: st.dir, env: prefix }); return }
    const k = a.findIndex(x => /^-[A-Za-z]*c[A-Za-z]*$/.test(x))
    if (k >= 0) { line(a[k + 1] ?? '', out, depth + 1, { dir: st.dir, env: prefix }); return }
    for (const t of [...c.heredocs, ...c.herestrings]) line(t, out, depth + 1, { dir: st.dir, env: prefix })
    return
  }
  if (prog === 'script') { const k = a.findIndex(x => /^-[A-Za-z]*c$/.test(x)); if (k >= 0 && a[k + 1]) line(a[k + 1], out, depth + 1, { dir: st.dir, env: prefix }); return }
  if (prog === 'find') {
    for (let k = 0; k < a.length; k++) {
      if (/^-(exec|execdir|ok|okdir)$/.test(a[k])) { let e = k + 1; while (e < a.length && a[e] !== ';' && a[e] !== '+' && a[e] !== '\\;') e++; words(a.slice(k + 1, e), c, out, depth + 1, { dir: st.dir, env: prefix }); k = e }
    }
    return
  }
  if (prog === 'git') { gitWords(a, out, st, prefix); return }
  // A program named by a variable or a command's output ($g push): which program it is can't be read, so a commit or push there can't be either.
  if (/[$`]/.test(all[i]) && a.some(x => x === 'commit' || x === 'push')) { out.unreadable = true; return }
  // A program the reader doesn't open (python -c, ssh host '...', make, a quoted "git push" as one word): if its words, heredocs or
  // herestrings hold `git … commit` or `git … push`, it may run them where the reader can't see, so the marker goes. Substitutions
  // ($(...)) are not in these texts: the reader walks them itself.
  if (c.messageCat) return // `git commit -m "$(cat <<'EOF' … EOF)"`: the message's own text, given to git as words
  for (const t of [all.slice(i).join(' '), ...c.heredocs, ...c.herestrings]) {
    if (namesGitOut(t)) { out.unreadable = true; out.why ??= `${prog.slice(0, 40)} is given git commit or git push to run, which the reader can't follow`; return }
  }
}

/**
 * Is word `j` of this command the message of a plain `git … commit` (the word after -m or --message, or -m… / --message=… itself)?
 * Only then is a lone `cat` inside it (the usual `-m "$(cat <<'EOF' … EOF)"`) taken as message text rather than as a program fed words.
 */
function isCommitMessage(texts: string[], j: number): boolean {
  let i = 0
  while (i < texts.length && (/^[A-Za-z_][A-Za-z0-9_]*=/.test(texts[i]) || KEYWORDS.has(texts[i]))) i++
  if (base(texts[i] ?? '') !== 'git') return false
  const sub = texts.indexOf('commit', i + 1)
  if (sub < 0 || sub >= j) return false
  const w = texts[j], prev = texts[j - 1]
  return prev === '-m' || prev === '--message' || (w.startsWith('-m') && w.length > 2) || w.startsWith('--message=')
}

function cmds(list: Cmd[], out: Raw, depth: number, st: Where): void {
  for (const c of list) {
    const texts = c.words.map(w => w.text)
    words(texts, c, out, depth, st)
    c.words.forEach((w, j) => {
      const message = w.subs.length > 0 && isCommitMessage(texts, j)
      for (const s of w.subs) {
        // A lone `cat` (one command, no pipe) giving a commit its message: its heredoc is the message, not a script.
        if (message && s.length === 1 && base(s[0].words[0]?.text ?? '') === 'cat' && s[0].words.length === 1) s[0].messageCat = true
        cmds(s, out, depth + 1, { dir: st.dir, env: st.env })
      }
    })
    for (const s of c.subs ?? []) cmds(s, out, depth + 1, { dir: st.dir, env: st.env })
  }
}

function line(text: string, out: Raw, depth: number, st: Where): void {
  if (depth > MAX_DEPTH) { out.unreadable = true; return }
  cmds(parse(text) as Cmd[], out, depth, st)
}

/**
 * The commits and pushes a command runs, each with the folder it runs in. What the reader can't follow (a variable for the program, a
 * program it doesn't open given git commit or git push, git's own command runners, a reader that gave up) sends the marker CodeWorks
 * refuses; a git command git doesn't ship is asked about as an alias. Never throws.
 */
/** The most actions sent (CodeWorks reads this many; past it the marker goes instead, and it refuses). */
export const MAX_ACTS = 8

export function gitActions(command: unknown): Found {
  const raw: Raw = { acts: [], unreadable: false, stages: false }
  const out: Found = { acts: [], unreadable: false, stages: false }
  if (typeof command !== 'string' || !command) return out
  if (command.length > 64 * 1024) {
    out.unreadable = true
    out.acts = [{ action: 'unreadable', all: false, why: 'the command is too long to read' }]
    return out
  }
  const text = command
  try { line(text, raw, 0, { dir: '', env: {} }) } catch { raw.unreadable = true }
  out.unreadable = raw.unreadable
  out.stages = raw.stages
  // Fail shut on what the reader could not follow: a reader that gave up or nests too deep, a variable for the program, git's own command
  // runners, or a program it doesn't open that is given git commit or git push to run. Then the marker goes and CodeWorks refuses the
  // command, rather than guessing which folder and repository it would have used. Read-only git commands, and words given to git itself
  // (a commit message saying "git push", `git log --grep commit`), are not counted.
  const why = raw.unreadable ? (raw.why ?? 'the command nests too deeply or could not be read') : ''
  // Does the command stage files before it commits? Seen (git add, rm, mv): then yes.
  const stages = raw.stages
  const seen = new Map<string, Act>()
  for (const x of raw.acts) seen.set(`${x.action}\0${x.dir ?? ''}\0${x.index ?? ''}\0${x.name ?? ''}\0${x.gitDir ?? ''}\0${x.workTree ?? ''}\0${x.commonDir ?? ''}`, { ...x, stages })
  const acts: Array<Act | Marker> = [...seen.values()]
  if (why) acts.push({ action: 'unreadable', all: false, why })
  if (acts.length > MAX_ACTS) out.acts = [...acts.slice(0, MAX_ACTS - 1), { action: 'unreadable', all: false, why: `it runs more than ${MAX_ACTS - 1} git commits, pushes or aliases` }]
  else out.acts = acts
  return out
}

export function register(on: On): void {
  on('classic.PreToolUse', { tool: 'Bash', command: /\bgit\b/ }, async ($, e, next) => {
    if (e.tool !== 'Bash' || typeof e.command !== 'string') return next(e)
    const found = gitActions(e.command)
    if (!found.acts.length) return next(e)
    if (!(await isOn($, part.feature))) return next(e)
    try {
      const sessionId = await $.session.id()
      let cwd = ''
      try { cwd = await $.session.cwd() } catch { /* CodeWorks then reads from the project's own folder */ }
      const r = await withTimeout($, call($, '/api/mod/secret-scan/check', { sessionId, cwd, actions: found.acts }), CHECK_MS)
      if (!r || !r.ok) {
        // The loader's marked 404 means the feature was turned off meanwhile: the command goes.
        if (r && r.json.featureOff === part.feature) return next(e)
        return { deny: FAIL }
      }
      if (r.json.action === 'deny' && typeof r.json.text === 'string' && r.json.text) return { deny: r.json.text }
      if (r.json.action === 'go') return next(e)
      return { deny: FAIL }
    } catch { return { deny: FAIL } }
  }).catch(() => ({ deny: FAIL }))
}
