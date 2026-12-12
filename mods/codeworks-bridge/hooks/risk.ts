import { KEYWORDS, base, isAssign, parse } from './kit/bashWords.mjs'
import { changesDatabase } from './parts/dbRestore.ts'

/**
 * Risk-tiered approvals' classifier (the part that holds the call is parts/riskApprovals.ts, the server side
 * server/src/features/risk-approvals/). It reads a Bash command with the one Bash reader (kit/bashWords.mjs) and says which
 * dangerous classes it falls in: deleting files in bulk or throwing away changes, force-pushing, changing a database,
 * deploying or publishing, and skipping checks. It makes no AI call and runs nothing: it only matches words.
 *
 * A list is not a boundary. It misses a script that does the same thing under another name, a program whose name is in a
 * variable, and any spelling not on the list; Help says so ("What this does not catch"). It is a net against slips.
 *
 * Fails closed: a command it can't read in full gets the class 'unreadable', which always needs the person's typed approval
 * (the owner can't switch it off). That is a command over MAX_COMMAND, one the shell reader can't follow (it would refuse it
 * too), and commands nested deeper than MAX_DEPTH (bash -c inside eval inside $(...), wrappers inside wrappers). What it can
 * still read of such a command is looked at word by word too, so the card can name the other classes as well.
 *
 * Long text: no regular expression ever runs over the whole text; a command over MAX_COMMAND is looked at only in its first
 * MAX_COMMAND characters (and is 'unreadable' anyway), so a 1 MB command costs about as much as a 64 KB one.
 */

/** The classes, in the order the card names them. Their words and labels for people are on the server (classes.ts). */
export const RISK_CLASSES = ['delete', 'force-push', 'database', 'deploy', 'skip-checks', 'unreadable'] as const
export type RiskClass = typeof RISK_CLASSES[number]

/** The most of a command that is read; a longer one is 'unreadable'. */
export const MAX_COMMAND = 64 * 1024
/** How deep commands inside commands (bash -c, eval, ssh, $(...), wrappers) are followed; deeper is 'unreadable'. */
export const MAX_DEPTH = 8

type Word = { text: string; subs: Cmd[][]; quoted?: boolean; proc?: boolean }
type Cmd = { words: Word[]; heredocs: string[]; herestrings: string[]; subs?: Cmd[][]; pipeIndex?: number; redirs?: Array<{ op: string; target: Word }> }
type Found = Set<RiskClass>

/** Which dangerous classes this command falls in (none: an empty list). Never throws: a failure is 'unreadable'. */
export function riskClasses(command: unknown): RiskClass[] {
  if (typeof command !== 'string' || !command.trim()) return []
  const found: Found = new Set()
  try {
    readLine(command, found, 0)
    // The database class is the same reading Database restore points use (parts/dbRestore.ts), so the two agree.
    if (command.length <= MAX_COMMAND && changesDatabase(command)) found.add('database')
  } catch { found.add('unreadable') }
  return RISK_CLASSES.filter(c => found.has(c))
}

/** Read a command line with the shell reader. One it can't read in full is 'unreadable', and looked at word by word too. */
function readLine(src: string, found: Found, depth: number): void {
  if (depth > MAX_DEPTH) { found.add('unreadable'); return }
  if (src.length > MAX_COMMAND) { found.add('unreadable'); plainLook(src.slice(0, MAX_COMMAND), found, depth); return }
  let cmds: Cmd[]
  try { cmds = parse(src) as Cmd[] } catch { found.add('unreadable'); plainLook(src, found, depth); return }
  for (const c of cmds) readCmd(c, found, depth)
}

