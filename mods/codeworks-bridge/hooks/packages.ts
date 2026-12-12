import { KEYWORDS, base, isAssign, parse } from './kit/bashWords.mjs'

/**
 * The New-package check's reader (the part that holds the call is parts/packageCheck.ts, the server side
 * server/src/features/package-check/). It reads a Bash command with the one Bash reader (kit/bashWords.mjs) and finds the
 * packages it is about to add: installs (npm, pnpm, yarn, bun, pip, uv, pipx, poetry, pipenv, pdm, composer), the package a
 * runner fetches and runs (npx, bunx, pnpx, pnpm dlx, yarn dlx, npm exec, uvx), and whether it commits (CodeWorks then reads
 * the dependency lists the commit takes). It runs nothing and looks nothing up; it only reads words.
 *
 * Fails closed: a command it can't read in full (over MAX_COMMAND, nested deeper than MAX_DEPTH, text the shell reader gives up
 * on, names fed to an installer by xargs or a pipe) is 'unreadable' when its text names a package tool, and the server asks.
 * Every pattern runs on a cut, single word or on text cut to MAX_COMMAND, anchored or a plain alternation.
 */

export type Ecosystem = 'npm' | 'pypi' | 'packagist'
export type Pkg = { ecosystem: Ecosystem; name: string; version?: string; outside?: boolean; custom?: boolean }
export type Adds = { packages: Pkg[]; commit: boolean; all: boolean; unreadable: boolean }

export const MAX_COMMAND = 64 * 1024
const MAX_DEPTH = 8
/** A package tool named anywhere in the text (for a command that can't be read in full). */
const TOOLS = /\b(npm|pnpm|yarn|bun|npx|bunx|pnpx|pip\d*(\.\d+)?|uv|uvx|pipx|poetry|pipenv|pdm|composer)\b/

type Word = { text: string; subs: Cmd[][]; proc?: boolean }
type Cmd = { words: Word[]; heredocs: string[]; herestrings: string[]; subs?: Cmd[][]; pipeIndex?: number }
type Found = Adds & { envIndex?: boolean; cfgIndex?: boolean }
const CONFIG_TOOLS = /^(npm|pnpm|yarn|bun|pip\d*(\.\d+)?|uv|poetry|pdm|pipenv|composer)$/
/** A package tool's config file named in the command (a write to one changes where the packages come from). */
const CONFIG_FILES = /(\.npmrc|pip\.conf|pip\.ini|\.yarnrc|bunfig\.toml|uv\.toml|poetry\.toml|auth\.json)\b/

/** What a command adds (null: no package and no commit). Never throws: a failure is 'unreadable' when it names a tool. */
export function packagesIn(command: unknown): Adds | null {
  if (typeof command !== 'string' || !command.trim()) return null
  const f: Found = { packages: [], commit: false, all: false, unreadable: false }
  try { line(command, f, 0) } catch { f.unreadable = TOOLS.test(command.slice(0, MAX_COMMAND)) }
  // An index set through the environment anywhere in the command (npm_config_registry=..., export PIP_INDEX_URL=...): every
  // package from the registries is marked as from its own index, so it asks.
  if (f.envIndex) f.packages = f.packages.map(p => (p.outside ? p : { ...p, custom: true }))
  // A config change in the same command (config set registry ..., or any mention of a config file) can move the index.
  if (f.packages.length && (f.cfgIndex || CONFIG_FILES.test(command.slice(0, MAX_COMMAND)))) f.unreadable = true
  const out: Adds = { packages: f.packages, commit: f.commit, all: f.all, unreadable: f.unreadable }
  return out.packages.length || out.commit || out.unreadable ? out : null
}

function line(src: string, f: Found, depth: number): void {
  if (depth > MAX_DEPTH || src.length > MAX_COMMAND) { if (TOOLS.test(src.slice(0, MAX_COMMAND))) f.unreadable = true; return }
  let cmds: Cmd[]
  try { cmds = parse(src) as Cmd[] } catch { if (TOOLS.test(src)) f.unreadable = true; return }
  for (const c of cmds) cmd(c, f, depth)
}

function cmd(c: Cmd, f: Found, depth: number): void {
  if (depth > MAX_DEPTH) { f.unreadable = true; return }
  for (const w of c.words) for (const sub of w.subs) for (const x of sub) cmd(x, f, depth + 1)
  for (const sub of c.subs ?? []) for (const x of sub) cmd(x, f, depth + 1)
  words(c.words.map(w => w.text), c, f, depth, c.words.map(w => !!w.proc))
}

