---
id: lanes
title: Own site per copy
kind: feature
feature: lanes
covers:
  - server/src/features/lanes/
  - web/src/features/lanes/
keywords: copy site, copy database, own port, own database, lane, PORT, .env, env file, database copy, two copies, same database, same port, take away, cw_lane, php -S
stamp: 2c5c59d11835
---
# Own site per copy

An [own copy](help:own-copies) keeps two sessions' files apart, but nothing else: both copies still use the project's one port and its one database. A migration in one copy can break a page in the other, and neither can tell why. **Own site per copy** gives one copy its own [copy site](help:glossary#copy-site) (a port of its own) and, when the project declares a MariaDB database, its own [copy database](help:glossary#copy-database).

It is part of the Engineering features (Settings › Features), on to start with. Making, filling and taking away a copy's site work only from your own browser: a Claude session can't press them.

## How to open it

- **The Copy site tab:** open the Changes window of a session in the project (or in one of its copies) and pick the **Copy site** tab. Pick the copy in the list at the top.
- **The Preview button:** in a session that works in a copy with its own site, the Preview window's toolbar has a **Copy's site (port)** button. It opens the copy's site through the preview, in a window or a tab as Settings says.

## Walkthrough

### Giving a copy its own site

1. In the Copy site tab, pick the copy.
2. Under **Database**, pick the declared database to copy, or **None (the port only)**. Tick **Structure only (no rows)** for a database too big to copy whole (over 1024 MB to start with).
3. Press **Give it its own site**.

CodeWorks gives the copy the first free port of the range (7800 to 7899 to start with): one no other copy holds and nothing listens on now. It finds what listens by reading the server's list of open ports, never by sending anything to a port. Sessions started in the copy from then on get the port as `PORT` and a note that tells Claude to start the copy's server on it, at 127.0.0.1 only. A session already running in the copy keeps its old start: restart it to give it the port.

For a PHP site the note gives PHP's own server, for example `php -S 127.0.0.1:7800 -t public`. It runs as this server account. CodeWorks writes no Apache site for a copy (see Limits below).

The database copy runs in the background; the card says **being copied…**, then **ready** or why not. A database named after the copy that is already there is never filled over: the copy is refused.

## What each part does

### The card

- The copy's port, and whether something listens there now. **Open its site** opens it.
- The copy database's name (`cw_lane_<project>_<copy>`), what it copies, and notes. One note names the tables that aren't InnoDB: their copy may not match one moment.
- Which `.env` keys CodeWorks pointed at the copy database.
- **Take it away…** (see below).

### Settings files (.env)

A copy CodeWorks makes starts without the files git ignores, so the copy's site may lack its `.env`. The tab lists the `.env` files at the top of the project and of the copy, by name only. For each it shows the size, the names of its keys, whether it names a database, and whether git tracks it. Their contents are never shown.

**Put them in the copy, pointed at its database…** copies each one the copy lacks into it (a new file, private to this account). A file the copy already has is changed there. Only the database name keys change: `DB_DATABASE`, `DB_NAME`, `DATABASE_NAME`, `DATABASE`, `MYSQL_DATABASE`, `MARIADB_DATABASE`, `DB_SCHEMA`, and the database part of the address keys `DATABASE_URL`, `DB_URL`, `DB_DSN`, `MYSQL_URL` and `MARIADB_URL`. Only a value that is exactly the live database's name changes, and the card lists each change. The project's own files are never written, and a link in the copy is never written through.

Some files are always left out, and the message after the press lists each with why:

- **A file that names the project's database while the copy has none of its own ready.** It is never put in the copy pointed at the live data. The button then says **Put the ones that name no database in the copy…**.
- **A file that would still name a database after the change** (one the copy has no copy of).
- **A file with any database name in it, in a project that declares no database**: CodeWorks can't tell it from the live one.
- The list's "names a database" mark means the file is left out for one of these reasons unless the copy's own database is ready.
- **A file git tracks** ("tracked, not changed"): it is part of the copy's commits, so it stays as it is.
- **A file too big to read whole** (over 64 KB), or a value over 2 KB.
- **A name the copy holds as a link, a folder or anything else that isn't a plain file** ("a link or not a file in the copy, not changed"): it stays as it is, and the rest are still put in.

Any other settings file (`config.php`, `wp-config.php`, a framework's own) is left to Claude: the session's note asks it to change the database name in the copy only and to tell you which file it changed.

The app's own database login also needs rights on the copy database. If the copy's site says access denied, give the app's login rights on this project's copy databases (the grant line below, with the app's login name in place of the login).

### The logins

- **To read the database it copies:** this server account's own login. It can read any database on this server, so it copies whatever the project's `.codeworks/databases.json` declares: check that file names only this project's own databases before you press **Give it its own site**.
- **To make, fill and drop copy databases:** the copy-database login. Its only rights are on this project's copy databases, so nothing it runs can reach the live database or another project's. CodeWorks makes it the first time and checks it before every use.

The grant an app's login needs (run as a MariaDB administrator):

```
GRANT ALL PRIVILEGES ON `cw\_lane\_<project>\_%`.* TO '<app login>'@'localhost';
```

The tab shows the exact grant target for the project (`<project>` is 12 letters and digits made from the project's folder).

### Taking it away

**Take it away…** asks you to type the copy database's name (or the port, for a site with none). Then a last copy of the database is made and kept 48 hours (beside the restore points, under `lanes/`), the database is dropped and the port goes back to the range. It is refused while a session runs in the copy, and while the database is still being copied.

A copy database too big for a last copy (over 20 GB as SQL text, all the room the last copies have) is refused with a message saying so, and nothing is dropped. CodeWorks then asks a second time whether to drop it **without** a last copy; say yes only if you don't need its rows.

Merging or removing the copy doesn't take its site away. The site then shows under **Sites whose copy is gone** until you take it away. CodeWorks never drops a database by itself: a copy's folder can look gone when a disk hasn't mounted.

A site whose project folder was moved, renamed or removed, or is no longer under a project root, shows under **Sites whose copy is gone** in the Copy site tab of every project, with a line naming its old project folder, and can be taken away there. CodeWorks can't read that project's database list any more, so no last copy can be made: with the copy-database login still stored, Take away drops the copy database with none kept (it says so before you type the name); with no login stored, it says to drop the database yourself.

In a project whose folder is still there, Take away of a copy database the project no longer declares asks a second time, the way a database too big for a last copy does, and drops it with none kept only on that yes. If the project's `.codeworks/databases.json` can't be read (half-edited, too big, or a link), Take away is refused and nothing is dropped until the file is put right.

[Delete project](help:retention) takes each of the project's copy sites away the same way: a full copy of each copy database is kept 48 hours, then deleted, and the copy database is dropped. It never drops one with no last copy: a copy database it can't drop, or can't keep a copy of (the database no longer declared, `.codeworks/databases.json` unreadable, no copy-database login stored, or a session still running in the copy), stays, with its site, in this project's Copy site tab, so you can take it away there; Delete project lists the copy-site record as not removed and names each database left. CodeWorks keeps the copy-database login until the last such site is taken away, then forgets it, unless the project is in use again (a copy database made, or the login saved) by then.

If CodeWorks restarts while a database is being copied, the card says the copy failed. Take it away and make it again. The copy of the database's rows it was loading (kept in CodeWorks' own folder on its way in) is deleted when CodeWorks starts again.

### Settings

Settings › Features › Own site per copy: the port range (it must leave out 7600 to 7699, CodeWorks' own), the most a database may be before only its structure can be copied, and the most copy sites at once (10 to start with).

## Tips and limits

- **No Apache site for a copy.** A copy lives in CodeWorks' private copies folder, which Apache's account can't read, and writing an Apache site needs the root account. Use the port with a dev server or PHP's own server instead.
- MariaDB only (the Database window's SQLite files are inside the project, so the copy has its own already).
- A copy's database is a full copy: it takes disk room like the database itself.

## Related

[Own-copy sessions](help:own-copies) · [Database window](help:database) · [Database restore points](help:db-restore) · [Preview window](help:preview) · [Changes window](help:changes)