/** A command the reader couldn't follow: each line split on blanks and ; & |, and each piece read as a command. */
function plainLook(src: string, found: Found, depth: number): void {
  for (const line of src.split('\n')) {
    for (const piece of line.split(/[;&|()`]+/)) {
      const words = piece.split(/\s+/).filter(Boolean).map(w => ({ text: unquote(w), subs: [], quoted: false }))
      if (words.length) readWords(words, { words, heredocs: [], herestrings: [] }, found, depth)
    }
  }
}

/** A word with the quotes at its two ends taken off (a loop, not a pattern: a long run of quotes stays cheap). */
function unquote(w: string): string {
  let a = 0
  let b = w.length
  while (a < b && (w[a] === '"' || w[a] === "'")) a++
  while (b > a && (w[b - 1] === '"' || w[b - 1] === "'")) b--
  return w.slice(a, b)
}

function readCmd(c: Cmd, found: Found, depth: number): void {
  if (depth > MAX_DEPTH) { found.add('unreadable'); return }
  for (const w of c.words) for (const sub of w.subs) for (const x of sub) readCmd(x, found, depth + 1)
  for (const sub of c.subs ?? []) for (const x of sub) readCmd(x, found, depth + 1)
  readWords(c.words, c, found, depth)
}

/** Programs that run the rest of their words as a command: the one-letter options that take a value, and the long ones. */
const WRAPPERS: Record<string, { withArg: string; long?: string[]; skip?: number }> = {
  sudo: { withArg: 'ughpCrtDRT', long: ['--user', '--group', '--host', '--prompt', '--chdir'] },
  doas: { withArg: 'uC' },
  env: { withArg: 'uCS', long: ['--unset', '--chdir', '--split-string'] },
  command: { withArg: '' }, builtin: { withArg: '' }, exec: { withArg: 'a' }, nohup: { withArg: '' }, time: { withArg: 'fo' },
  stdbuf: { withArg: 'ioe' }, nice: { withArg: 'n', long: ['--adjustment'] }, ionice: { withArg: 'cnp' },
  timeout: { withArg: 'ks', long: ['--kill-after', '--signal'], skip: 1 },
  xargs: { withArg: 'aEeIiLlnPsd', long: ['--arg-file', '--delimiter', '--max-args', '--max-procs', '--replace'] },
  watch: { withArg: 'nd', long: ['--interval'] },
  setsid: { withArg: '' }, chrt: { withArg: '' }, taskset: { withArg: '' }, unbuffer: { withArg: '' },
  busybox: { withArg: '' }, toybox: { withArg: '' },
  runuser: { withArg: 'ugGw', long: ['--user', '--group', '--supp-group', '--whitelist-environment'] },
}
/** Package runners that fetch and run a program: npx, bunx, pnpx (pnpm dlx, yarn dlx, npm exec, bun x below). */
const PKG_RUNNERS = new Set(['npx', 'bunx', 'pnpx'])
/** Their options that take a value. */
const PKG_WITH_ARG = ['-p', '--package', '--registry', '--cache', '--userconfig', '-w', '--workspace']
/** Inline code for another language that names a way out to the shell or a delete: read as 'unreadable'. */
const INLINE_RISKY = /system\(|subprocess|popen|os\.remove|os\.unlink|shutil\.rmtree|rmtree|child_process|execSync|spawnSync|spawn\(|exec\(|rmSync|unlinkSync|rmdirSync|unlink\(|`/
const SHELLS = new Set(['bash', 'sh', 'dash', 'zsh', 'ksh', 'ash'])
const INTERPRETERS = /^(node|nodejs|tsx|ts-node|deno|bun|python\d*(\.\d+)?|php|ruby|perl|bash|sh|zsh|dash)$/
const RUNNERS = new Set(['npm', 'yarn', 'pnpm', 'bun', 'composer', 'make', 'just', 'rake', 'task'])

/** Where a program's first ordinary argument is, after its options (those in withArg take a value). */
function skip(words: string[], from: number, withArg: string, long: string[] = []): number {
  let i = from
  while (i < words.length) {
    const w = words[i]
    if (w === '--') return i + 1
    if (isAssign(w)) { i++; continue } // env's NAME=value
    if (w.startsWith('--')) { i += !w.includes('=') && long.includes(w) ? 2 : 1; continue }
    if (!w.startsWith('-') || w === '-') return i
    const k = [...w.slice(1)].findIndex(c => withArg.includes(c))
    i += k >= 0 && k === w.length - 2 ? 2 : 1
  }
  return i
}

/** The one-letter options among a program's words, skipping the values of those in withArg ("-m '-n'" is not -n). */
function shortOpts(args: string[], withArg: string): string {
  let out = ''
  for (let i = 0; i < args.length; i++) {
    const w = args[i]
    if (w === '--') break
    if (!/^-[A-Za-z]/.test(w)) continue
    for (let j = 1; j < w.length; j++) {
      out += w[j]
      if (withArg.includes(w[j])) { if (j === w.length - 1) i++; break }
    }
  }
  return out
}

/** A script or program name that says it deploys or publishes (deploy.sh, bin/deploy-prod, release.sh). */
const DEPLOY_NAME = /(^|[-_.])(deploy|release|publish)([-_.:]|$)/i
/** A package script or make target that does (npm run deploy, make release, yarn deploy:prod). */
const DEPLOY_SCRIPT = /(^|[-_:.])(deploy|release|publish)([-_:.]|$)/i

function readWords(all: Word[], c: Cmd, found: Found, depth: number): void {
  if (depth > MAX_DEPTH) { found.add('unreadable'); return }
  let i = 0
  const texts = all.map(w => w.text)
  while (i < texts.length && (isAssign(texts[i]) || KEYWORDS.has(texts[i]))) { assignment(texts[i], found); i++ }
  if (i >= texts.length) return
  const words = all.slice(i)
  const prog = base(texts[i])
  const args = texts.slice(i + 1)
  const deeper = depth + 1

  // env -S '...' / --split-string=...: the value is a command line of its own, followed by the rest of the words.
  if (prog === 'env') {
    for (let k = 0; k < args.length; k++) {
      const a = args[k]
      let line: string | null = null
      let after = k + 1
      if (a.startsWith('--split-string=')) line = a.slice(15)
      else if (a === '--split-string' || a === '-S') { line = args[k + 1] ?? ''; after = k + 2 }
      else if (/^-[A-Za-z]*S.+/.test(a)) line = a.slice(a.indexOf('S') + 1)
      else if (/^-[A-Za-z]*S$/.test(a)) { line = args[k + 1] ?? ''; after = k + 2 }
      if (line !== null) { readLine([line, ...args.slice(after)].join(' '), found, deeper); return }
      if (!a.startsWith('-') && !isAssign(a)) break
    }
  }
  // A wrapper: the command after its options.
  if (Object.hasOwn(WRAPPERS, prog)) {
    if (prog === 'runuser' && args.some(a => a === '-c' || a === '--command')) { readLine(args[args.findIndex(a => a === '-c' || a === '--command') + 1] ?? '', found, deeper); return }
    const w = WRAPPERS[prog]
    let from = skip(texts, i + 1, w.withArg, w.long)
    for (let k = i + 1; k < from; k++) assignment(texts[k], found)
    from += w.skip ?? 0
    if (from < texts.length) readWords(all.slice(from), c, found, deeper)
    return
  }
  // su -c '...', script -c '...', flock [file] -c '...' or flock file command: the command they run.
  if (prog === 'su' || prog === 'script' || prog === 'flock') {
    const k = args.findIndex(a => /^-[A-Za-z]*c$/.test(a) || a === '--command' || a.startsWith('--command='))
    if (k >= 0) { readLine(args[k].startsWith('--command=') ? args[k].slice(10) : args[k + 1] ?? '', found, deeper); return }
    if (prog === 'flock') {
      const from = skip(args, 0, 'wE', ['--timeout', '--conflict-exit-code'])
      if (from + 1 < args.length) readWords(all.slice(i + 2 + from), c, found, deeper)
    }
    return
  }
  // GNU parallel: the command before its first ::: (or each input line, which can't be known: unreadable).
  if (prog === 'parallel') {
    const from = skip(args, 0, 'jSPI', ['--jobs', '--sshlogin', '--delimiter', '--arg-file'])
    const end = args.indexOf(':::')
    const cmd = args.slice(from, end >= 0 ? end : undefined)
    if (cmd.length) readLine(cmd.join(' '), found, deeper)
    if (end < 0) found.add('unreadable')
    return
  }
  // A package runner: the program it fetches and runs (npx vercel --prod, pnpm dlx wrangler deploy, npm exec -- ...).
  const dlx = PKG_RUNNERS.has(prog) ? 1 : ((prog === 'pnpm' || prog === 'yarn') && args[0] === 'dlx') || (prog === 'npm' && (args[0] === 'exec' || args[0] === 'x')) || (prog === 'bun' && args[0] === 'x') ? 2 : 0
  if (dlx) {
    let k = i + dlx
    while (k < texts.length) {
      const a = texts[k]
      if (a === '--') { k++; break }
      if (a === '-c' || a === '--call') { readLine(texts[k + 1] ?? '', found, deeper); return }
      if (a.startsWith('--call=')) { readLine(a.slice(7), found, deeper); return }
      if (PKG_WITH_ARG.includes(a)) { k += 2; continue }
      if (a.startsWith('-')) { k++; continue }
      break
    }
    if (k < texts.length) readWords(all.slice(k), c, found, deeper)
    return
  }
  // Code for another language given inline (python -c, node -e, perl -e, ruby -e, php -r): unreadable when it names a way out
  // to the shell or a delete; otherwise left alone.
  if (/^(python\d*(\.\d+)?|node|nodejs|deno|bun|perl|ruby|php)$/.test(prog)) {
    const k = args.findIndex(a => /^-(c|e|E|r|-eval|-print)$/.test(a) || /^-[A-Za-z]*[ce]$/.test(a))
    if (k >= 0 && INLINE_RISKY.test((args[k + 1] ?? '').slice(0, MAX_COMMAND))) found.add('unreadable')
  }
  // A shell: given a command line (bash -c '...'), a script, or reading its commands from its input.
  if (SHELLS.has(prog) || prog === 'eval') {
    if (prog === 'eval') { readLine(args.join(' '), found, deeper); return }
    shell(words.slice(1), c, found, deeper)
    return
  }
  // source / . run a script in this shell: only its name can be read.
  if (prog === 'source' || prog === '.') {
    if (args[0] && DEPLOY_NAME.test(base(args[0]).replace(/\.[a-z]+$/, ''))) found.add('deploy')
    return
  }
  // Another machine, or a container: the command it is given.
  if (prog === 'ssh') {
    const host = skip(texts, i + 1, 'bcDEeFIiJLlmOopQRSWw')
    const remote = texts.slice(host + 1).join(' ')
    if (remote) readLine(remote, found, deeper)
    return
  }
  if ((prog === 'docker' || prog === 'podman') && (args[0] === 'exec' || args[0] === 'run' || (args[0] === 'compose' && (args[1] === 'exec' || args[1] === 'run')))) {
    const sub = i + (args[0] === 'compose' ? 3 : 2)
    const from = skip(texts, sub, 'ewuc', ['--env', '--workdir', '--user', '--name', '--network', '--volume', '--entrypoint'])
    if (from + 1 < texts.length) readWords(all.slice(from + 1), c, found, deeper)
    return
  }
  if (prog === 'kubectl' && args[0] === 'exec') {
    const k = texts.indexOf('--', i)
    if (k > 0) readWords(all.slice(k + 1), c, found, deeper)
    return
  }

  // find -exec / -execdir / -ok / -okdir: the command it runs for each file, up to its ; or +.
  if (prog === 'find') {
    for (let k = 0; k < args.length; k++) {
      if (!/^-(exec|execdir|ok|okdir)$/.test(args[k])) continue
      let e = k + 1
      while (e < args.length && args[e] !== ';' && args[e] !== '+') e++
      if (e > k + 1) readWords(all.slice(i + k + 2, i + e + 1), c, found, deeper)
      k = e
    }
  }
  if (prog === 'git') { git(args, found); return }
  if (deletes(prog, args, words.slice(1))) found.add('delete')
  if (deploys(prog, args)) found.add('deploy')
  if (otherDatabase(prog, args)) found.add('database')
}

/** Shell options that take a value (-o name, -O shopt, --rcfile file). */
const SHELL_WITH_ARG = new Set(['-o', '+o', '-O', '+O', '--rcfile', '--init-file'])

/**
 * A shell's words after its name. -c: the command line it is given. A script operand: only its name can be read (a deploy
 * script by name; a <(...) operand is unreadable). No operand, or -s: it reads its commands from its input, so its here-
 * documents and here-strings are read; input from a pipe or a file (... | sh, sh < file) can't be: unreadable.
 */
function shell(words: Word[], c: Cmd, found: Found, depth: number): void {
  let stdin = false
  for (let k = 0; k < words.length; k++) {
    const a = words[k].text
    if (a === '--') { k++; if (k < words.length) operand(words[k], found); return }
    if (SHELL_WITH_ARG.has(a)) { k++; continue }
    if (/^[-+][A-Za-z]+$/.test(a)) {
      if (a[0] === '-' && a.includes('c')) { readLine(words[k + 1]?.text ?? '', found, depth); return }
      if (a[0] === '-' && a.includes('s')) stdin = true
      continue
    }
    if (a.startsWith('--')) continue
    if (stdin) break // with -s the rest are the script's arguments
    operand(words[k], found)
    return
  }
  // Its commands come from its input.
  const fed = [...c.heredocs, ...c.herestrings]
  for (const t of fed) readLine(t, found, depth)
  if ((c.pipeIndex ?? 0) > 0 || (c.redirs ?? []).some(r => r.op === '<' || r.op === '<>')) found.add('unreadable')
}

/** A shell's script operand: by name only. */
function operand(w: Word, found: Found): void {
  if (w.proc || w.text.includes('\u0000')) { found.add('unreadable'); return }
  if (DEPLOY_NAME.test(base(w.text).replace(/\.[a-z]+$/, ''))) found.add('deploy')
}

/** NAME=value before a command: hooks turned off for it (HUSKY=0, pre-commit's SKIP=...), or git configuration given there. */
function assignment(w: string, found: Found): void {
  if (/^(HUSKY=0|HUSKY_SKIP_HOOKS=(1|true)|SKIP=.|PRE_COMMIT_ALLOW_NO_CONFIG=1)/.test(w)) found.add('skip-checks')
  // GIT_CONFIG_PARAMETERS / GIT_CONFIG_COUNT and its KEY_n/VALUE_n set any git setting (hooks, aliases that run commands).
  if (/^GIT_CONFIG_(PARAMETERS|COUNT|KEY_\d+|VALUE_\d+)=/.test(w)) found.add('unreadable')
}

/** Whether `a` is a git long option, possibly abbreviated as git allows (--forc), for one of `names`. */
function longOpt(a: string, ...names: string[]): boolean {
  if (!a.startsWith('--')) return false
  const n = a.slice(2).split('=')[0]
  return n.length >= 2 && names.some(x => x.startsWith(n))
}

/** git's own options before its command: -C <dir>, -c <name=value> and the long ones that take a value. */
function git(args: string[], found: Found): void {
  let k = 0
  const config = (v: string) => {
    if (/^core\.hookspath=/i.test(v)) found.add('skip-checks')
    if (/^alias\./i.test(v)) found.add('unreadable') // an alias can run any command ('!...'), or rename one
  }
  while (k < args.length && args[k].startsWith('-')) {
    const a = args[k]
    if (a === '-c' || a === '-C') { if (a === '-c') config(args[k + 1] ?? ''); k += 2; continue }
    if (/^-c.+/.test(a)) config(a.slice(2))
    if (/^--config-env(=|$)/.test(a)) found.add('unreadable')
    if (/^--(git-dir|work-tree|namespace|exec-path|super-prefix|config-env)$/.test(a)) { k += 2; continue }
    k++
  }
  const sub = args[k] ?? ''
  const rest = args.slice(k + 1)
  if (rest.some(a => longOpt(a, 'no-verify'))) found.add('skip-checks')
  switch (sub) {
    case 'push': {
      const flags = shortOpts(rest, 'o')
      const refs = rest.filter(a => !a.startsWith('-'))
      if (flags.includes('f') || flags.includes('d') || rest.some(a => longOpt(a, 'force', 'force-with-lease', 'force-if-includes', 'mirror', 'delete', 'prune'))
        || refs.slice(1).some(r => r.startsWith('+') || r.startsWith(':'))) found.add('force-push')
      if (refs.length && /^(heroku|production|prod|live|deploy|dokku)$/i.test(refs[0])) found.add('deploy')
      break
    }
    case 'commit': if (shortOpts(rest, 'mFCctS').includes('n')) found.add('skip-checks'); break
    case 'config': if (rest.some(a => /^(core\.hookspath|alias\..*)$/i.test(a)) && !rest.some(a => a === '--get' || a === '--list' || a === '-l' || longOpt(a, 'get', 'list', 'get-all', 'get-regexp'))) found.add(rest.some(a => /^alias\./i.test(a)) ? 'unreadable' : 'skip-checks'); break
    case 'reset': if (rest.some(a => longOpt(a, 'hard'))) found.add('delete'); break
    case 'clean': {
      const f = shortOpts(rest, 'eX')
      if ((f.includes('f') || rest.some(a => longOpt(a, 'force'))) && !f.includes('n') && !rest.some(a => longOpt(a, 'dry-run'))) found.add('delete')
      break
    }
    case 'checkout': case 'restore': {
      const dash = rest.indexOf('--')
      const paths = rest.slice(dash + 1).filter(a => !a.startsWith('-'))
      const before = dash >= 0 ? rest.slice(0, dash).filter(a => !a.startsWith('-')) : []
      // A file or folder put back from another commit (checkout <ref> -- <paths>) overwrites the working copy.
      if ((sub === 'checkout' && (shortOpts(rest, 'bB').includes('f') || rest.some(a => longOpt(a, 'force'))))
        || paths.some(p => p === '.' || p === ':/' || p === '*' || p.endsWith('/'))
        || (dash >= 0 && before.length > 0 && paths.length > 0)
        || (sub === 'restore' && rest.some(a => longOpt(a, 'source', 'worktree')) && paths.length > 0)) found.add('delete')
      break
    }
    case 'branch': {
      const f = shortOpts(rest, '')
      if (f.includes('D') || f.includes('f') || f.includes('M') || f.includes('C') || rest.some(a => longOpt(a, 'force'))) found.add('delete')
      break
    }
    case 'update-ref': if (shortOpts(rest, 'm').includes('d') || rest.some(a => longOpt(a, 'stdin'))) found.add('delete'); break
    case 'filter-branch': case 'filter-repo': case 'replace': found.add('delete'); break
    case 'reflog': if (rest[0] === 'expire' || rest[0] === 'delete') found.add('delete'); break
    case 'gc': if (rest.some(a => /^--prune=now$/.test(a))) found.add('delete'); break
    case 'stash': if (rest[0] === 'drop' || rest[0] === 'clear') found.add('delete'); break
    case 'rm': if (shortOpts(rest, '').match(/[rR]/)) found.add('delete'); break
  }
}

/** Deleting in bulk: rm -r or an unquoted *, find -delete or -exec rm, shred, rsync --delete, making a file system. */
function deletes(prog: string, args: string[], words: Word[]): boolean {
  if (prog === 'rm') {
    const f = shortOpts(args, '')
    if (/[rR]/.test(f) || args.includes('--recursive') || args.includes('--no-preserve-root')) return true
    return words.some(w => !w.quoted && !w.text.startsWith('-') && w.text.includes('*'))
  }
  if (prog === 'find') {
    if (args.includes('-delete')) return true
    return args.some((a, k) => /^-(exec|execdir|ok|okdir)$/.test(a) && /^(rm|shred|unlink)$/.test(base(args[k + 1] ?? '')))
  }
  if (prog === 'shred' || /^mkfs(\.|$)/.test(prog) || prog === 'wipefs') return true
  if (prog === 'rsync') return args.some(a => /^--(delete|del|remove-source-files)/.test(a))
  if (prog === 'dd') return args.some(a => /^of=\/dev\//.test(a))
  return false
}

/** Deploying or publishing: a script named so, a package script or make target named so, and the usual tools. */
function deploys(prog: string, args: string[]): boolean {
  const a0 = args[0] ?? ''
  const a1 = args[1] ?? ''
  if (DEPLOY_NAME.test(prog.replace(/\.[a-z]+$/, ''))) return true
  if (INTERPRETERS.test(prog) && args.some(a => !a.startsWith('-') && /\.(m?[jt]s|c[jt]s|py|php|rb|pl|sh)$/.test(a) && DEPLOY_NAME.test(base(a).replace(/\.[a-z]+$/, '')))) return true
  if (RUNNERS.has(prog)) {
    if (prog !== 'make' && prog !== 'just' && prog !== 'rake' && prog !== 'task' && a0 === 'publish') return true
    if (prog === 'make' || prog === 'just' || prog === 'rake' || prog === 'task') return args.some(a => !a.startsWith('-') && !a.includes('=') && DEPLOY_SCRIPT.test(a))
    return DEPLOY_SCRIPT.test(/^(run|run-script)$/.test(a0) ? a1 : a0)
  }
  switch (prog) {
    case 'firebase': case 'fly': case 'flyctl': case 'eb': case 'serverless': case 'sls': case 'sam': case 'cdk': case 'railway': case 'surge': case 'dokku':
      return args.includes('deploy') || prog === 'surge'
    case 'vercel': return args.includes('--prod') || args.includes('promote')
    case 'netlify': return a0 === 'deploy' && args.includes('--prod')
    case 'wrangler': return a0 === 'deploy' || a0 === 'publish' || (a0 === 'pages' && a1 === 'deploy')
    case 'gcloud': return args.includes('deploy')
    case 'kubectl': return /^(apply|delete|replace|patch|rollout|scale|set)$/.test(a0)
    case 'helm': return /^(install|upgrade|uninstall|rollback|delete)$/.test(a0)
    case 'terraform': case 'tofu': return /^(apply|destroy|import)$/.test(a0)
    case 'pulumi': return /^(up|destroy|update)$/.test(a0)
    case 'docker': case 'podman': return a0 === 'push' || (a0 === 'image' && a1 === 'push')
    case 'cargo': return a0 === 'publish'
    case 'twine': return a0 === 'upload'
    case 'gem': return a0 === 'push'
    case 'gh': return a0 === 'release' && (a1 === 'create' || a1 === 'upload')
    case 'heroku': return /^(releases:rollback|container:release|deploy)/.test(a0)
    case 'aws': return /^(deploy|update-function-code|update-service|create-deployment)$/.test(a1) || (a0 === 's3' && /^(sync|cp|rm|mv)$/.test(a1) && args.some(a => a.startsWith('s3://')))
    case 'ansible-playbook': case 'cap': case 'capistrano': case 'mina': return true
  }
  return false
}

/** Database changes the mariadb/mysql reading (dbRestore.ts) doesn't cover: PostgreSQL, Redis, MongoDB. */
function otherDatabase(prog: string, args: string[]): boolean {
  if (prog === 'dropdb' || prog === 'pg_restore') return true
  if (prog === 'psql') {
    const k = args.findIndex(a => /^-[A-Za-z]*c$/.test(a) || a === '--command' || a.startsWith('--command='))
    if (k < 0) return args.some(a => a === '-f' || a.startsWith('--file')) // a file of SQL: could be anything
    const sql = (args[k].startsWith('--command=') ? args[k].slice(10) : args[k + 1] ?? '').slice(0, 4096)
    return sql.includes('$') || /\b(drop|truncate|delete|alter|update|insert|create|grant|revoke)\b/i.test(sql)
  }
  if (prog === 'sqlite3' || prog === 'sqlite') {
    const k = args.findIndex(x => x === '-cmd')
    const sql = [k >= 0 ? args[k + 1] ?? '' : '', ...args.filter(x => !x.startsWith('-')).slice(1)].join(' ').slice(0, 8192)
    return sql.includes('$') || /\b(drop|truncate|delete|alter|update|insert|create|replace|vacuum)\b/i.test(sql) || /^\.(read|restore|import)\b/m.test(sql)
  }
  if (prog === 'redis-cli') return args.some(a => /^(flushall|flushdb|del|unlink)$/i.test(a))
  if (prog === 'mongo' || prog === 'mongosh') return args.some(a => /drop(Database)?\(|deleteMany\(|\.remove\(/.test(a.slice(0, 4096)))
  return false
}