/** Programs that run the rest of their words as a command: their one-letter options that take a value. */
const WRAPPERS: Record<string, { withArg: string; skip?: number }> = {
  sudo: { withArg: 'ughpCrtDRT' }, doas: { withArg: 'uC' }, env: { withArg: 'uCS' }, command: { withArg: '' }, builtin: { withArg: '' },
  exec: { withArg: 'a' }, nohup: { withArg: '' }, time: { withArg: 'fo' }, nice: { withArg: 'n' }, ionice: { withArg: 'cnp' },
  stdbuf: { withArg: 'ioe' }, setsid: { withArg: '' }, timeout: { withArg: 'ks', skip: 1 }, busybox: { withArg: '' },
  corepack: { withArg: '' },
}

/** Each package tool's options before its subcommand: those that take a value, and the plain flags it is known to have. */
type Lead = { val: Set<string>; flag: Set<string> }
const set = (s: string) => new Set(s.split(' '))
const LEAD: Record<string, Lead> = {
  npm: { val: set('--prefix --workspace -w --registry --cache --userconfig --globalconfig --loglevel --tag --omit --include --before --install-strategy --location'), flag: set('-g --global -s --silent -q --quiet -d -dd -ddd --verbose -y --yes --no-audit --no-fund --force -f --legacy-peer-deps --ignore-scripts --offline --prefer-offline --prefer-online --no-save --json --color --no-color --workspaces -ws --include-workspace-root --dry-run --foreground-scripts') },
  pnpm: { val: set('-C --dir --filter -F --workspace-dir --reporter --loglevel --store-dir --registry --config-dir'), flag: set('-r --recursive -w --workspace-root -g --global -s --silent --prefer-offline --offline --stream --parallel --color --no-color --aggregate-output --use-stderr') },
  yarn: { val: set('--cwd --registry --cache-folder --modules-folder --mutex --network-timeout --use-yarnrc'), flag: set('-s --silent --verbose --offline --prefer-offline --frozen-lockfile --ignore-scripts --no-progress --non-interactive -W --ignore-workspace-root-check --ignore-engines --no-lockfile') },
  bun: { val: set('--cwd -c --config'), flag: set('-g --global --silent --verbose --bun') },
  pip: { val: set('--log --proxy --retries --timeout --exists-action --trusted-host --cert --client-cert --cache-dir --python --use-feature --use-deprecated'), flag: set('-q -qq -qqq -v -vv -vvv --quiet --verbose --isolated --require-virtualenv --no-input --disable-pip-version-check --no-cache-dir --no-color --no-python-version-warning') },
  composer: { val: set('--working-dir -d'), flag: set('-q --quiet -v -vv -vvv --verbose -n --no-interaction --ansi --no-ansi --no-plugins --no-scripts --no-cache --profile') },
  uv: { val: set('--directory --project --cache-dir --python -p --config-file --color --allow-insecure-host'), flag: set('-q --quiet -v --verbose --no-cache -n --offline --native-tls --no-progress --preview --no-config --no-python-downloads --frozen --locked') },
  poetry: { val: set('-C --directory -P --project'), flag: set('-q --quiet -v -vv -vvv -n --no-interaction --no-ansi --ansi --no-plugins --no-cache') },
  pdm: { val: set('-p --project'), flag: set('-q --quiet -v -vv --verbose -I --ignore-python -n --no-interaction') },
  pipx: { val: set(''), flag: set('-q --quiet -v --verbose') },
  pipenv: { val: set('--python'), flag: set('-q --quiet -v --verbose') },
}
/** The subcommands that add packages, looked for after an option this reader doesn't know (then the command is unreadable). */
const ADDS = new Set(['install', 'i', 'in', 'ins', 'inst', 'insta', 'instal', 'isnt', 'isnta', 'isntal', 'isntall', 'it', 'add', 'require', 'req', 'r', 'dlx', 'exec', 'x', 'inject', 'run', 'install-test', 'install-ci-test', 'cit', 'pip', 'tool', 'global'])

