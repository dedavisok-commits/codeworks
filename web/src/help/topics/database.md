---
id: database
title: Database window
kind: window
feature: database
covers:
  - server/src/features/database/
  - web/src/features/database/
keywords: database, databases, mariadb, mysql, sqlite, sql, query, select, table, tables, rows, columns, read-only, read only, login, password, declare, databases.json, layout, draw layout, er diagram, schema, masked, hidden values, row limit, lamp
stamp: c9d695a207dc
---
# Database window

Look inside a project's databases: their tables, the first rows of each, and the answer to a query you type. It only reads, and it only shows databases the project declares: it never lists what the server holds. **Draw layout** draws the tables and how they connect, for the Flowchart window. It is part of the Engineering features (Settings › Features).

## How to open it

Add a window (a screen's **Add window**, or a window's header menu) and pick **Database**, or add the **Code** group, which holds it as a tab beside Files, Code and Changes. It works on the project the session was started in. A session in a folder that isn't a project shows "This folder isn't a project".


## Walkthrough

1. **Declare a database**: press **Declare databases…**, pick the kind (**MariaDB** or **SQLite file**), give it a short name for this window (like `shop`), and type the database's exact name (MariaDB) or the file's path in the project (SQLite, like `data/app.db`). Press **Add**. It is saved in the project's `.codeworks/databases.json`: names only, never a password.
2. **Sign in** (MariaDB only, once per database):
   - In the clean edition, **Create a read-only login…** shows the exact SQL first: a login of its own that can only read this one database (SELECT and SHOW VIEW, nothing else). Press **Create the login**. CodeWorks runs it with this server account's own MariaDB login and keeps the new password itself.
   - Or type a **Login** and **Password** that already exist and press **Sign in**. CodeWorks tries them once; a login that can't sign in is not kept.
3. **Browse**: the tables are on the left. Click one to see its first rows.
4. **Query**: type a query in the box and press **Run** (or Ctrl+Enter). **Rows** sets how many rows come back (50, 200 or 1000). A query with its own larger `LIMIT` still shows only those rows: CodeWorks stops reading once they have come (with several statements, the ones after it don't run then).
5. **Hidden values**: values that look like passwords or keys show as `••••••`, and so does every value in a column named like one (password, token, secret, api_key...). Tick **Show hidden values** to see them.
6. **Draw layout**: writes `docs/diagrams/<name>-schema.mmd`, the tables, their columns and keys as a diagram. Open it in the Flowchart window. Drawing again replaces that file.

## What each part does

- **Only declared databases.** The window, and CodeWorks, never ask the server for its list of databases. You type the name; every query runs in that one database.
- **Never MariaDB's own databases** (mysql, information_schema, performance_schema, sys): they can't be declared.
- **Read-only, enforced by the database.** A login CodeWorks creates can only read its one database (a `_` or `%` in the name is taken literally, never as a pattern that could match other databases; CodeWorks checks what the server granted and removes the login again if it could do more): a write, another database, or writing a file is refused by MariaDB itself. Every query also asks for a read-only transaction, stops after 10 seconds, and returns at most the rows you picked. A login you name keeps its own rights: if it can write, a query could write. Use a login that can only read.
- **SQLite**: the file is opened read-only, one statement at a time, and only a statement that returns rows runs (so it can't reach another file). A file reached through a link, or one that has another name too (a hard link), is never opened, and the file is opened once: a file swapped in at the same path while a query starts is never the one read. A database in WAL mode is read with its `-wal` and `-shm` files, so it shows its newest changes.
- **Where the password goes**: into CodeWorks' own data folder, readable only by this server account. It never goes into the project, never to the browser, and never on a command line. A login you name is tried first: one that can't sign in never replaces one that works. **Forget login** removes CodeWorks' copy (a login CodeWorks created stays on the server until you drop it). Delete project (in [Data and retention](help:retention)) removes CodeWorks' copies of all the project's logins, the scratch login of [Database restore points](help:db-restore) and the login of its own copies' databases included. It does this after taking the project's [copy sites](help:lanes) away; when a copy database couldn't be dropped, the copy-database login is kept with its site, so Take away can still drop it, and it is forgotten once the last such site is taken away.
- **Only you.** Everything the window does, listing the declared databases included, works only from your own browser: it needs proof that the call came from it, your signed-in login and its token, through Apache (the program holding the other end of the connection must be Apache's own, which a Claude session's programs are not, whatever headers they add), carrying Apache's stamp for one of your devices. On a clean server the Cloudflare Access pass stands for Apache. Anything else, a Claude session's programs included, is refused (a 403, and nothing is read or changed), and so is a call it cannot tell. So a session can't use the window's routes to read a database through CodeWorks, or with hidden values shown. A session that can use sudo, or run code as www-data (for example a PHP page in a site Apache serves from a folder it can write), can get past it; this closes the way a session could act as you with only its own programs.
- **Every Claude session can read the stored logins.** CodeWorks and every Claude session run as the same account on this server, so a session can read the file that holds a stored login, and that login's rights reach every session. This is why you should store only a read-only login.
- **How queries run**: each one in a closed-off space (bubblewrap) that holds only the database program, the login and the database's connection: no network, none of the server's other files. Where bubblewrap isn't installed, the window says so and runs nothing.
- **The declaration** (`.codeworks/databases.json`) is read strictly: a link, a file that isn't plain, a bad entry or a name used twice is listed at the top of the window and left out. Changing it never gives access on its own: a MariaDB database is read only with a login set up for exactly that project and database. **Add** and **Remove** change only that one entry in the file as it is now; every other entry and field is kept, and a file that isn't a valid list is never overwritten (fix it by hand first).

## Tips and limits

- **Not a wall against Claude.** The window only reads, but Claude can still run `mariadb` in a terminal with whatever login it has, including a login stored here (see above). The read-only login prevents slips in this window, not determined misuse.
- **Real people's data**: values that look secret are hidden by default, but everything else in a row shows. Be careful what you share from it.
- **A slow query**: each statement is stopped by the server after 10 seconds. A run that goes on for 15 seconds in all is stopped too: CodeWorks first tells the server to stop its query (KILL QUERY, with the same login), then ends the program. On a small server a heavy query can still slow a live site while it runs.
- An SQLite file in WAL mode whose `-wal` file is there without its `-shm` file is refused plainly (it would show old data): close the program writing it, or try again in a moment.
- MariaDB isn't installed, or isn't running: the window says so. PostgreSQL isn't supported yet.
- Writing to a database, and Claude's own read-only database tool, aren't part of this window yet.
- Draw layout stops at 512 KB of diagram (a very large database) and says how many tables it drew.

## Related

- [Flowchart window](help:flowchart) (opens the layout)
- [Features](help:features)
