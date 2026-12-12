---
id: db-restore
title: Database restore points
kind: feature
feature: db-restore
covers:
  - server/src/features/db-restore/
  - web/src/features/db-restore/
keywords: database restore points, database copy, database copies, copy the database, put back the database, migration, migrate, before a database change, rollback data, undo a migration, row counts, mariadb-dump, dump, restore login, scratch database, cw_restore, safety, data lost, dropped column
stamp: fff7404e2e20
---
# Database restore points

A [restore point](help:glossary#restore-point) brings back a project's files, but not its database: after a migration that dropped a column, the code comes back and the data doesn't. With this feature on, restore points also keep a [database copy](help:glossary#database-copy) of each MariaDB database the project declares (in the [Database window](help:database)), and the Restore points tab can put a database back, after showing you its row counts then and now. These are short-lived safety copies (48 hours unless you change it), not backups. It is part of the Safety features (Settings › Features).

## How to open it

Open the **Changes** window, then its **Restore points** tab. **Database copies**, at the top of the left side, says which databases are copied. Pick a point: a point with a copy shows the database under its heading, with **Put back the database…**. It shows only for a project that has restore points switched on and declares a MariaDB database.

## Walkthrough

1. **Declare the database** in the Database window (its exact name), and switch restore points on for the project.
2. **The login that copies and puts back**:
   - On a clean server, CodeWorks uses this server account's own MariaDB login: nothing to set up.
3. **Copies are taken by themselves**:
   - **Before a database change**: when Claude is about to run a migration (`php artisan migrate`, `prisma migrate`, `alembic upgrade`, `rails db:migrate`, `flask db upgrade`, a package script named like `migrate` or `db:push`, and the like) or give SQL that drops, alters or deletes to the `mariadb` or `mysql` client, the command waits while CodeWorks takes a point (**Before a database change**) with a copy. It also looks past `sudo`, `env`, `timeout` and the like, inside `bash -c`, `ssh` and `docker exec`, and holds a command whose SQL it can't read ahead (`-e "$SQL"`): when unsure, it holds. If the copy takes over 4 minutes, the command is refused with "try again", never let through half-copied. When the database hasn't changed since its newest copy taken by hand or before a change, the point uses that copy, and its database line reads "N tables, X MB copied (unchanged since an earlier copy: the same files)" (it still offers Put back). A change in the last second, or a change of the database's shape (columns, indexes, views, triggers, procedures), always makes a new copy. A script whose name says migrate (`node scripts/migrate.js`, `npx tsx scripts/migrate.ts`) is held too. A change within a minute of a copy taken before a change goes ahead on that copy (a migration and then its seeding make one point, not two).
   - With every point you take by hand (**Take a point now**), and before every put-back.
   - With a prompt's or a ticked step's point, for a database of at most 50 MB that changed since its newest copy (the backstop for a change inside a script the hold can't see).
4. **Put a database back**: pick a point, then **Put back the database…**. A box shows each table's rows then and now (a table that is different is in bold). Tables made since the point are listed: they are kept unless you tick them. Tick **Put back the project's files from this point too** to put back both. Press **Put back the database**. If some files could not be put back, or were left alone (not recorded now or then, or changed meanwhile), the message names each one with why, and the files' own **Before a restore** point to undo them.
5. **What happens**: CodeWorks first takes a fresh point with a copy of the database as it is now (so you can undo this), makes a private copy of the point's files for this put-back (it hashes them and keeps them open with no name left to them; both loads below read only that copy and hash what they read, and it is hashed again just before the real load: the bytes that go into your database are the same bytes that were proved), puts the copy into a scratch database with the scratch login (its tables, rows and views, then its triggers, procedures and events, with the database's name swapped for the scratch one's) and checks it gives the same rows, then puts both files into the real database, checks the rows again, and drops the scratch one. If a step before the real load fails, the real database is left as it was. If the real load itself fails half way, the box says the database was only partly put back, and which **Before a restore** point (its time and number) holds it as it was. A table that is a view now, or a view that is a table now, is refused before anything loads. If the real database doesn't hold the copy's rows after the load (a site writing meanwhile), the box says so and names the undo point. A point whose database was declared under the same name for another database is never put into it.
6. **Undo**: pick the newest point, **Before a restore**, and put its database back.

## What each part does

- **Only declared databases** are copied or put back: never MariaDB's own (mysql, information_schema, performance_schema, sys).
- **Room in the store**: when the store is full, copies taken with a prompt or a ticked step go first, then the oldest points. Copies taken by hand and before a restore are kept, and of the copies taken before a database change, the newest 3.
- **The copies are secrets**: they hold the database's real data, password hashes included. They are kept in CodeWorks' own restore store beside the points, readable only by this server account, never in the project, never shown and never sent to Claude: the window shows only table names and row counts. They count toward the store's limits (2 GB for a project, 10 GB in all); a copy that doesn't fit is skipped, and the point says why.
- **Kept as long as their point**: 48 hours unless you change **Restore points** in [Data and retention](help:retention) (the Database copies section says the time set). When the point goes, its copies go. When the store is full, the copies taken with prompts go first; the copies taken by hand, before a change or before a put-back are kept.
- **Proved against the copy itself**: the rows a copy holds are counted from the copy as it is written, so a copy taken while a site keeps writing still proves itself in the scratch database.
- **Not while Claude works**: putting a database back is refused while a session working in the project is busy, is waiting on a question or a permission, or has background work running.
- **Only you can put a database back, compare its row counts, or store or forget its login**: from your own browser, never from a Claude session's programs.

## Tips and limits

- **Old data over new**: putting a database back loses everything added or changed in its tables since the point. Read the row counts first. A live site using the database can still write while it is put back.
- **Not a sandbox**: the hold reads the command's text. A database change hidden inside a script is missed (the prompt-time copy narrows that gap, for small databases); a migration tool it doesn't know isn't held.
- Only InnoDB tables are copied consistently while the database is in use; the box lists any other table.
- A copy of a large database takes time and disk space, and can slow a small server while it runs.
- Every Claude session runs as the same account as CodeWorks and can read a stored restore login: its rights reach every session.
- **What still can't be put back as it was**: views, triggers, procedures and events are put back with the restore login as their definer (their own DEFINER is taken out where the copy writes one, never from your data, so a login that can't act as another account can still load them); one that relied on another account's rights then runs with the restore login's, which reach this database only. On a clean server they keep their own definer.
- **What the scratch proof shows**: that the copy's own bytes load and give the copy's rows. For a copy CodeWorks made, that is what the real load does too. It doesn't make a copy safe: one changed on purpose could behave differently in a scratch database (for example by asking which database it is in). What keeps the real database's neighbours safe is the loading login's own rights: the restore login, checked to reach this database only. On a clean server the load uses this server account's own login, which can reach more; only a program running as this same account could change a copy, and such a program could use that login anyway (an accepted limit).
- A scratch load is stopped by a line other than a row's over 4 MB, by the word DELIMITER anywhere but the dump's own `DELIMITER ;;` and `DELIMITER ;` lines (row data holding that word included), or by the client's `\C` command (it switches the character set) outside the rows: such a copy can't be proved, so it isn't put back.
- A copy's rows and its triggers, procedures and events are taken one after the other; if the triggers changed in between, the point says so. A view, trigger, procedure or event that reads another database can't be proved in a scratch database, so such a copy isn't put back (the box says why). Users, grants and anything outside the declared database are never copied.
- Writing to a database from the Database window isn't part of this yet.

## Related

- [Changes window](help:changes) (the Restore points tab)
- [Database window](help:database) (declaring a database)
- [Features](help:features)
