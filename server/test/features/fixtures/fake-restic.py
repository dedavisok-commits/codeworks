#!/usr/bin/env python3
# A stand-in for restic in Backups' tests (server/test/features/backups.test.ts): the same commands and outputs CodeWorks
# reads, over a plain folder. Each snapshot is a copy of the backed-up folders under <repo>/snapshots/<n>/<absolute path>.
# It insists on RESTIC_REPOSITORY and a readable RESTIC_PASSWORD_FILE, as restic does. A file <repo>/drop-one makes the
# next restore leave one file out (a damaged copy, for the drill). A file <repo>/unreadable-one makes a backup end as
# restic does when some files couldn't be read: the snapshot is made, and the exit code is 3. A file <repo>/slow makes
# backup and restore wait a minute first (a run under way, for turning Backups off).
import json, os, shutil, sys, time

args = sys.argv[1:]
repo = os.environ.get('RESTIC_REPOSITORY', '')
pw = os.environ.get('RESTIC_PASSWORD_FILE', '')
if not repo or not pw or not os.path.isfile(pw) or not open(pw).read().strip():
    print('Fatal: no repository or password given', file=sys.stderr)
    sys.exit(1)
if not repo.startswith('/'):
    print('Fatal: the fake reads only folder repositories', file=sys.stderr)
    sys.exit(1)
snaps = os.path.join(repo, 'snapshots')

def latest():
    if not os.path.isdir(snaps):
        return None
    ns = sorted(int(n) for n in os.listdir(snaps))
    return os.path.join(snaps, str(ns[-1])) if ns else None

def snap_of(arg):
    if arg == 'latest':
        return latest()
    p = os.path.join(snaps, str(int(arg[6:]))) if arg.startswith('abcdef') else None
    return p if p and os.path.isdir(p) else None

def first_id():
    for a in args[1:]:
        if not a.startswith('-') and (a == 'latest' or a.startswith('abcdef')):
            return a
    return 'latest'

def walk(root):
    for d, dirs, files in os.walk(root):
        for n in dirs:
            p = os.path.join(d, n)
            yield ('symlink' if os.path.islink(p) else 'dir'), p
        for n in files:
            p = os.path.join(d, n)
            yield ('symlink' if os.path.islink(p) else 'file'), p

cmd = args[0] if args else ''
if cmd in ('backup', 'restore') and os.path.exists(os.path.join(repo, 'slow')):
    time.sleep(60)
if cmd == 'init':
    if os.path.exists(os.path.join(os.path.dirname(repo), 'refuse-init')):
        print('Fatal: create repository failed: permission denied', file=sys.stderr)
        sys.exit(1)
    if os.path.exists(os.path.join(repo, 'config')):
        print('Fatal: config file already exists', file=sys.stderr)
        sys.exit(1)
    os.makedirs(snaps, exist_ok=True)
    open(os.path.join(repo, 'config'), 'w').write('fake')
    print('created restic repository fake at ' + repo)
elif cmd == 'backup':
    paths = [a for a in args[1:] if a.startswith('/')]
    n = len(os.listdir(snaps)) + 1
    dest = os.path.join(snaps, str(n))
    files = 0
    for p in paths:
        shutil.copytree(p, dest + p, symlinks=True)
    files = sum(1 for t, _ in walk(dest) if t != 'dir')
    print(json.dumps({'message_type': 'status', 'percent_done': 1}))
    print(json.dumps({'message_type': 'summary', 'snapshot_id': 'abcdef%06d' % n, 'total_files_processed': files, 'total_bytes_processed': 10}))
    if os.path.exists(os.path.join(repo, 'unreadable-one')):
        print('error: open /some/file: permission denied', file=sys.stderr)
        sys.exit(3)
elif cmd == 'forget':
    open(os.path.join(repo, 'forgot'), 'a').write(' '.join(args) + '\n')
elif cmd == 'snapshots':
    ns = sorted(int(n) for n in os.listdir(snaps)) if os.path.isdir(snaps) else []
    print(json.dumps([{'id': 'abcdef%06d' % n, 'time': '2026-01-01T00:00:%02d' % (n % 60)} for n in ns[-1:]]))
elif cmd == 'stats':
    s = snap_of(first_id())
    if not s:
        print('Fatal: no snapshot found', file=sys.stderr)
        sys.exit(1)
    size = sum(os.lstat(p).st_size for t, p in walk(s) if t == 'file')
    print(json.dumps({'total_size': size, 'total_file_count': 0}))
elif cmd == 'ls':
    s = snap_of(first_id())
    if not s:
        sys.exit(1)
    print(json.dumps({'struct_type': 'snapshot', 'id': 'x'}))
    for t, p in walk(s):
        print(json.dumps({'struct_type': 'node', 'type': t, 'path': p[len(s):]}))
elif cmd == 'restore':
    s = snap_of(first_id())
    target = args[args.index('--target') + 1]
    shutil.copytree(s, target, symlinks=True, dirs_exist_ok=True)
    if os.path.exists(os.path.join(repo, 'drop-one')):
        for t, p in walk(target):
            if t == 'file' and not p.endswith('codeworks.db'):
                os.remove(p)
                break
elif cmd == 'check':
    print('no errors were found')
else:
    print('Fatal: unknown command ' + cmd, file=sys.stderr)
    sys.exit(1)
