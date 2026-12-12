import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import Database from 'better-sqlite3';
import type { FastifyInstance } from 'fastify';
import { makeCtx, type TestCtx } from '../testctx.js';
import { buildApp } from '../../src/app.js';
import { PROXY_SECRET } from '../../src/config.js';
import { browserHeaders, viaTestHeader } from '../helpers/featureSwitch.js';
import { setViaApacheForTests, type ViaReq } from '../../src/lib/viaApache.js';
import { setCallingPane } from '../../src/services/callerProcess.js';
import { setEditionForTests } from '../../src/profile/index.js';
import { loadFeatures, setFeatureOn, stopFeatures } from '../../src/features/loader.js';
import { feature } from '../../src/features/database/index.js';
import { dropLane, putLane } from '../../src/features/lanes/lanes.js';
import {
  DECLARATION_FILE, MASK, cantRun, createLogin, declarationOf, forgetProjectLogins, layoutText, loginKey, loginOf, loginPlan,
  loginsOfProject, parseXml, projectTag, projectFolder, query, readDeclarations, saveLogin, setDatabaseSandboxForTests, setDatabaseTestPaths, setGrantEscapeForTests, checkDeclaration,
  changeDeclarations, trySaveLogin, secretColumn, maskResult, mermaidName, setRunLimitForTests,
  tableRows, tables, writeDeclarations, writeLayout, loginStore,
} from '../../src/services/databases.js';

// The Database window: services/databases.ts and server/src/features/database/. Every MariaDB test runs against
// a throwaway server this file starts in its own temp folder (mariadb-install-db + mariadbd, no network, its own socket),
// stopped and removed at the end: never the box's own MariaDB or any database on it. The SQLite tests use files in a
// temp project. Skipped where MariaDB's server programs or bubblewrap aren't installed.

const FEATURES = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'src');
const MARIADBD = '/usr/sbin/mariadbd';
const INSTALL = '/usr/bin/mariadb-install-db';
const has = (p: string) => { try { fs.accessSync(p, fs.constants.X_OK); return true; } catch { return false; } };
const CAN = has(MARIADBD) && has(INSTALL) && has('/usr/bin/mariadb') && has('/usr/bin/bwrap');

let base: string;
let sock: string;
let server: ChildProcess | null = null;
let t: TestCtx;
let root: string;
let proj: string;
let restoreEdition: () => void = () => undefined;
const me = os.userInfo().username;
const admin = (sql: string) => execFileSync('mariadb', ['--no-defaults', `--socket=${sock}`, `--user=${me}`, '-e', sql], { encoding: 'utf8' });
const write = (rel: string, text: string, at = proj) => { const f = path.join(at, rel); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, text); return f; };
const declare = (list: unknown[]) => writeDeclarations(proj, list);

beforeAll(async () => {
  if (!CAN) return;
  base = fs.mkdtempSync(path.join(os.tmpdir(), 'cwdb-'));
  sock = path.join(base, 'sock');
  const data = path.join(base, 'data');
  execFileSync(INSTALL, ['--no-defaults', `--datadir=${data}`, '--auth-root-authentication-method=socket', '--skip-test-db', '--innodb-log-file-size=4M'], { stdio: 'ignore' });
  server = spawn(MARIADBD, ['--no-defaults', `--datadir=${data}`, `--socket=${sock}`, '--skip-networking', `--pid-file=${path.join(base, 'pid')}`,
    '--innodb-log-file-size=4M', '--innodb-buffer-pool-size=8M', `--log-error=${path.join(base, 'err.log')}`], { stdio: 'ignore' });
  for (let i = 0; i < 150 && !fs.existsSync(sock); i++) await new Promise((r) => setTimeout(r, 200));
  if (!fs.existsSync(sock)) throw new Error(`the throwaway MariaDB didn't start: ${fs.readFileSync(path.join(base, 'err.log'), 'utf8').slice(-2000)}`);
  admin(`CREATE DATABASE shop; CREATE DATABASE other;
    CREATE TABLE shop.customers (id INT PRIMARY KEY, name VARCHAR(40), password VARCHAR(80), note TEXT);
    CREATE TABLE shop.orders (id INT PRIMARY KEY, customer_id INT, total DECIMAL(8,2), FOREIGN KEY (customer_id) REFERENCES shop.customers(id));
    INSERT INTO shop.customers VALUES (1, 'Ana', 'hunter2-Secret', NULL), (2, 'Ben <b>&', 'x', 'sk-${''}ant-api03-abcdefghijklmnopqrstuvwxyz0123456789ABCDEFGH'), (3, 'Cy', 'y', 'plain');
    INSERT INTO shop.orders VALUES (10, 1, 9.50), (11, 2, 20.00);
    CREATE TABLE other.private (x INT); INSERT INTO other.private VALUES (42);
    CREATE DATABASE a_b; CREATE DATABASE axb; CREATE TABLE a_b.t (x INT); INSERT INTO a_b.t VALUES (1); CREATE TABLE axb.t (x INT); INSERT INTO axb.t VALUES (2);
    CREATE DATABASE secretshop;
    CREATE TABLE shop.\`odd-name$\` (x INT); INSERT INTO shop.\`odd-name$\` VALUES (7);
    CREATE USER 'owner_ro'@'localhost' IDENTIFIED BY 'pw-ro-1'; GRANT SELECT, SHOW VIEW ON shop.* TO 'owner_ro'@'localhost';`);
  setDatabaseTestPaths({ socket: sock, store: path.join(base, 'logins') });
}, 60_000);

afterAll(async () => {
  setDatabaseTestPaths({ socket: null, store: null });
  if (server) {
    const gone = new Promise((r) => server!.once('exit', r));
    server.kill('SIGTERM');
    await Promise.race([gone, new Promise((r) => setTimeout(r, 15_000))]);
    server.kill('SIGKILL');
  }
}, 30_000);

