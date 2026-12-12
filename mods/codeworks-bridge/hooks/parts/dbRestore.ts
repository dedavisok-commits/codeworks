import type { On } from 'claude-code'

import { base, parse } from '../kit/bashWords.mjs'
import { call, isOn, nowMs, withTimeout, type BridgePart } from './kit.ts'

/**
 * Database restore points' hold (server: server/src/features/db-restore/). Before a shell command that changes a
 * database (a migration tool, or SQL that drops, alters or deletes, given to the mariadb or mysql client), it asks CodeWorks
 * to take a restore point with a copy of the project's declared databases, and holds the command until the copy is made.
 *
 * It only ever lets the command go exactly as it would have gone without it (`next(e)`), or refuses it: it never answers
 * "allow", so whatever answers on CodeWorks' port can at most cause a refusal or a missing copy, never let something run
 * that wasn't going to. When the copy is still running at HOLD_MAX_MS, it refuses with "try again", because a hook that
 * runs out of time lets the command through, and a change during a copy can spoil it. CodeWorks itself says 'go' at once
 * when there is nothing to copy (restore points off, no declared database), so most commands pass without waiting.
 *
 * The command is read with the one Bash reader (kit/bashWords.mjs); a command it can't read is held when its text names a
 * migration tool or such SQL. Not a sandbox: a change inside a script it can't see is missed (the prompt-time copy is the
 * backstop for that), and Help says so.
 */
export const part: BridgePart = { id: 'db-restore', feature: 'db-restore', order: 400 }

/** The longest a command is held while the copy runs; then it is refused with "try again". */
export const HOLD_MAX_MS = 4 * 60_000

/** Migration tools, by program and the words after it that make it a change. */
const TOOLS: Array<{ prog: RegExp; words: RegExp }> = [
  { prog: /^(php|artisan)$/, words: /\b(migrate(:\w+)?|db:wipe|db:seed|doctrine:migrations:migrate|doctrine:schema:update|tinker\b.*--execute)/ },
  { prog: /^(npx|bunx|prisma)$/, words: /\b(prisma (migrate|db (push|execute|seed))|migrate (deploy|dev|reset|resolve)|db (push|execute|seed)|knex migrate|sequelize(-cli)? db:|typeorm migration:run|drizzle-kit (push|migrate)|db-migrate (up|down|reset))/ },
  { prog: /^(knex|sequelize|sequelize-cli|typeorm|drizzle-kit|db-migrate)$/, words: /\b(migrate|db:|migration:run|push|up|down|reset)/ },
  { prog: /^(alembic)$/, words: /\b(upgrade|downgrade|stamp)\b/ },
  { prog: /^(python3?|manage\.py|django-admin)$/, words: /\b(migrate|flush)\b|-m (alembic (upgrade|downgrade|stamp)|flask db (upgrade|downgrade|migrate|stamp))\b/ },
  { prog: /^(flask)$/, words: /\bdb (upgrade|downgrade|migrate|stamp)\b/ },
  { prog: /^(rails|rake|bin\/rails|bin\/rake)$/, words: /\bdb:(migrate|rollback|drop|reset|schema:load|setup|seed|prepare)\b/ },
  { prog: /^(flyway|liquibase|goose|phinx|dbmate|migrate)$/, words: /\b(migrate|update|up|down|rollback|drop|redo|reset)\b/ },
  { prog: /^(mysqladmin|mariadb-admin)$/, words: /\b(drop|create|flush-tables)\b/ },
]
/** A package manager's script (npm run migrate, yarn db:push, composer run-script migrate ...). */
const RUNNERS = /^(npm|yarn|pnpm|bun|composer)$/
const SCRIPT = /migrat|^db:|:db:|\bdb[-_:](push|reset|seed|drop|setup|migrate|upgrade)/i
/** Programs that run the rest of their words as a command (looked past to that command). */
const WRAPPERS: Record<string, { withArg: string; longWithArg?: string[] }> = {
  sudo: { withArg: 'ughpCrtDRT', longWithArg: ['--user', '--group', '--host', '--prompt', '--chdir'] },
  env: { withArg: 'uCS', longWithArg: ['--unset', '--chdir', '--split-string'] },
  command: { withArg: '' }, exec: { withArg: 'a' }, nohup: { withArg: '' }, time: { withArg: 'fo' }, stdbuf: { withArg: 'ioe' },
  nice: { withArg: 'n', longWithArg: ['--adjustment'] }, ionice: { withArg: 'cnp' }, timeout: { withArg: 'ks', longWithArg: ['--kill-after', '--signal'] },
  xargs: { withArg: 'aEeIiLlnPsd', longWithArg: ['--arg-file', '--delimiter', '--max-args', '--max-procs', '--replace'] },
  poetry: { withArg: '' }, uv: { withArg: '' }, pipenv: { withArg: '' }, bundle: { withArg: '' }, 'php-cli': { withArg: '' },
}
/** Programs that run a script file named in their arguments, and such a file whose name says it migrates. */
const INTERPRETERS = /^(node|nodejs|tsx|ts-node|deno|bun|npx|bunx|pnpx|python\d*(\.\d+)?|php|ruby|perl|bash|sh|zsh|dash)$/
const SCRIPT_FILE = /(^|\/)[^/\s]*(migrat|db[-_](reset|drop|seed|setup|push))[^/\s]*\.(m?[jt]s|c[jt]s|py|php|rb|pl|sh)$/i
/** SQL that changes a database. */
const CHANGE_SQL = /\b(drop|alter|truncate|rename|delete|update|insert|replace|create|grant|revoke|load\s+data|source)\b/i
const SQL_CLIENTS = /^(mariadb|mysql)$/
const SHELLS = /^(bash|sh|dash|zsh|ksh|ash)$/
const INFO = /^(--version|-V|--help|-\?|-I)$/

