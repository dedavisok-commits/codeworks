import { expect, mock, test } from 'claude-code/testing'
import { HOLD_MAX_MS, changesDatabase } from '../hooks/parts/dbRestore.ts'

/**
 * Database restore points' hold (hooks/parts/dbRestore.ts) as a session runs it: the whole mod is loaded, so the other
 * parts' hooks are there too and the matchers must not clash.
 */

type Req = { path: string; body: Record<string, unknown> }
type Fake = { reqs: Req[]; answers: Array<Record<string, unknown>>; features?: string[]; ran?: number; hangWait?: boolean }

function fakeCodeWorks(on: unknown, f: Fake) {
  const clock = mock.clock(on as never, { now: Date.UTC(2026, 10, 2, 12, 0) })
  const o = on as (e: string, h: (...a: any[]) => unknown) => void // eslint-disable-line @typescript-eslint/no-explicit-any
  o('fs.read', async (_$: unknown, e: { path: string }) => { throw new Error(`ENOENT: ${e.path}`) })
  o('session.id', async () => ({ value: 'sess1234-aaaa' }))
  o('session.cwd', async () => ({ value: '/srv/projects/test' }))
  o('http.fetch', async (_$: unknown, e: { url: string; init?: { body?: string } }) => {
    const path = new URL(e.url).pathname
    const body = e.init?.body ? JSON.parse(e.init.body) : {}
    f.reqs.push({ path, body })
    if (f.hangWait && path === '/api/mod/db-restore/wait') return new Promise(() => undefined)
    let json: Record<string, unknown> = { ok: true, events: 1 }
    if (path === '/api/mod/features') json = { on: f.features ?? ['db-restore'] }
    else if (path === '/api/mod/checklist') json = { file: null }
    else if (path.startsWith('/api/mod/db-restore/')) {
      const n = f.reqs.filter(q => q.path.startsWith('/api/mod/db-restore/')).length
      json = f.answers[Math.min(n - 1, f.answers.length - 1)] ?? { action: 'go' }
    }
    return { value: { status: 200, ok: true, headers: {}, text: JSON.stringify(json) } }
  })
  o('classic.PreToolUse', async () => ({}))
  o('tool.call', async () => { f.ran = (f.ran ?? 0) + 1; return { result: { text: 'ran' } } })
  return clock
}
/** A Bash call as a session makes it: PreToolUse runs first; a deny ends it with an error, else the test's tool.call runs it. */
const bash = (x: any, command: string) => x.tool.call({ tool: 'Bash', command }) // eslint-disable-line @typescript-eslint/no-explicit-any
const holdCalls = (f: Fake) => f.reqs.filter(q => q.path.startsWith('/api/mod/db-restore/'))

test('which commands change a database', () => {
  for (const c of ['php artisan migrate', 'php artisan migrate:fresh --seed', 'npx prisma migrate deploy', 'npx prisma db push', 'alembic upgrade head',
    'bin/rails db:migrate', 'bundle exec rake db:rollback', 'python manage.py migrate', 'cd app && php artisan migrate --force',
    'mariadb shop -e "DROP TABLE orders"', "mysql -u root shop -e 'ALTER TABLE x ADD y INT'", 'mariadb shop < schema.sql', 'mysql shop <<< "delete from t"',
    'echo $(php artisan migrate)',
    // Past wrappers, inside shells, on other machines and in containers (the probe review's bypasses):
    'sudo -u www-data php artisan migrate', 'env APP_ENV=prod php artisan migrate', 'command php artisan migrate', 'timeout 60 npx prisma migrate deploy',
    'nice -n 10 alembic upgrade head', 'echo x | xargs php artisan migrate', 'bash -c "php artisan migrate"', "sh -c 'mysql shop -e \"DROP TABLE t\"'",
    'eval "php artisan migrate"', 'ssh web1 "php artisan migrate"', 'docker exec app php artisan migrate', 'docker compose exec app php artisan migrate',
    'docker-compose exec -T app rails db:migrate', 'kubectl exec pod -- python manage.py migrate',
    // A value the reader can't know, package scripts and other tools:
    'mysql shop -e "$SQL"', 'mariadb shop -e "$(cat change.sql)"', 'npm run migrate', 'yarn db:push', 'pnpm run migrate:up', 'composer run-script migrate',
    'npx sequelize-cli db:migrate', 'python -m alembic upgrade head', 'flask db upgrade', 'poetry run alembic upgrade head', 'uv run python manage.py migrate',
    'mysqladmin drop shop', 'node scripts/migrate.js', 'npx tsx scripts/migrate.ts', 'python tools/migrate_db.py', 'bash ./db-reset.sh', 'php artisan tinker --execute="DB::table(\'t\')->delete()"', 'npx prisma db execute --file x.sql', './scripts/migrate.sh',
  ]) expect(changesDatabase(c), c).toBe(true)
  for (const c of ['ls -la', 'php artisan serve', 'npx prisma generate', 'mariadb shop -e "SELECT * FROM orders"', 'git commit -m "migrate the docs"',
    'grep -r migrate .', 'npm test', 'git add scripts/migrate.js', 'node server.js', 'mysql --version', 'mariadb --help', 'sudo apt update', 'docker exec app ls', 'npm run build', 'bash -c "ls -la"',
  ]) expect(changesDatabase(c), c).toBe(false)
})