/** npm takes a command by any unambiguous start of its name (npm install-te, npm exe): those that add packages. */
const NPM_LONG_ADDS = ['install', 'install-test', 'install-ci-test', 'exec']
const npmPrefix = (w: string, of: string[]): boolean => w.length >= 3 && of.some(x => x.startsWith(w))
const adds = (w: string): boolean => ADDS.has(w) || npmPrefix(w, NPM_LONG_ADDS)

/** Where a tool's subcommand is, after its leading options; an option it doesn't know, followed by an adding word, is unreadable. */
function lead(a: string[], tool: string, f: Found): number {
  const l = LEAD[tool]
  let k = 0
  let unknown = false
  while (k < a.length && a[k].startsWith('-')) {
    const w = a[k]
    if (w === '--') { k++; break }
    const eq = w.startsWith('--') ? w.indexOf('=') : -1
    if (eq > 0) { if (!l?.val.has(w.slice(0, eq)) && !l?.flag.has(w.slice(0, eq))) unknown = true; k++; continue }
    if (l?.val.has(w)) { k += 2; continue }
    if (!l?.flag.has(w)) unknown = true
    k++
  }
  if (unknown && a.slice(k).some(adds)) f.unreadable = true
  return k
}

/**
 * Options that point a tool at a package index other than the public one: its names can't be checked there, so they ask.
 * Each family of tools has its own option names (npm's -f is --force, pip's is --find-links), read only where that tool reads
 * its own options (never in the arguments of the program a runner starts). An address that is exactly the public registry
 * (the host parsed, never a text match) is not another index.
 */
type Fam = 'npm' | 'yarn' | 'bun' | 'pip' | 'poetry' | 'pipenv' | 'pipx' | 'composer'
/** Each family's index options, and the options that load a config file (which can name any index). */
const INDEX_OPTS: Record<Fam, Set<string>> = {
  npm: set('--registry --userconfig --globalconfig'),
  yarn: set('--registry --use-yarnrc --userconfig --globalconfig'),
  bun: set('--registry -c --config'),
  pip: set('-i --index-url --extra-index-url -f --find-links --index --default-index --config-file'),
  poetry: set('--source'),
  pipenv: set('-i --index --pypi-mirror --extra-index-url'),
  pipx: set('--index-url --pip-args'),
  composer: set('--repository'),
}
/** Values that are never the public registry, whatever they say (other indexes by name, config files, links pages). */
const ALWAYS_OTHER = set('-f --find-links --pip-args --source --pypi-mirror --repository --userconfig --globalconfig --use-yarnrc -c --config --config-file')
/** A family's tools take a long option by any start of its name (--regis, --extra-ind, --index-u): the full ones it may be. */
function longOpts(name: string, opts: Set<string>): string[] {
  if (opts.has(name)) return [name]
  if (!name.startsWith('--') || name.length < 5) return []
  return [...opts].filter(o => o.startsWith('--') && o.startsWith(name))
}
const urlFam = (fam: Fam): Fam => (fam === 'npm' || fam === 'yarn' || fam === 'bun' ? 'npm' : 'pip')

function publicUrl(v: string, fam: Fam): boolean {
  let u: URL
  try { u = new URL(fam === 'pip' ? v.replace(/^[A-Za-z0-9_.-]{1,64}=(?=https?:)/, '') : v) } catch { return false }
  if (u.protocol !== 'https:' || u.port || u.username || u.password || u.search || u.hash) return false
  if (fam === 'npm') return u.hostname === 'registry.npmjs.org' && (u.pathname === '/' || u.pathname === '')
  return u.hostname === 'pypi.org' && (u.pathname === '/simple' || u.pathname === '/simple/')
}

/** Does this stretch of a tool's own option words name another index? Stops at '--'. */
function indexIn(a: string[], fam: Fam): boolean {
  const opts = INDEX_OPTS[fam]
  for (let k = 0; k < a.length; k++) {
    const w = a[k]
    if (w === '--') break
    if (!w.startsWith('-')) continue
    const eq = w.indexOf('=')
    const name = w.startsWith('--') && eq > 0 ? w.slice(0, eq) : w
    let value: string | undefined
    const full = longOpts(name, opts)
    let always = full.some(o => ALWAYS_OTHER.has(o))
    if (full.length || (urlFam(fam) === 'npm' && /^--@[^=\s]{1,214}:registry$/.test(name))) value = eq > 0 && w.startsWith('--') ? w.slice(eq + 1) : a[k + 1]
    else if ((fam === 'pip' || fam === 'pipenv') && !w.startsWith('--')) {
      // A short option, maybe in a cluster (-qi URL) or with its value attached (-ihttps://...): the first i or f is it.
      const m = /^-([A-Za-z]*?)([if])(.*)$/.exec(w)
      if (!m || (fam === 'pipenv' && m[2] !== 'i')) continue
      if (m[2] === 'f') always = true
      value = m[3] ? m[3] : a[k + 1]
    } else continue
    if (always || value === undefined || !publicUrl(value, urlFam(fam))) return true
  }
  return false
}