type Word = { text: string; subs: Cmd[][] }
type Cmd = { words: Word[]; heredocs: string[]; herestrings: string[] }

/** Skip a program's options (the one-letter ones in withArg take a value) and return where its command starts. */
function skip(words: string[], from: number, withArg: string, longWithArg: string[] = []): number {
  let i = from
  while (i < words.length) {
    const w = words[i]
    if (w === '--') return i + 1
    if (/^[A-Za-z_][A-Za-z0-9_]*=/.test(w)) { i++; continue } // env's NAME=value
    if (w.startsWith('--')) { i += !w.includes('=') && longWithArg.includes(w) ? 2 : 1; continue }
    if (!w.startsWith('-') || w === '-') return i
    const k = [...w.slice(1)].findIndex(c => withArg.includes(c))
    i += k >= 0 && k === w.length - 2 ? 2 : 1
  }
  return i
}

/** Does this list of words (a command and its arguments, once wrappers are looked past) change a database? */
function wordsChange(words: string[], heredocs: string[], herestrings: string[], depth: number): boolean {
  if (depth > 8) return true // too deep to follow: held
  let i = 0
  while (i < words.length && /^[A-Za-z_][A-Za-z0-9_]*=/.test(words[i])) i++ // VAR=value before the program
  if (i >= words.length) return false
  const prog = base(words[i])
  const args = words.slice(i + 1)
  const rest = args.join(' ')
  // A wrapper: the command after its options.
  if (Object.hasOwn(WRAPPERS, prog)) {
    const w = WRAPPERS[prog]
    let from = skip(words, i + 1, w.withArg, w.longWithArg)
    if (prog === 'timeout') from++ // its duration
    if (['poetry', 'uv', 'pipenv', 'bundle'].includes(prog) && /^(run|exec)$/.test(words[from] ?? '')) from++
    return wordsChange(words.slice(from), heredocs, herestrings, depth + 1)
  }
  // A shell given a command line (bash -c '...', eval '...'): read that line too.
  if (SHELLS.test(prog) || prog === 'eval') {
    const c = prog === 'eval' ? args.join(' ') : (() => { const k = args.findIndex(a => /^-[a-z]*c[a-z]*$/.test(a)); return k >= 0 ? args[k + 1] ?? '' : '' })()
    if (c) return changesDatabase(c, depth + 1)
    if (prog !== 'eval' && args.length === 0) return heredocs.concat(herestrings).some(t => changesDatabase(t, depth + 1))
    return prog !== 'eval' && args.some(x => SCRIPT_FILE.test(x)) // bash ./scripts/migrate.sh
  }
  // Another machine or a container: the command it is given.
  if (prog === 'ssh') {
    const from = skip(words, i + 1, 'bcDEeFIiJLlmOopQRSWw')
    const remote = words.slice(from + 1).join(' ') // after the host: the command the other machine's shell runs
    return remote ? changesDatabase(remote, depth + 1) : false
  }
  if ((prog === 'docker' || prog === 'podman') && /^(exec|run)$/.test(args[0] ?? '') || prog === 'docker-compose' && args[0] === 'exec' || (prog === 'docker' && args[0] === 'compose' && /^(exec|run)$/.test(args[1] ?? ''))) {
    const sub = prog === 'docker' && args[0] === 'compose' ? i + 3 : i + 2
    const from = skip(words, sub, 'ewuc', ['--env', '--workdir', '--user', '--name', '--network', '--volume', '--entrypoint'])
    return wordsChange(words.slice(from + 1), heredocs, herestrings, depth + 1)
  }
  if (prog === 'kubectl' && args[0] === 'exec') { const k = words.indexOf('--'); return k > 0 && wordsChange(words.slice(k + 1), heredocs, herestrings, depth + 1) }
  // The mariadb or mysql client.
  if (SQL_CLIENTS.test(prog)) {
    if (args.some(a => INFO.test(a))) return false
    const e = args.findIndex(w => w === '-e' || w === '--execute' || w.startsWith('--execute=') || /^-[A-Za-z]*e$/.test(w))
    const sql = e >= 0 ? (args[e].startsWith('--execute=') ? args[e].slice(10) : args[e + 1] ?? '') : ''
    // A value the reader can't know ($VAR, $(...)) is held: it could be anything.
    if (e >= 0 && (sql.includes('$') || sql.includes('\u0000'))) return true
    // SQL given with -e, a here-document or here-string; with none, it reads its input (a file, a pipe): held too.
    const fed = [sql, ...heredocs, ...herestrings].join('\n')
    return fed.trim() ? CHANGE_SQL.test(fed) : true
  }
  // A package manager's script whose name says migrate or db: (npm run migrate, yarn db:push, pnpm migrate:up).
  if (RUNNERS.test(prog)) {
    const k = args[0] === 'run' || args[0] === 'run-script' || args[0] === 'exec' || args[0] === 'dlx' ? 1 : 0
    if (args[k] && SCRIPT.test(args[k])) return true
    if (args[0] === 'exec' || args[0] === 'dlx') return wordsChange(args.slice(1), heredocs, herestrings, depth + 1)
  }
  // A program or script whose own name says it migrates (./scripts/migrate.sh, bin/db-reset), or a script an interpreter
  // runs whose name does (node scripts/migrate.js, npx tsx scripts/migrate.ts, python tools/migrate_db.py).
  if (/migrat|^db[-_](reset|drop|seed|setup|push)/i.test(prog)) return true
  if (INTERPRETERS.test(prog) && args.some(a => SCRIPT_FILE.test(a))) return true
  return TOOLS.some(t => (t.prog.test(prog) || t.prog.test(base(args[0] ?? ''))) && t.words.test(rest))
}