test('a migration waits while CodeWorks copies the database, then goes as it would have (never allowed by the hold)', async ($, on) => {
  mock.env(on, { CODEWORKS_HOOK_TOKEN: 'tok' })
  const f: Fake = { reqs: [], answers: [{ action: 'wait', holdId: 'h1' }, { action: 'wait', holdId: 'h1' }, { action: 'go', holdId: 'h1' }] }
  fakeCodeWorks(on, f)
  const x = $ as any // eslint-disable-line @typescript-eslint/no-explicit-any
  const r = await bash(x, 'php artisan migrate')
  expect(r.isError).toBeFalsy()
  expect(f.ran).toBe(1)
  expect(holdCalls(f).map(q => q.path)).toEqual(['/api/mod/db-restore/hold', '/api/mod/db-restore/wait', '/api/mod/db-restore/wait'])
  expect(holdCalls(f)[0].body).toEqual({ sessionId: 'sess1234-aaaa', command: 'php artisan migrate' })
  expect(holdCalls(f)[1].body).toEqual({ sessionId: 'sess1234-aaaa', holdId: 'h1' })
})

test('a copy still running at the limit: the command is refused with "try again", never let through', async ($, on) => {
  mock.env(on, { CODEWORKS_HOOK_TOKEN: 'tok' })
  // CodeWorks answers "wait", then holds every /wait past the bridge's own 30 s (a long copy).
  const f: Fake = { reqs: [], answers: [{ action: 'wait', holdId: 'h2' }], hangWait: true }
  const clock = fakeCodeWorks(on, f)
  const x = $ as any // eslint-disable-line @typescript-eslint/no-explicit-any
  const p = bash(x, 'npx prisma migrate deploy')
  for (let i = 0; i < 100 && !holdCalls(f).some(q => q.path.endsWith('/wait')); i++) await new Promise(res => setTimeout(res, 5))
  for (let k = 0; k < 12; k++) await clock.advance(30_000)
  const r = await p
  expect(HOLD_MAX_MS).toBeLessThan(12 * 30_000)
  expect(r.isError).toBe(true)
  expect(String(r.text)).toMatch(/still copying the database .* Try the same command again/)
  expect(f.ran).toBeUndefined()
})

test('a hold CodeWorks no longer knows (it restarted) is asked for again', async ($, on) => {
  mock.env(on, { CODEWORKS_HOOK_TOKEN: 'tok' })
  const f: Fake = { reqs: [], answers: [{ action: 'wait', holdId: 'h1' }, { action: 'unknown', holdId: 'h1' }, { action: 'wait', holdId: 'h9' }, { action: 'go', holdId: 'h9' }] }
  fakeCodeWorks(on, f)
  const x = $ as any // eslint-disable-line @typescript-eslint/no-explicit-any
  const r = await bash(x, 'php artisan migrate')
  expect(r.isError).toBeFalsy()
  expect(holdCalls(f).map(q => q.path)).toEqual(['/api/mod/db-restore/hold', '/api/mod/db-restore/wait', '/api/mod/db-restore/hold', '/api/mod/db-restore/wait'])
  expect(holdCalls(f)[3].body).toEqual({ sessionId: 'sess1234-aaaa', holdId: 'h9' })
})

test('other commands, and the feature off, ask nothing', async ($, on) => {
  mock.env(on, { CODEWORKS_HOOK_TOKEN: 'tok' })
  const f: Fake = { reqs: [], answers: [{ action: 'wait', holdId: 'h3' }], features: [] }
  fakeCodeWorks(on, f)
  const x = $ as any // eslint-disable-line @typescript-eslint/no-explicit-any
  expect((await bash(x, 'ls -la')).isError).toBeFalsy()
  expect((await bash(x, 'php artisan migrate')).isError).toBeFalsy()
  expect(f.ran).toBe(2)
  expect(holdCalls(f)).toEqual([])
})