/** An environment variable that sets a package index (npm_config_registry=..., PIP_INDEX_URL=...), with its value. */
const INDEX_ENV = /^(npm_config_(@[^=]{1,214}:)?registry|npm_config_userconfig|npm_config_globalconfig|pip_config_file|uv_config_file|yarn_registry|yarn_npm_registry_server|bun_config_registry|pip_index_url|pip_extra_index_url|pip_find_links|uv_index_url|uv_extra_index_url|uv_index|uv_default_index|uv_find_links|pipenv_pypi_mirror|poetry_repositories_[a-z0-9_]{1,64}_url|composer_repositories?)=/i
const ENV_SETTERS = new Set(['export', 'declare', 'typeset', 'readonly', 'local', 'env', 'sudo', 'doas'])
function envIndex(w: string): boolean {
  const m = INDEX_ENV.exec(w)
  if (!m) return false
  const v = w.slice(m[0].length).replace(/^(["'])(.*)\1$/, '$2')
  const fam: Fam = /^(npm|yarn|bun)/i.test(m[1]) ? 'npm' : 'pip'
  return /find_links|pypi_mirror|poetry|composer|config/i.test(m[1]) || !publicUrl(v, fam)
}
const SHELLS = new Set(['bash', 'sh', 'dash', 'zsh', 'ksh', 'ash'])

function skip(a: string[], from: number, withArg: string): number {
  let i = from
  while (i < a.length) {
    const w = a[i]
    if (w === '--') return i + 1
    if (isAssign(w)) { i++; continue }
    if (w.startsWith('--')) { i++; continue }
    if (!w.startsWith('-') || w === '-') return i
    const k = [...w.slice(1)].findIndex(ch => withArg.includes(ch))
    i += k >= 0 && k === w.length - 2 ? 2 : 1
  }
  return i
}

/** The ordinary arguments after a program's subcommand, skipping options (and the values of those in `withValue`). */
function positional(a: string[], withValue: Set<string>): string[] {
  const out: string[] = []
  for (let i = 0; i < a.length; i++) {
    const w = a[i]
    if (w === '--') { out.push(...a.slice(i + 1)); break }
    if (w.startsWith('-')) { if (!w.includes('=') && withValue.has(w)) i++; continue }
    out.push(w)
  }
  return out
}

const NPM_INSTALL = new Set(['install', 'i', 'in', 'ins', 'inst', 'insta', 'instal', 'isnt', 'isnta', 'isntal', 'isntall', 'add', 'it', 'install-test', 'install-ci-test', 'cit'])
const NPM_WITH_VALUE = new Set(['--registry', '--prefix', '-w', '--workspace', '--tag', '--cache', '--userconfig', '--omit', '--include', '--install-strategy', '-C', '--dir', '--filter', '-F', '--cwd'])
const PNPM_WITH_VALUE = new Set([...NPM_WITH_VALUE].filter(x => x !== '-w'))
const PIP_WITH_VALUE = new Set(['-r', '--requirement', '-c', '--constraint', '-i', '--index-url', '--extra-index-url', '-f', '--find-links', '-t', '--target', '--prefix', '--root', '--platform', '--python-version', '--implementation', '--abi', '--src', '--upgrade-strategy', '--progress-bar', '--log', '--cache-dir', '--trusted-host', '--proxy', '--timeout', '--retries', '--exists-action', '--python', '-p', '--group', '--only-binary', '--no-binary', '--extra', '--optional', '--source', '--index', '--default-index', '--find-links', '--repository'])
const PKG_RUN_WITH_VALUE = new Set(['-p', '--package', '--registry', '--cache', '--userconfig', '-w', '--workspace', '--from', '--with', '--python', '--spec', '--index', '--default-index', '--index-url', '--extra-index-url', '--directory', '--project'])

const GIT_WITH_VALUE = new Set(['-C', '-c', '--git-dir', '--work-tree', '--namespace', '--config-env', '--super-prefix', '--exec-path', '--list-cmds', '--attr-source'])
const GIT_FLAGS = set('-p --paginate -P --no-pager --bare --no-replace-objects --literal-pathspecs --glob-pathspecs --noglob-pathspecs --icase-pathspecs --no-optional-locks --no-advice --html-path --man-path --info-path --version --help')

/** Where uv run's own options end: its first ordinary word (the program it runs), skipping the values of its known options. */
function runStop(a: string[]): number {
  for (let k = 0; k < a.length; k++) {
    const w = a[k]
    if (w === '--') return k
    if (w.startsWith('-')) { if (!w.includes('=') && (PKG_RUN_WITH_VALUE.has(w) || INDEX_OPTS.pip.has(w))) k++; continue }
    return k
  }
  return a.length
}

/** An npm package spec: the registry name (an npm: alias's real one), an exact version, or 'outside' for git, web and file. */
export function npmSpec(spec: string): Pkg | null {
  const s = spec.slice(0, 300)
  if (!s || s === '.' ) return null
  if (/^(\.{1,2}\/|\/|~|file:|link:)/.test(s)) return null // the project's own files
  if (/^(git\+|git:|github:|gitlab:|bitbucket:|https?:)|:\/\//.test(s) || /^[^@/\s]+\/[^@\s]+$/.test(s)) return { ecosystem: 'npm', name: s, outside: true }
  const at = s.indexOf('@', s.startsWith('@') ? 1 : 0)
  if (at <= 0 && /\.(tgz|tar\.gz)$/.test(s)) return null // a tarball on this server (name@<tarball> is checked below)
  const name = at > 0 ? s.slice(0, at) : s
  const rest = at > 0 ? s.slice(at + 1) : ''
  // An npm: alias is the real name's spec; one that names no registry package is from outside.
  if (rest.startsWith('npm:')) return npmSpec(rest.slice(4)) ?? { ecosystem: 'npm', name: s, outside: true }
  // After the @ only a version, a range or a tag names a registry package: a git, web or file address, a user/repo, or a
  // tarball there (name@github:u/r, name@https://..., name@file:../x, name@u/r, name@./x.tgz) comes from outside.
  if (rest && (!/^[A-Za-z0-9.^~<>=|*+ _-]{1,100}$/.test(rest) || /\.(tgz|tar\.gz)$/i.test(rest))) return { ecosystem: 'npm', name: s, outside: true }
  return { ecosystem: 'npm', name, ...(/^\d+\.\d+\.\d+$/.test(rest) ? { version: rest } : {}) }
}

/** A Python requirement: its name and an exact (==) version, 'outside' for a VCS or web address, nothing for a local path. */
export function pipSpec(spec: string): Pkg | null {
  const s = spec.slice(0, 500)
  if (!s || s === '.') return null
  if (/^(git\+|hg\+|svn\+|bzr\+)|:\/\//.test(s)) return { ecosystem: 'pypi', name: s, outside: true }
  if (/^(\.{1,2}\/|\/|~)|\.(whl|zip|tar\.gz)$/.test(s)) return null // the project's own files
  const m = /^([A-Za-z0-9][A-Za-z0-9._-]{0,200})/.exec(s)
  if (!m) return null
  if (/^[A-Za-z0-9._-]+(\[[^\]]{0,200}\])?\s*@/.test(s)) return { ecosystem: 'pypi', name: s, outside: true }
  const v = /==\s*([0-9][0-9A-Za-z.+-]{0,40})$/.exec(s)
  return { ecosystem: 'pypi', name: m[1], ...(v ? { version: v[1] } : {}) }
}

function words(all: string[], c: Cmd, f: Found, depth: number, proc: boolean[] = []): void {
  let i = 0
  while (i < all.length && (isAssign(all[i]) || KEYWORDS.has(all[i]))) i++
  if (i >= all.length) return
  const prog = base(all[i])
  const a = all.slice(i + 1)
  const deeper = depth + 1
  if (all.slice(0, i).some(envIndex) || (ENV_SETTERS.has(prog) && a.some(envIndex))) f.envIndex = true
  // A package tool's config set (or npm set, poetry source add) that names an index or registry: the packages this command
  // adds may come from there, so the command is unreadable.
  if (CONFIG_TOOLS.test(prog) && (a.includes('config') || a.includes('set') || a.includes('source')) && a.some(x => /registry|index|find.links|repositor|source/i.test(x))) f.cfgIndex = true
  let priv = false
  const add = (p: Pkg | null) => { if (p) f.packages.push(priv && !p.outside ? { ...p, custom: true } : p) }

  if (Object.hasOwn(WRAPPERS, prog)) {
    if (prog === 'env') {
      const k = a.findIndex(x => x === '-S' || x === '--split-string' || x.startsWith('--split-string=') || /^-[A-Za-z]*S/.test(x))
      if (k >= 0) {
        const x = a[k]
        const v = x.startsWith('--split-string=') ? x.slice(15) : /^-[A-Za-z]*S.+/.test(x) ? x.slice(x.indexOf('S') + 1) : a[k + 1] ?? ''
        line([v, ...a.slice(k + (x === '-S' || x === '--split-string' || /^-[A-Za-z]*S$/.test(x) ? 2 : 1))].join(' '), f, deeper)
        return
      }
    }
    const w = WRAPPERS[prog]
    const from = skip(all, i + 1, w.withArg) + (w.skip ?? 0)
    if (from < all.length) words(all.slice(from), c, f, deeper, proc.slice(from))
    return
  }
  if (prog === 'xargs') {
    // The names come from its input: what it runs can't be read here when that is an installer.
    const from = skip(all, i + 1, 'aEeIiLlnPsd')
    const sub: Found = { packages: [], commit: false, all: false, unreadable: false }
    words([...all.slice(from), 'x'], c, sub, deeper)
    if (sub.packages.length || sub.unreadable) f.unreadable = true
    return
  }
  if (SHELLS.has(prog) || prog === 'eval') {
    if (prog === 'eval') { line(a.join(' '), f, deeper); return }
    const k = a.findIndex(x => /^-[A-Za-z]*c[A-Za-z]*$/.test(x))
    if (k >= 0) { line(a[k + 1] ?? '', f, deeper); return }
    if (!a.some(x => !x.startsWith('-') && !x.startsWith('+'))) {
      for (const t of [...c.heredocs, ...c.herestrings]) line(t, f, deeper)
      if ((c.pipeIndex ?? 0) > 0) f.unreadable = true
    }
    return
  }

  switch (prog) {
    case 'git': {
      // git's own options before its subcommand: those that take a separate value are skipped with it; after one this reader
      // doesn't know, a later 'commit' word counts as a commit of everything (fail closed).
      let k = 0
      let unknown = false
      while (k < a.length && a[k].startsWith('-')) {
        const w = a[k]
        if (GIT_WITH_VALUE.has(w)) { k += 2; continue }
        if (!GIT_FLAGS.has(w) && !/^--(git-dir|work-tree|namespace|exec-path|config-env|super-prefix|list-cmds|attr-source)=/.test(w)) unknown = true
        k++
      }
      if (a[k] === 'commit') {
        f.commit = true
        const rest = a.slice(k + 1)
        if (rest.some(x => x === '--all' || /^-[A-Za-z]*a[A-Za-z]*$/.test(x))) f.all = true
      } else if (unknown && a.slice(k).includes('commit')) { f.commit = true; f.all = true }
      return
    }
    case 'npm': {
      const k = lead(a, 'npm', f)
      priv = indexIn(a.slice(0, k), 'npm')
      const sub = a[k] ?? ''
      // npm takes any start of a command's name: install-te is install-test, exe is exec.
      if (NPM_INSTALL.has(sub) || npmPrefix(sub, ['install', 'install-test', 'install-ci-test'])) { priv ||= indexIn(a.slice(k + 1), 'npm'); for (const x of positional(a.slice(k + 1), NPM_WITH_VALUE)) add(npmSpec(x)) }
      else if (sub === 'exec' || sub === 'x' || npmPrefix(sub, ['exec'])) runner(a.slice(k + 1), f, 'npm', priv)
      return
    }
    case 'pnpm': case 'yarn': case 'bun': {
      const fam: Fam = prog === 'yarn' ? 'yarn' : prog === 'bun' ? 'bun' : 'npm'
      let k = lead(a, prog, f)
      if (a[k] === 'global') k = k + 1 + lead(a.slice(k + 1), prog, f)
      priv = indexIn(a.slice(0, k), fam)
      // yarn workspace <name> add ...: the subcommand comes after the workspace's name.
      if (prog === 'yarn' && a[k] === 'workspace') { const k2 = k + 2 + lead(a.slice(k + 2), prog, f); priv ||= indexIn(a.slice(k + 2, k2), fam); k = k2 }
      const sub = a[k]
      const rest = a.slice(k + 1)
      if (sub === 'dlx' || (prog === 'bun' && sub === 'x')) { runner(rest, f, 'npm', priv, fam); return }
      priv ||= indexIn(rest, fam)
      // pnpm's -w is --workspace-root (no value); npm's and yarn's -w names a workspace. bun a is bun add.
      if (sub === 'add' || (prog === 'bun' && sub === 'a') || ((prog === 'pnpm' || prog === 'bun') && (sub === 'install' || sub === 'i'))) for (const x of positional(rest, prog === 'pnpm' ? PNPM_WITH_VALUE : NPM_WITH_VALUE)) add(npmSpec(x))
      return
    }
    case 'npx': case 'bunx': case 'pnpx': runner(a, f, 'npm', false, prog === 'bunx' ? 'bun' : 'npm'); return
    case 'uvx': runner(a, f, 'pypi', false); return
    case 'composer': {
      let k = lead(a, 'composer', f)
      if (a[k] === 'global') k = k + 1 + lead(a.slice(k + 1), 'composer', f)
      priv = indexIn(a, 'composer')
      if (a[k] === 'require' || a[k] === 'req' || a[k] === 'r') {
        for (const x of positional(a.slice(k + 1), new Set(['-d', '--working-dir']))) {
          const n = x.split(/[:=]/)[0]
          if (n.includes('/')) add({ ecosystem: 'packagist', name: n.toLowerCase() })
        }
      }
      return
    }
    case 'pipx': {
      const k = lead(a, 'pipx', f)
      priv = indexIn(a.slice(0, k), 'pipx')
      if (a[k] === 'install' || a[k] === 'inject') { priv ||= indexIn(a.slice(k + 1), 'pipx'); for (const x of positional(a.slice(k + 1), new Set([...PIP_WITH_VALUE, '--pip-args']))) add(pipSpec(x)) }
      else if (a[k] === 'run') runner(a.slice(k + 1), f, 'pypi', priv, 'pipx')
      return
    }
    case 'poetry': case 'pdm': { const k = lead(a, prog, f); priv = indexIn(a, 'poetry'); if (a[k] === 'add') for (const x of positional(a.slice(k + 1), PIP_WITH_VALUE)) add(pipSpec(x)); return }
    case 'pipenv': { const k = lead(a, 'pipenv', f); priv = indexIn(a, 'pipenv'); if (a[k] === 'install') for (const x of positional(a.slice(k + 1), new Set([...PIP_WITH_VALUE, '--pypi-mirror']))) add(pipSpec(x)); return }
    case 'uv': {
      const k = lead(a, 'uv', f)
      const sub = a[k]
      let rest = a.slice(k + 1)
      priv = indexIn(a.slice(0, k), 'pip')
      // uv pip and uv tool take their own options before the next subcommand too.
      if (sub === 'pip' || sub === 'tool') { const k2 = lead(rest, 'uv', f); priv ||= indexIn(rest.slice(0, k2), 'pip'); rest = [rest[k2] ?? '', ...rest.slice(k2 + 1)] }
      if (sub === 'add') { priv ||= indexIn(rest, 'pip'); for (const x of positional(rest, PIP_WITH_VALUE)) add(pipSpec(x)); return }
      if (sub === 'pip' && rest[0] === 'install') { pip(rest.slice(1), f, priv || indexIn(rest.slice(1), 'pip')); return }
      if (sub === 'tool' && rest[0] === 'install') { priv ||= indexIn(rest.slice(1), 'pip'); for (const x of positional(rest.slice(1), PIP_WITH_VALUE)) add(pipSpec(x)); withs(rest.slice(1), f, 'pypi', priv); return }
      if (sub === 'tool' && rest[0] === 'run') { runner(rest.slice(1), f, 'pypi', priv); return }
      // uv run runs the project's own code; only the packages it adds with --with are new.
      if (sub === 'run') { const before = runStop(rest); withs(rest, f, 'pypi', priv || indexIn(rest.slice(0, before), 'pip')); return }
      return
    }
    case 'source': case '.': if (proc[i + 1] || (a[0] ?? '').includes('\u0000')) f.unreadable = true; return
  }
  if (/^pip\d*(\.\d+)?$/.test(prog)) { const k = lead(a, 'pip', f); if (a[k] === 'install') pip(a.slice(k + 1), f, indexIn(a, 'pip')); return }
  if (/^python\d*(\.\d+)?$/.test(prog)) {
    // -m pip, -mpip, or -m in a cluster of python's flags (-Im pip); the module word is the one -m takes.
    let rest: string[] | null = null
    for (let m = 0; m < a.length && a[m].startsWith('-') && a[m] !== '--'; m++) {
      const x = /^-[A-Za-z]*m(.*)$/.exec(a[m])
      if (!x) { if (a[m] === '-c' || a[m] === '-W' || a[m] === '-X') m++; continue }
      const mod = x[1] || (a[m + 1] ?? '')
      if (/^pip\d*$/.test(mod)) rest = a.slice(x[1] ? m + 1 : m + 2)
      break
    }
    if (rest) {
      const k = lead(rest, 'pip', f)
      if (rest[k] === 'install') pip(rest.slice(k + 1), f, indexIn(rest, 'pip'))
    }
  }
}

/** pip install's words: requirement specs, and -e's VCS address (a local -e folder is the project's own). */
function pip(a: string[], f: Found, priv: boolean): void {
  const mark = (p: Pkg): Pkg => (priv && !p.outside ? { ...p, custom: true } : p)
  for (let k = 0; k < a.length; k++) {
    if ((a[k] === '-e' || a[k] === '--editable') && a[k + 1]) { const p = pipSpec(a[k + 1]); if (p?.outside) f.packages.push(p); k++ }
  }
  for (const s of positional(a, new Set([...PIP_WITH_VALUE, '-e', '--editable']))) { const p = pipSpec(s); if (p) f.packages.push(mark(p)) }
}

/** --with / --with= values (uv run, uv tool run, uvx): packages added for the run; --with-requirements can't be read here. */
function withs(a: string[], f: Found, eco: Ecosystem, priv: boolean): void {
  for (let k = 0; k < a.length; k++) {
    const w = a[k]
    if (w === '--') break
    if (/^--with-(requirements|editable)(=|$)/.test(w)) { if (w.startsWith('--with-requirements')) f.unreadable = true; if (!w.includes('=')) k++; continue }
    const v = w === '--with' ? a[++k] : w.startsWith('--with=') ? w.slice(7) : null
    if (!v) continue
    for (const one of v.split(',')) {
      const p = eco === 'npm' ? npmSpec(one) : pipSpec(one)
      if (p) f.packages.push(priv && !p.outside ? { ...p, custom: true } : p)
    }
  }
}

/**
 * A runner that fetches and runs a package (npx, dlx, uvx, pipx run): its -p / --package / --from / --spec values, else the
 * first ordinary word; and every --with value besides.
 */
function runner(a: string[], f: Found, eco: Ecosystem = 'npm', outer = false, fam?: Fam): void {
  const runFam: Fam = fam ?? (eco === 'npm' ? 'npm' : 'pip')
  const named: string[] = []
  let first = ''
  let stop = a.length
  for (let k = 0; k < a.length; k++) {
    const w = a[k]
    if (w === '--') { first = first || (a[k + 1] ?? ''); stop = k; break }
    if (w === '-p' || w === '--package' || w === '--from' || w === '--spec') { if (a[k + 1]) named.push(a[k + 1]); k++; continue }
    if (/^--(package|from|spec)=/.test(w)) { named.push(w.slice(w.indexOf('=') + 1)); continue }
    if (w === '--with' || w.startsWith('--with')) { if (w === '--with' || /^--with-(requirements|editable)$/.test(w)) k++; continue }
    if (w.startsWith('-')) { if (!w.includes('=') && (PKG_RUN_WITH_VALUE.has(w) || longOpts(w, INDEX_OPTS[runFam]).length)) k++; continue }
    first = w
    stop = k
    break
  }
  const priv = outer || indexIn(a.slice(0, stop), runFam)
  for (const s of named.length ? named : first ? [first] : []) {
    const p = eco === 'npm' ? npmSpec(s) : pipSpec(s)
    if (p) f.packages.push(priv && !p.outside ? { ...p, custom: true } : p)
  }
  withs(a.slice(0, stop), f, eco, priv)
}