beforeEach(() => {
  root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'cwdbroot-')));
  proj = path.join(root, 'shopsite');
  fs.mkdirSync(proj);
  t = makeCtx([root]);
  restoreEdition = setEditionForTests('home');
});
afterEach(async () => { restoreEdition(); setDatabaseSandboxForTests(null); await t.cleanup(); fs.rmSync(root, { recursive: true, force: true }); });

describe('the declaration (.codeworks/databases.json)', () => {
  it('is written and read strictly: bad entries are refused with why, never a password, and duplicates count once', () => {
    expect(declare([{ id: 'shop', engine: 'mariadb', database: 'shop' }, { id: 'app', engine: 'sqlite', file: 'data/app.db' }]))
      .toEqual([{ id: 'shop', engine: 'mariadb', database: 'shop' }, { id: 'app', engine: 'sqlite', file: 'data/app.db' }]);
    expect(fs.statSync(path.join(proj, DECLARATION_FILE)).mode & 0o077).toBe(0);
    expect(readDeclarations(proj).declarations.map((d) => d.id)).toEqual(['shop', 'app']);
    for (const bad of [{ id: 'x', engine: 'mariadb', database: 'shop`; DROP' }, { id: 'x', engine: 'sqlite', file: '../out.db' }, { id: 'x', engine: 'sqlite', file: '.codeworks/a.db' },
      { id: 'X Y', engine: 'mariadb', database: 'a' }, { id: 'x', engine: 'postgres', database: 'a' }]) expect(() => declare([bad])).toThrow();
    // A hand-edited file: what is wrong is listed; a password field is simply not carried.
    write(DECLARATION_FILE, JSON.stringify({ databases: [{ id: 'a', engine: 'mariadb', database: 'shop', password: 'p' }, { id: 'a', engine: 'mariadb', database: 'x' }, { id: 'b', engine: 'oracle' }] }));
    const r = readDeclarations(proj);
    expect(r.declarations).toEqual([{ id: 'a', engine: 'mariadb', database: 'shop' }]);
    expect(r.problems).toEqual(['a: declared twice; the first one counts', 'b: engine must be "mariadb" or "sqlite"']);
  });

  it('never follows a link: a linked file is not read, a linked .codeworks is not written through', () => {
    const outside = write('decl.json', JSON.stringify({ databases: [{ id: 'o', engine: 'mariadb', database: 'other' }] }), root);
    fs.mkdirSync(path.join(proj, '.codeworks'));
    fs.symlinkSync(outside, path.join(proj, DECLARATION_FILE));
    expect(readDeclarations(proj)).toEqual({ declarations: [], problems: [`${DECLARATION_FILE} isn't a plain file, so it was not read.`], unreadable: true });
    expect(() => declare([{ id: 'a', engine: 'mariadb', database: 'a' }])).toThrow(/isn't a plain file/);
    fs.rmSync(path.join(proj, '.codeworks'), { recursive: true });
    fs.mkdirSync(path.join(root, 'elsewhere'));
    fs.symlinkSync(path.join(root, 'elsewhere'), path.join(proj, '.codeworks'));
    expect(() => declare([{ id: 'a', engine: 'mariadb', database: 'a' }])).toThrow(/isn't a plain folder/);
    expect(fs.readdirSync(path.join(root, 'elsewhere'))).toEqual([]);
  });

  it('a request names a project folder itself, by its real path', () => {
    fs.mkdirSync(path.join(proj, 'sub'));
    expect(projectFolder(t.ctx, proj)).toBe(proj);
    expect(() => projectFolder(t.ctx, path.join(proj, 'sub'))).toThrow(/not one/);
    expect(() => projectFolder(t.ctx, 'relative/path')).toThrow();
    expect(() => projectFolder(t.ctx, '/etc')).toThrow();
  });
});

describe.skipIf(!CAN)('MariaDB, against a throwaway server', () => {
  it('a named login: tried first and forgotten when it can\'t sign in; the password never comes back', async () => {
    declare([{ id: 'shop', engine: 'mariadb', database: 'shop' }]);
    const d = declarationOf(proj, 'shop');
    const info = saveLogin(proj, d, 'owner_ro', 'pw-ro-1');
    expect(info).toMatchObject({ user: 'owner_ro', created: false });
    expect(loginOf(proj, d)).toMatchObject({ user: 'owner_ro' });
    expect(JSON.stringify(loginOf(proj, d))).not.toContain('pw-ro-1');
    const cnf = path.join(loginStore(), `${loginKey(proj, d)}.cnf`);
    expect(fs.statSync(cnf).mode & 0o077).toBe(0);
    // A declaration renamed to point at another database finds no login.
    expect(loginOf(proj, { id: 'shop', engine: 'mariadb', database: 'other' })).toBeNull();
    expect(await tables(proj, d)).toEqual([{ name: 'customers', type: 'table' }, { name: 'odd-name$', type: 'table' }, { name: 'orders', type: 'table' }]);    // A password with quotes and a backslash survives the option file.
    admin(`CREATE USER 'q_user'@'localhost' IDENTIFIED BY 'a"b\\\\c\\'d'; GRANT SELECT ON shop.* TO 'q_user'@'localhost';`);
    saveLogin(proj, d, 'q_user', 'a"b\\c\'d');
    expect((await query(proj, d, 'SELECT CURRENT_USER() AS u')).rows).toEqual([['q_user@localhost']]);
    admin("DROP USER 'q_user'@'localhost'");
  });

  it('reads rows, masks what looks secret unless asked, caps the rows, and keeps NULL apart from text', async () => {
    declare([{ id: 'shop', engine: 'mariadb', database: 'shop' }]);
    const d = declarationOf(proj, 'shop');
    saveLogin(proj, d, 'owner_ro', 'pw-ro-1');
    const r = await tableRows(proj, d, 'customers');
    expect(r.columns).toEqual(['id', 'name', 'password', 'note']);
    expect(r.rows[0]).toEqual(['1', 'Ana', MASK, null]);
    expect(r.rows[1]).toEqual(['2', 'Ben <b>&', MASK, MASK]); // an API key in an ordinary column
    expect(r.masked).toBe(4);
    const open = await tableRows(proj, d, 'customers', { unmask: true });
    expect(open.rows[0][2]).toBe('hunter2-Secret');
    const two = await query(proj, d, 'SELECT id FROM customers ORDER BY id', { maxRows: 2 });
    expect(two).toMatchObject({ rows: [['1'], ['2']], truncated: true });
    await expect(tableRows(proj, d, 'customers`; DROP TABLE x; --')).rejects.toMatchObject({ statusCode: 400 });
  });

  it("a query with its own large LIMIT still shows the first rows picked, not an 'over 8 MB' error", async () => {
    declare([{ id: 'shop', engine: 'mariadb', database: 'shop' }]);
    const d = declarationOf(proj, 'shop');
    saveLogin(proj, d, 'owner_ro', 'pw-ro-1');
    // Its own LIMIT outranks the session's row limit: about 20 MB would come back if it were all read.
    const sql = "SELECT seq AS i, REPEAT('x', 200) AS pad FROM seq_1_to_100000 ORDER BY seq LIMIT 100000";
    const r = await query(proj, d, sql, { maxRows: 50 });
    expect(r.rows.length).toBe(50);
    expect(r.rows[0][0]).toBe('1');
    expect(r.rows[49][0]).toBe('50');
    expect(r.truncated).toBe(true);
    // Several statements: the last one's rows, capped the same way.
    const two = await query(proj, d, `SELECT 1 AS one; ${sql}`, { maxRows: 5 });
    expect(two).toMatchObject({ rows: [['1', 'x'.repeat(200)], ['2', 'x'.repeat(200)], ['3', 'x'.repeat(200)], ['4', 'x'.repeat(200)], ['5', 'x'.repeat(200)]], truncated: true, statements: 2 });
  }, 30_000);

  it('a query that only reaches the normal row limit still runs the statements after it', async () => {
    declare([{ id: 'shop', engine: 'mariadb', database: 'shop' }]);
    const d = declarationOf(proj, 'shop');
    saveLogin(proj, d, 'owner_ro', 'pw-ro-1');
    for (let i = 0; i < 3; i++) {
      const r = await query(proj, d, 'SELECT seq FROM seq_1_to_100000 ORDER BY seq; SELECT COUNT(*) AS n FROM seq_1_to_100000', { maxRows: 5 });
      expect(r).toMatchObject({ columns: ['n'], rows: [['100000']], truncated: false, statements: 2 });
    }
    // A later statement's error still shows after a set that only reached the row limit.
    await expect(query(proj, d, 'SELECT seq FROM seq_1_to_100000; SELECT * FROM no_such_table', { maxRows: 5 })).rejects.toThrow(/no_such_table/);
  }, 30_000);

  it('read-only is the database\'s doing: writes, other databases, files and the client\'s own commands are refused', async () => {
    declare([{ id: 'shop', engine: 'mariadb', database: 'shop' }]);
    const d = declarationOf(proj, 'shop');
    saveLogin(proj, d, 'owner_ro', 'pw-ro-1');
    await expect(query(proj, d, "INSERT INTO customers VALUES (9, 'z', 'z', 'z')")).rejects.toThrow(/INSERT command denied/);
    await expect(query(proj, d, 'SET SESSION TRANSACTION READ WRITE; DELETE FROM orders')).rejects.toThrow(/DELETE command denied/);
    await expect(query(proj, d, 'SELECT * FROM other.private')).rejects.toThrow(/denied/);
    await expect(query(proj, d, "SELECT * FROM customers INTO OUTFILE '/tmp/cw-out.txt'")).rejects.toThrow(/denied/);
    await expect(query(proj, d, 'SELECT 1;\n\\! touch /tmp/cw-pwned\nSELECT 2')).rejects.toThrow(/Unknown command/);
    expect(fs.existsSync('/tmp/cw-pwned')).toBe(false);
    expect(admin('SELECT COUNT(*) FROM shop.customers')).toContain('3');
  });

  it('a slow query is stopped by the server\'s statement time limit', async () => {
    declare([{ id: 'shop', engine: 'mariadb', database: 'shop' }]);
    const d = declarationOf(proj, 'shop');
    saveLogin(proj, d, 'owner_ro', 'pw-ro-1');
    const started = Date.now();
    await expect(query(proj, d, 'SELECT SLEEP(30) FROM customers')).rejects.toThrow(/max_statement_time|interrupted/);
    expect(Date.now() - started).toBeLessThan(20_000);
  }, 40_000);

  it('a run past its time: the query is stopped on the server (KILL QUERY with the same login), not left running', async () => {
    declare([{ id: 'shop', engine: 'mariadb', database: 'shop' }]);
    const d = declarationOf(proj, 'shop');
    saveLogin(proj, d, 'owner_ro', 'pw-ro-1');
    setRunLimitForTests(2500);
    try {
      // Busy work the server doesn't stop by itself when the client goes (unlike SLEEP), well under the 10 s limit's reach.
      await expect(query(proj, d, "SELECT BENCHMARK(20000000000, MD5('x')) AS slow_one")).rejects.toMatchObject({ statusCode: 408 });
    } finally { setRunLimitForTests(null); }
    let running = '';
    for (let i = 0; i < 12; i++) {
      running = admin("SELECT COUNT(*) AS n FROM information_schema.PROCESSLIST WHERE USER = 'owner_ro' AND INFO LIKE '%slow_one%'");
      if (/n\n0/.test(running)) break;
      await new Promise((r) => setTimeout(r, 250));
    }
    expect(running).toMatch(/n\n0/);
  }, 30_000);

  it('a login that can\'t sign in never replaces one that works', async () => {
    declare([{ id: 'shop', engine: 'mariadb', database: 'shop' }]);
    const d = declarationOf(proj, 'shop');
    await trySaveLogin(proj, d, 'owner_ro', 'pw-ro-1');
    await expect(trySaveLogin(proj, d, 'owner_ro', 'wrong')).rejects.toMatchObject({ statusCode: 400 });
    expect(loginOf(proj, d)).toMatchObject({ user: 'owner_ro' });
    expect((await query(proj, d, 'SELECT 1 AS one')).rows).toEqual([['1']]);
    expect(fs.readdirSync(loginStore()).filter((n) => n.includes('.try.'))).toEqual([]);
  });

  it('table names with "-" and "$" open, safely quoted', async () => {
    declare([{ id: 'shop', engine: 'mariadb', database: 'shop' }]);
    const d = declarationOf(proj, 'shop');
    saveLogin(proj, d, 'owner_ro', 'pw-ro-1');
    expect((await tables(proj, d)).map((x) => x.name)).toContain('odd-name$');
    expect((await tableRows(proj, d, 'odd-name$')).rows).toEqual([['7']]);
  });

  it('clean edition: two presses of Create make one login, one after the other', async () => {
    restoreEdition();
    restoreEdition = setEditionForTests('clean');
    declare([{ id: 'shop', engine: 'mariadb', database: 'shop' }]);
    const d = declarationOf(proj, 'shop');
    const plan = loginPlan(proj, d);
    const [a, b] = await Promise.all([createLogin(t.ctx, proj, d, plan.hash), createLogin(t.ctx, proj, d, plan.hash)]);
    expect(a.user).toBe(plan.user);
    expect(b.user).toBe(plan.user);
    expect((await tableRows(proj, d, 'orders')).rows).toHaveLength(2); // the kept password is the one the server has
    admin(`DROP USER '${plan.user}'@'localhost'`);
  });

  it('clean edition: creates a SELECT-only login after showing the exact SQL, and only that SQL', async () => {
    restoreEdition();
    restoreEdition = setEditionForTests('clean');
    declare([{ id: 'shop', engine: 'mariadb', database: 'shop' }]);
    const d = declarationOf(proj, 'shop');
    const plan = loginPlan(proj, d);
    expect(plan.sql).toMatch(/^CREATE OR REPLACE USER 'cw_ro_[0-9a-f]{12}'@'localhost' IDENTIFIED BY '<a new random password, kept only by CodeWorks>';\nGRANT SELECT, SHOW VIEW ON `shop`\.\* TO 'cw_ro_[0-9a-f]{12}'@'localhost';\n$/);
    await expect(createLogin(t.ctx, proj, d, 'not-the-hash')).rejects.toMatchObject({ statusCode: 409 });
    const made = await createLogin(t.ctx, proj, d, plan.hash);
    expect(made).toMatchObject({ user: plan.user, created: true });
    expect(admin(`SHOW GRANTS FOR '${plan.user}'@'localhost'`)).toMatch(/GRANT SELECT, SHOW VIEW ON `shop`\.\*/);
    expect((await tableRows(proj, d, 'orders')).rows).toEqual([['10', '1', '9.50'], ['11', '2', '20.00']]);
    await expect(query(proj, d, 'UPDATE orders SET total = 0')).rejects.toThrow(/UPDATE command denied/);
    await expect(query(proj, d, 'SELECT * FROM other.private')).rejects.toThrow(/denied/);
    admin(`DROP USER '${plan.user}'@'localhost'`);
  });

  it('clean edition: a name with "_" grants exactly that database, never one its pattern matches', async () => {
    restoreEdition();
    restoreEdition = setEditionForTests('clean');
    declare([{ id: 'ab', engine: 'mariadb', database: 'a_b' }]);
    const d = declarationOf(proj, 'ab');
    const plan = loginPlan(proj, d);
    expect(plan.sql).toContain('GRANT SELECT, SHOW VIEW ON `a\\_b`.*');
    await createLogin(t.ctx, proj, d, plan.hash);
    expect(admin(`SHOW GRANTS FOR '${plan.user}'@'localhost'`)).toContain('GRANT SELECT, SHOW VIEW ON `a\\\\_b`.*');
    expect((await query(proj, d, 'SELECT x FROM t')).rows).toEqual([['1']]);
    await expect(query(proj, d, 'SELECT x FROM axb.t')).rejects.toThrow(/denied/);
    admin(`DROP USER '${plan.user}'@'localhost'`);
  });

  it('clean edition: a login the server says can do more than read its one database is dropped again, and nothing is kept', async () => {
    restoreEdition();
    restoreEdition = setEditionForTests('clean');
    declare([{ id: 'ab', engine: 'mariadb', database: 'a_b' }]);
    const d = declarationOf(proj, 'ab');
    setGrantEscapeForTests(false); // the pattern a_b: it would match axb too
    const plan = loginPlan(proj, d);
    try {
      await expect(createLogin(t.ctx, proj, d, plan.hash)).rejects.toThrow(/could do more than read a_b, so it was removed again/);
    } finally { setGrantEscapeForTests(true); }
    expect(admin(`SELECT COUNT(*) AS n FROM mysql.user WHERE User = '${plan.user}'`)).toMatch(/n\n0/);
    expect(loginOf(proj, d)).toBeNull();
  });

  it('never a login for MariaDB\'s own databases', async () => {
    restoreEdition();
    restoreEdition = setEditionForTests('clean');
    for (const db of ['mysql', 'information_schema', 'Performance_Schema', 'sys']) expect(checkDeclaration({ id: 'x', engine: 'mariadb', database: db })).toMatch(/MariaDB's own database/);
    expect(() => loginPlan(proj, { id: 'x', engine: 'mariadb', database: 'mysql' })).toThrow(/MariaDB's own database/);
    expect(admin("SELECT COUNT(*) AS n FROM mysql.user WHERE User LIKE 'cw\\_ro\\_%'")).toMatch(/n\n0/);
  });

  it('Draw layout writes an erDiagram of the tables and keys, never through a link', async () => {
    declare([{ id: 'shop', engine: 'mariadb', database: 'shop' }]);
    const d = declarationOf(proj, 'shop');
    saveLogin(proj, d, 'owner_ro', 'pw-ro-1');
    const l = await layoutText(proj, d);
    expect(l.tables).toBe(3);
    expect(l.text).toContain('    odd-name_ {');
    expect(l.text).toMatch(/^erDiagram\n/);
    expect(l.text).toContain('    customers {\n        int id PK\n        varchar name\n        varchar password\n        text note\n    }');
    expect(l.text).toContain('        int customer_id FK');
    expect(l.text).toContain('    customers ||--o{ orders : "customer_id"');
    expect(writeLayout(proj, d, l.text)).toBe('docs/diagrams/shop-schema.mmd');
    expect(fs.readFileSync(path.join(proj, 'docs/diagrams/shop-schema.mmd'), 'utf8')).toBe(l.text);
    fs.rmSync(path.join(proj, 'docs'), { recursive: true });
    fs.mkdirSync(path.join(root, 'away'));
    fs.symlinkSync(path.join(root, 'away'), path.join(proj, 'docs'));
    expect(() => writeLayout(proj, d, l.text)).toThrow(/isn't a plain folder/);
    expect(fs.readdirSync(path.join(root, 'away'))).toEqual([]);
  });
});

describe.skipIf(!has('/usr/bin/bwrap'))('SQLite, a file in the project', () => {
  const makeDb = () => {
    fs.mkdirSync(path.join(proj, 'data'), { recursive: true });
    const db = new Database(path.join(proj, 'data/app.db'));
    db.exec("CREATE TABLE users (id INTEGER PRIMARY KEY, email TEXT, api_key TEXT); CREATE TABLE posts (id INTEGER PRIMARY KEY, user_id INTEGER REFERENCES users(id), body TEXT);"
      + "INSERT INTO users VALUES (1, 'a@b.c', 'k1'), (2, 'd@e.f', 'k2'); INSERT INTO posts VALUES (1, 1, 'hello');");
    db.close();
    declare([{ id: 'app', engine: 'sqlite', file: 'data/app.db' }]);
    return declarationOf(proj, 'app');
  };

  it('lists tables, reads rows with masking, and draws the layout', async () => {
    const d = makeDb();
    expect(await tables(proj, d)).toEqual([{ name: 'posts', type: 'table' }, { name: 'users', type: 'table' }]);
    expect((await tableRows(proj, d, 'users')).rows).toEqual([['1', 'a@b.c', MASK], ['2', 'd@e.f', MASK]]);
    expect((await query(proj, d, 'SELECT COUNT(*) AS n FROM posts')).rows).toEqual([['1']]);
    const l = await layoutText(proj, d);
    expect(l.text).toContain('    users ||--o{ posts : "user_id"');
  });

  it('only reads: writes, ATTACH and more than one statement are refused, and the file is unchanged', async () => {
    const d = makeDb();
    const before = fs.readFileSync(path.join(proj, 'data/app.db'));
    await expect(query(proj, d, "INSERT INTO users VALUES (3, 'x', 'y')")).rejects.toThrow(/Only a statement that returns rows/);
    await expect(query(proj, d, "ATTACH DATABASE '/etc/passwd' AS p")).rejects.toThrow(/Only a statement that returns rows/);
    await expect(query(proj, d, 'SELECT 1; DELETE FROM users')).rejects.toThrow(/more than one statement|one statement/);
    await expect(query(proj, d, 'DELETE FROM users RETURNING id')).rejects.toThrow(/readonly|read-only/i);
    expect(fs.readFileSync(path.join(proj, 'data/app.db')).equals(before)).toBe(true);
  });

  it('a file reached through a link is never opened: a linked folder, or the file itself a link', async () => {
    const d = makeDb();
    fs.renameSync(path.join(proj, 'data'), path.join(root, 'realdata'));
    fs.symlinkSync(path.join(root, 'realdata'), path.join(proj, 'data'));
    await expect(tables(proj, d)).rejects.toThrow(/is a link/);
    fs.unlinkSync(path.join(proj, 'data'));
    fs.mkdirSync(path.join(proj, 'data'));
    fs.symlinkSync(path.join(root, 'realdata', 'app.db'), path.join(proj, 'data', 'app.db'));
    await expect(tables(proj, d)).rejects.toThrow(/is a link/);
  });

  it('the sandbox gets the file that was opened, by its handle: swapping the path afterwards changes nothing', async () => {
    const d = makeDb();
    // Another database put at the same path while a query runs must not be the one read: the child reads the handle
    // CodeWorks opened. Swap it right after the open, before the sandbox starts.
    const other = new Database(path.join(root, 'other.db'));
    other.exec("CREATE TABLE secrets (x TEXT); INSERT INTO secrets VALUES ('not this one')");
    other.close();
    const realOpen = fs.openSync;
    let swapped = false;
    (fs as { openSync: typeof fs.openSync }).openSync = ((p: fs.PathLike, ...rest: unknown[]) => {
      const fd = (realOpen as (...a: unknown[]) => number)(p, ...rest);
      if (!swapped && String(p) === path.join(proj, 'data/app.db')) {
        swapped = true;
        fs.renameSync(path.join(proj, 'data/app.db'), path.join(root, 'moved.db'));
        fs.symlinkSync(path.join(root, 'other.db'), path.join(proj, 'data/app.db'));
      }
      return fd;
    }) as typeof fs.openSync;
    try {
      // The handle's own path no longer is data/app.db (the file was moved): refused, never the other file.
      await expect(tables(proj, d)).rejects.toThrow(/changed while it was being opened/);
    } finally { (fs as { openSync: typeof fs.openSync }).openSync = realOpen; }
    expect(swapped).toBe(true);
  });

  it('a database in WAL mode shows its newest changes (its -wal and -shm files are passed in too)', async () => {
    const d = makeDb();
    const writer = new Database(path.join(proj, 'data/app.db'));
    try {
      writer.pragma('journal_mode = WAL');
      writer.pragma('wal_autocheckpoint = 0');
      writer.exec("INSERT INTO posts VALUES (2, 1, 'only in the wal')");
      expect(fs.statSync(path.join(proj, 'data/app.db-wal')).size).toBeGreaterThan(0);
      expect((await query(proj, d, 'SELECT body FROM posts ORDER BY id')).rows).toEqual([['hello'], ['only in the wal']]);
    } finally { writer.close(); }
  });

  it('a file with another name too (a hard link) is never opened', async () => {
    const d = makeDb();
    fs.linkSync(path.join(proj, 'data/app.db'), path.join(root, 'elsewhere.db'));
    await expect(tables(proj, d)).rejects.toThrow(/another name too \(a hard link\)/);
  });

  it('without bubblewrap nothing runs', async () => {
    const d = makeDb();
    setDatabaseSandboxForTests(false);
    expect(cantRun('sqlite')).toMatch(/Bubblewrap isn't installed/);
    await expect(tables(proj, d)).rejects.toMatchObject({ statusCode: 503 });
  });
});

describe('declarations are changed in the file as it is now', () => {
  it('add and remove keep every other entry and field; a file that isn\'t a list is never overwritten', () => {
    write(DECLARATION_FILE, JSON.stringify({ note: 'kept', databases: [{ id: 'a', engine: 'mariadb', database: 'a', label: 'mine' }, { id: 'odd', engine: 'oracle' }] }));
    changeDeclarations(proj, { add: { id: 'b', engine: 'sqlite', file: 'b.db' } });
    let v = JSON.parse(fs.readFileSync(path.join(proj, DECLARATION_FILE), 'utf8'));
    expect(v).toEqual({ note: 'kept', databases: [{ id: 'a', engine: 'mariadb', database: 'a', label: 'mine' }, { id: 'odd', engine: 'oracle' }, { id: 'b', engine: 'sqlite', file: 'b.db' }] });
    changeDeclarations(proj, { remove: 'a' });
    v = JSON.parse(fs.readFileSync(path.join(proj, DECLARATION_FILE), 'utf8'));
    expect(v.databases.map((x: { id: string }) => x.id)).toEqual(['odd', 'b']);
    expect(() => changeDeclarations(proj, { remove: 'zz' })).toThrow(/no database by that name/);
    write(DECLARATION_FILE, '{ broken');
    expect(() => changeDeclarations(proj, { add: { id: 'c', engine: 'mariadb', database: 'c' } })).toThrow(/Fix it by hand first/);
    expect(fs.readFileSync(path.join(proj, DECLARATION_FILE), 'utf8')).toBe('{ broken');
  });
});

describe('masking and names', () => {
  it('column names hide values as whole words only; a secret-looking column name or alias is hidden too', () => {
    for (const c of ['password', 'user_password', 'apiKey', 'api_key', 'APIKEY', 'refresh_token', 'Salt', 'pwd', 'secret']) expect(secretColumn(c), c).toBe(true);
    for (const c of ['passed', 'compass', 'basalt', 'bypass', 'tokenizer_name', 'keyword']) expect(secretColumn(c), c).toBe(false);
    const key = 'sk-' + 'ant-api03-abcdefghijklmnopqrstuvwxyz0123456789ABCDEFGH';
    const r = maskResult({ columns: ['id', key], rows: [['1', 'x']] }, 10, false);
    expect(r.columns).toEqual(['id', MASK]);
    expect(r.masked).toBe(1);
    expect(maskResult({ columns: ['id', key], rows: [['1', 'x']] }, 10, true).columns).toEqual(['id', key]);
  });

  it('Mermaid names never start with a digit', () => {
    expect(mermaidName('2fa_codes')).toBe('_2fa_codes');
    expect(mermaidName('a b')).toBe('a_b');
  });
});

describe('the logins store, for Delete project and Take everything with me', () => {
  it('exports who signs in to what, never a password, and erases this project\'s logins only', async () => {
    const store = fs.mkdtempSync(path.join(os.tmpdir(), 'cwdbstore-'));
    setDatabaseTestPaths({ store });
    try {
      declare([{ id: 'shop', engine: 'mariadb', database: 'shop' }]);
      saveLogin(proj, declarationOf(proj, 'shop'), 'owner_ro', 'pw-secret-9');
      const other = path.join(root, 'other');
      fs.mkdirSync(other);
      saveLogin(other, { id: 'x', engine: 'mariadb', database: 'x' }, 'u', 'p');
      const s = feature.stores![0];
      if (!s.perProject) throw new Error('per project');
      const files = await s.exportProject(t.ctx, proj);
      expect(files.map((f) => f.path)).toEqual(['logins.json']);
      expect(String(files[0].data)).toContain('owner_ro');
      expect(String(files[0].data)).not.toContain('pw-secret-9');
      // The project's scratch login (database restore points) and copy-database login, with their passwords, go too;
      // another project's stay.
      const tagOf = (p: string) => projectTag(fs.realpathSync(p));
      for (const [p, kind] of [[proj, 'scr'], [proj, 'lane'], [other, 'scr']] as const) {
        fs.writeFileSync(path.join(store, `${tagOf(p)}.${kind}.cnf`), '[client]\npassword=pw-scratch-1\n', { mode: 0o600 });
        fs.writeFileSync(path.join(store, `${tagOf(p)}.${kind}.json`), JSON.stringify({ project: fs.realpathSync(p), user: 'u', created: true }), { mode: 0o600 });
      }
      await s.eraseProject(t.ctx, proj);
      expect(loginsOfProject(proj)).toEqual([]);
      expect(loginsOfProject(other)).toHaveLength(1);
      expect(fs.readdirSync(store).filter((n) => n.startsWith(tagOf(proj))).sort()).toEqual([]);
      expect(fs.readdirSync(store).filter((n) => n.startsWith(tagOf(other))).sort()).toEqual([`${tagOf(other)}.scr.cnf`, `${tagOf(other)}.scr.json`]);
      forgetProjectLogins(other);
    } finally { setDatabaseTestPaths({ store: CAN ? path.join(base, 'logins') : null }); }
  });

  it('runs last in Delete project, and keeps the copy-database login while a copy site with a database is still recorded', async () => {
    const store = fs.mkdtempSync(path.join(os.tmpdir(), 'cwdbstore-'));
    setDatabaseTestPaths({ store });
    const real = fs.realpathSync(proj);
    const copy = path.join(root, 'copies-x', 'kept-site');
    try {
      const s = feature.stores![0];
      if (!s.perProject) throw new Error('per project');
      expect(s.eraseLast).toBe(true);
      const tag = projectTag(real);
      const put = (kind: string) => {
        fs.writeFileSync(path.join(store, `${tag}.${kind}.cnf`), '[client]\npassword=pw-scratch-1\n', { mode: 0o600 });
        fs.writeFileSync(path.join(store, `${tag}.${kind}.json`), JSON.stringify({ project: real, user: 'u', created: true }), { mode: 0o600 });
      };
      put('scr'); put('lane');
      putLane(t.ctx.kv, { copy, name: 'kept-site', project: proj, port: 7890, at: Date.now(), database: { id: 'shop', source: 'shop', name: 'cw_lane_x', structureOnly: false, state: 'ready', notes: [], at: Date.now() } });
      await s.eraseProject(t.ctx, proj);
      expect(fs.readdirSync(store).filter((n) => n.startsWith(tag)).sort()).toEqual([`${tag}.lane.cnf`, `${tag}.lane.json`]);
      // Once the site is gone, the next erase forgets the copy-database login too.
      dropLane(t.ctx.kv, copy);
      await s.eraseProject(t.ctx, proj);
      expect(fs.readdirSync(store).filter((n) => n.startsWith(tag))).toEqual([]);
    } finally { dropLane(t.ctx.kv, copy); setDatabaseTestPaths({ store: CAN ? path.join(base, 'logins') : null }); }
  });

  it('parses the client\'s XML, NULL apart from the text "NULL"', () => {
    expect(parseXml('<?xml version="1.0"?>\n<resultset statement="x" xmlns:xsi="y">\n  <row>\n\t<field name="a&amp;b">NULL</field>\n\t<field name="c" xsi:nil="true" />\n  </row>\n</resultset>\n'))
      .toEqual([{ columns: ['a&b', 'c'], rows: [['NULL', null]] }]);
    expect(parseXml('<resultset statement="x"></resultset>')).toEqual([{ columns: [], rows: [] }]);
  });
});

describe('routes, on and off', () => {
  let app: FastifyInstance;
  // Every Database route is the owner's only (lib/personCheck.ts personRefusal): the calls here are the browser's (the login,
  // its token and Apache's stamp, on a connection counted as Apache's for the length of the test).
  const h = () => browserHeaders(t);
  let wasVia: ((r: ViaReq) => boolean) | null = null;
  beforeEach(async () => {
    const f = await loadFeatures(t.ctx, { root: FEATURES });
    expect(f.problems.filter((p) => p.includes('/database'))).toEqual([]);
    app = await buildApp(t.ctx, [f.routes]);
    wasVia = setViaApacheForTests(viaTestHeader);
  });
  afterEach(async () => { setViaApacheForTests(wasVia); setCallingPane(null); await stopFeatures(); await app.close(); });

  /** What a session's program would try as the login's word (never a real one). */
  const SESSION_TRY = 'tried-by-a-session';
  /** Every Database route, with a body or query that would otherwise do its work on the SQLite declaration `app`. */
  const everyRoute = (): Array<{ method: 'GET' | 'PUT' | 'POST'; url: string; payload?: Record<string, unknown> }> => {
    const qs = (o: Record<string, string>) => new URLSearchParams(o).toString();
    return [
      { method: 'GET', url: `/api/database?${qs({ folder: proj })}` },
      { method: 'PUT', url: '/api/database/declarations', payload: { folder: proj, add: { id: 'more', engine: 'sqlite', file: 'data/more.db' } } },
      { method: 'POST', url: '/api/database/login', payload: { folder: proj, id: 'shop', user: 'owner_ro', password: SESSION_TRY } },
      { method: 'POST', url: '/api/database/login/plan', payload: { folder: proj, id: 'shop' } },
      { method: 'POST', url: '/api/database/login/create', payload: { folder: proj, id: 'shop', hash: 'x' } },
      { method: 'POST', url: '/api/database/login/forget', payload: { folder: proj, id: 'shop' } },
      { method: 'GET', url: `/api/database/tables?${qs({ folder: proj, id: 'app' })}` },
      { method: 'POST', url: '/api/database/rows', payload: { folder: proj, id: 'app', table: 'users', unmask: true } },
      { method: 'POST', url: '/api/database/query', payload: { folder: proj, id: 'app', sql: 'SELECT api_key FROM users', unmask: true } },
      { method: 'POST', url: '/api/database/layout', payload: { folder: proj, id: 'app' } },
    ];
  };

  it('every route refuses a session-style call (the login and its token, no Apache) with 403, and nothing is read or changed', async () => {
    fs.mkdirSync(path.join(proj, 'data'), { recursive: true });
    const db = new Database(path.join(proj, 'data/app.db'));
    db.exec("CREATE TABLE users (id INTEGER PRIMARY KEY, api_key TEXT); INSERT INTO users VALUES (1, 'k-secret-1');");
    db.close();
    write(DECLARATION_FILE, JSON.stringify({ databases: [{ id: 'app', engine: 'sqlite', file: 'data/app.db' }, { id: 'shop', engine: 'mariadb', database: 'shop' }] }));
    const declared = fs.readFileSync(path.join(proj, DECLARATION_FILE), 'utf8');
    const session = { cookie: t.cookie, 'x-csrf-token': t.csrf };
    for (const r of everyRoute()) {
      // a session's program: the login and its token read from the data folder, no Apache stamp, not on Apache's connection
      const a = await app.inject({ method: r.method, url: r.url, headers: session, ...(r.payload ? { payload: r.payload } : {}) });
      expect(a.statusCode, `${r.method} ${r.url} session`).toBe(403);
      expect(a.json().error, r.url).toMatch(/^Only you can use the Database window/);
      expect(a.body, r.url).not.toContain('k-secret-1');
      // even the browser's headers are refused when the call comes from a Claude session's programs
      setCallingPane(async () => ({ tmux: 'cw-demo-1', id: 'S' }));
      try {
        const b = await app.inject({ method: r.method, url: r.url, headers: h(), ...(r.payload ? { payload: r.payload } : {}) });
        expect(b.statusCode, `${r.method} ${r.url} from a session`).toBe(403);
        expect(b.json().error, r.url).toMatch(/came from a Claude session/);
      } finally { setCallingPane(null); }
    }
    // Apache's stamp too (read from the data folder), but the connection's other end isn't Apache's (no x-test-via marker)
    const stamped = await app.inject({ method: 'POST', url: '/api/database/query', headers: { ...session, 'x-cw-device': PROXY_SECRET }, payload: { folder: proj, id: 'app', sql: 'SELECT api_key FROM users', unmask: true } });
    expect(stamped.statusCode).toBe(403);
    expect(stamped.json().error).toMatch(/did not come through Apache/);
    expect(stamped.body).not.toContain('k-secret-1');
    expect(fs.readFileSync(path.join(proj, DECLARATION_FILE), 'utf8')).toBe(declared);
    expect(loginOf(proj, declarationOf(proj, 'shop'))).toBeNull();
    expect(fs.existsSync(path.join(proj, 'docs/diagrams/app-schema.mmd'))).toBe(false);
  });

  it.skipIf(!has('/usr/bin/bwrap'))('the browser\'s call reads the SQLite database (masked unless asked) and draws its layout', async () => {
    fs.mkdirSync(path.join(proj, 'data'), { recursive: true });
    const db = new Database(path.join(proj, 'data/app.db'));
    db.exec("CREATE TABLE users (id INTEGER PRIMARY KEY, api_key TEXT); INSERT INTO users VALUES (1, 'k-secret-1');");
    db.close();
    write(DECLARATION_FILE, JSON.stringify({ databases: [{ id: 'app', engine: 'sqlite', file: 'data/app.db' }] }));
    const tablesOk = await app.inject({ method: 'GET', url: `/api/database/tables?${new URLSearchParams({ folder: proj, id: 'app' })}`, headers: h() });
    expect(tablesOk.json()).toEqual({ tables: [{ name: 'users', type: 'table' }] });
    const masked = await app.inject({ method: 'POST', url: '/api/database/query', headers: h(), payload: { folder: proj, id: 'app', sql: 'SELECT api_key FROM users' } });
    expect(masked.statusCode).toBe(200);
    expect(masked.body).not.toContain('k-secret-1');
    const shown = await app.inject({ method: 'POST', url: '/api/database/query', headers: h(), payload: { folder: proj, id: 'app', sql: 'SELECT api_key FROM users', unmask: true } });
    expect(shown.json()).toMatchObject({ rows: [['k-secret-1']] });
    expect((await app.inject({ method: 'POST', url: '/api/database/layout', headers: h(), payload: { folder: proj, id: 'app' } })).json()).toMatchObject({ path: 'docs/diagrams/app-schema.mmd', tables: 1 });
  });

  it('declares and lists over HTTP (signed in, CSRF for writes); never a password; off answers the marked 404', async () => {
    const q = new URLSearchParams({ folder: proj }).toString();
    expect((await app.inject({ method: 'GET', url: `/api/database?${q}` })).statusCode).toBe(401);
    expect((await app.inject({ method: 'PUT', url: '/api/database/declarations', headers: { cookie: t.cookie }, payload: { folder: proj, add: { id: 'shop', engine: 'mariadb', database: 'shop' } } })).statusCode).toBe(403);
    const put = await app.inject({ method: 'PUT', url: '/api/database/declarations', headers: h(), payload: { folder: proj, add: { id: 'shop', engine: 'mariadb', database: 'shop' } } });
    expect(put.statusCode).toBe(200);
    expect((await app.inject({ method: 'PUT', url: '/api/database/declarations', headers: h(), payload: { folder: proj, add: { id: 'shop', engine: 'mariadb', database: 'other' } } })).statusCode).toBe(409);
    if (CAN) {
      const bad = await app.inject({ method: 'POST', url: '/api/database/login', headers: h(), payload: { folder: proj, id: 'shop', user: 'owner_ro', password: 'wrong' } });
      expect(bad.statusCode).toBe(400);
      expect(bad.body).not.toContain('wrong');
      expect(loginOf(proj, declarationOf(proj, 'shop'))).toBeNull(); // forgotten again
      expect((await app.inject({ method: 'POST', url: '/api/database/login', headers: h(), payload: { folder: proj, id: 'shop', user: 'owner_ro', password: 'pw-' + 'ro-1' } })).statusCode).toBe(200);
    }
    const list = await app.inject({ method: 'GET', url: `/api/database?${q}`, headers: h() });
    expect(list.json()).toMatchObject({ folder: proj, canCreateLogin: false, declarations: [{ id: 'shop', engine: 'mariadb', database: 'shop' }] });
    expect(list.body).not.toContain('pw-ro-1');
    // Home edition: CodeWorks doesn't create logins.
    expect((await app.inject({ method: 'POST', url: '/api/database/login/plan', headers: h(), payload: { folder: proj, id: 'shop' } })).statusCode).toBe(403);
    if (CAN) {
      const r = await app.inject({ method: 'POST', url: '/api/database/query', headers: h(), payload: { folder: proj, id: 'shop', sql: 'SELECT name FROM customers ORDER BY id' } });
      expect(r.json()).toMatchObject({ columns: ['name'], rows: [['Ana'], ['Ben <b>&'], ['Cy']] });
      expect((await app.inject({ method: 'POST', url: '/api/database/layout', headers: h(), payload: { folder: proj, id: 'shop' } })).json()).toMatchObject({ path: 'docs/diagrams/shop-schema.mmd', tables: 3 });
    }
    expect((await app.inject({ method: 'GET', url: `/api/database/tables?${new URLSearchParams({ folder: proj, id: 'nope' })}`, headers: h() })).statusCode).toBe(404);
    await setFeatureOn('database', false);
    const off = await app.inject({ method: 'GET', url: `/api/database?${q}`, headers: h() });
    expect(off.statusCode).toBe(404);
    expect(off.headers['x-codeworks-feature-off']).toBe('database');
    await setFeatureOn('database', true);
  }, 40_000);
});