/** Does one simple command (or one inside it) change a database? */
function cmdChanges(c: Cmd, depth: number): boolean {
  for (const w of c.words) for (const sub of w.subs) if (sub.some(x => cmdChanges(x, depth + 1))) return true
  return wordsChange(c.words.map(w => w.text), c.heredocs, c.herestrings, depth)
}

/** Is this shell command a database change worth a copy first? When unsure, it is held (a copy first) rather than let go. */
export function changesDatabase(command: string, depth = 0): boolean {
  if (!command || command.length > 64 * 1024) return false
  try {
    return (parse(command) as Cmd[]).some(c => cmdChanges(c, depth))
  } catch {
    // The reader couldn't follow it: held when its text names a tool, a migrate script or such SQL.
    return /migrat|db:(push|reset|seed|drop|setup)/i.test(command) || TOOLS.some(t => t.words.test(command)) || (/\b(mariadb|mysql)\b/.test(command) && CHANGE_SQL.test(command))
  }
}

export function register(on: On): void {
  on('classic.PreToolUse', { tool: 'Bash' }, async ($, e, next) => {
    if (e.tool !== 'Bash' || typeof e.command !== 'string' || !changesDatabase(e.command)) return next(e)
    if (!(await isOn($, part.feature))) return next(e)
    try {
      const sessionId = await $.session.id()
      const until = (await nowMs($)) + HOLD_MAX_MS
      const first = await withTimeout($, call($, '/api/mod/db-restore/hold', { sessionId, command: e.command.slice(0, 300) }), 10_000)
      let reply = first ?? { ok: false, json: {} as Record<string, unknown> }
      let fresh = 0
      while (reply.ok && (reply.json.action === 'wait' || reply.json.action === 'unknown') && typeof reply.json.holdId === 'string') {
        // CodeWorks restarted and doesn't know the hold any more: ask for a new one (a fresh point and copy), a few times.
        if (reply.json.action === 'unknown') {
          if (++fresh > 3) break
          reply = (await withTimeout($, call($, '/api/mod/db-restore/hold', { sessionId, command: e.command.slice(0, 300) }), 10_000)) ?? { ok: false, json: {} }
          continue
        }
        if ((await nowMs($)) >= until) {
          return { deny: 'CodeWorks is still copying the database before this change (a restore point). Try the same command again in a moment.' }
        }
        // Each wait is held about 25 s by CodeWorks; one that doesn't answer in 30 s counts as "still waiting".
        const holdId = reply.json.holdId
        reply = (await withTimeout($, call($, '/api/mod/db-restore/wait', { sessionId, holdId }), 30_000)) ?? { ok: true, json: { action: 'wait', holdId } }
      }
    } catch { /* CodeWorks didn't answer: the command goes as it would have */ }
    return next(e)
  })
}
