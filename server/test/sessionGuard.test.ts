import { describe, it, expect, afterEach } from 'vitest';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import ts from 'typescript';
import { checkCommand, tmuxCommand, refusalText, riskyPattern, MAX_COMMAND } from '../src/guard/session-guard.mjs';
import { buildApp } from '../src/app.js';
import { HOOK_TOKEN } from '../src/config.js';
import { makeCtx } from './testctx.js';
import { expectFast } from './helpers/timing.js';

/**
 * The session guard (server/src/guard/session-guard.mjs) against real command lines, the way Claude's Bash tool hands
 * them over: full text with quotes, backslashes, chains and here-documents.
 */

const GUARD = path.join(import.meta.dirname, '..', 'src', 'guard', 'session-guard.mjs');
/** A session CodeWorks started: it runs inside CodeWorks' tmux server as cw-webapp-1, in pane %5. */
const INSIDE = { own: 'cw-webapp-1', ownPane: '%5', tmuxEnv: '/tmp/tmux-1000/codeworks,4242,0', socket: 'codeworks' };
/** A Claude session started outside CodeWorks (a plain terminal, no tmux). */
const OUTSIDE = { own: '', ownPane: '', tmuxEnv: '', socket: 'codeworks' };

const refused = (cmd: string, env = INSIDE) => checkCommand(cmd, env);

describe('session guard: tmux kill-server, on any tmux server', () => {
  const lines = [
    'tmux kill-server',
    'tmux -L codeworks kill-server',
    'tmux -Lcodeworks kill-server',
    'tmux -L default kill-server',
    'tmux -S /tmp/tmux-1000/other kill-server',
    'tmux -uL codeworks kill-server',
    '/usr/bin/tmux kill-server',
    '"/usr/bin/tmux" "kill-server"',
    "'tmux' 'kill-server'",
    String.raw`\tmux kill-server`,
    String.raw`tmux kill\-server`,
    'tmux kill-ser',
    'tmux kill-serv',
    'TMUX= tmux kill-server',
    'TMUX_TMPDIR=/tmp/x FOO=1 tmux kill-server',
    'env tmux kill-server',
    'env -i PATH=/usr/bin tmux kill-server',
    'env -u TMUX tmux kill-server',
    'sudo tmux kill-server',
    'sudo -u owner -E tmux kill-server',
    'nohup tmux kill-server >/dev/null 2>&1 &',
    'timeout 5 tmux kill-server',
    'timeout -s KILL 5s tmux kill-server',
    'nice -n 10 tmux kill-server',
    'setsid -f tmux kill-server',
    'command tmux kill-server',
    'exec tmux kill-server',
    'time tmux kill-server',
    'echo hi; tmux kill-server',
    'echo hi;tmux kill-server',
    'cd /tmp && tmux kill-server',
    'false || tmux kill-server',
    'tmux ls | head; tmux kill-server',
    'tmux ls && tmux -L codeworks kill-server || true',
    'echo start\ntmux kill-server\necho done',
    'echo start \\\n  && tmux kill-server',
    "bash -c 'tmux kill-server'",
    'bash -lc "tmux kill-server"',
    "sh -euo pipefail -c 'tmux kill-server'",
    "/bin/sh -c 'cd /tmp; tmux kill-server'",
    "bash -c \"bash -c 'tmux kill-server'\"",
    'eval "tmux kill-server"',
    "eval 'tmux' 'kill-server'",
    'echo $(tmux kill-server)',
    'echo "$(tmux kill-server)"',
    'x=`tmux kill-server`',
    'diff <(tmux kill-server) /dev/null',
    '(tmux kill-server)',
    '{ tmux kill-server; }',
    'if true; then tmux kill-server; fi',
    'for i in 1 2; do tmux kill-server; done',
    'while true; do tmux kill-server; break; done',
    'f() { tmux kill-server; }; f',
    'T=tmux; $T kill-server',
    'T=tmux; "${T}" kill-server',
    'export T=tmux; $T kill-server',
    '"$(which tmux)" kill-server',
    '$(command -v tmux) kill-server',
    '`which tmux` kill-server',
    "$'\\x74mux' kill-server",
    "$'tmux' $'kill-server'",
    'bash <<EOF\ntmux kill-server\nEOF',
    "sh <<'EOF'\necho hi\ntmux kill-server\nEOF",
    'bash <<< "tmux kill-server"',
    'tmux new -d -s x \\; kill-server',
    "tmux new -d -s x ';' kill-server",
    'tmux ls\\; kill-server',
    'tmux has -t x \\; kill-ser',
    'ssh box tmux kill-server',
    "ssh -p 2222 -i ~/.ssh/key owner@box 'tmux -L codeworks kill-server'",
    'ssh box <<EOF\ntmux kill-server\nEOF',
    'echo x | xargs tmux kill-server',
    'find /tmp -maxdepth 0 -exec tmux kill-server \\;',
    'watch -n 1 tmux kill-server',
    "flock /tmp/l -c 'tmux kill-server'",
    "su owner -c 'tmux kill-server'",
    "runuser -u owner -- tmux kill-server",
    "script -q -c 'tmux kill-server' /dev/null",
    "env -S 'tmux kill-server'",
    "tmux -c 'tmux kill-server'",
    "tmux run-shell 'tmux kill-server'",
    'busybox tmux kill-server',
  ];
  for (const line of lines) {
    it(`refuses ${JSON.stringify(line)}`, () => {
      expect(refused(line)).toMatchObject({ refused: true, rule: 'tmux-kill-server' });
      expect(refused(line, OUTSIDE)).toMatchObject({ refused: true, rule: 'tmux-kill-server' });
    });
  }
});

describe('session guard: ending a CodeWorks session other than its own', () => {
  const others = [
    'tmux kill-session -t cw-other-2',
    'tmux kill-session -t=cw-other-2',
    'tmux kill-session -tcw-other-2',
    'tmux -L codeworks kill-session -t cw-other-2',
    'tmux kill-session -t =cw-other-2',
    'tmux kill-session -t cw-other-2:0',
    'tmux kill-session -t cw-webapp',
    'tmux kill-session -t cw-webapp-10',
    'tmux kill-session -t some-session',
    'tmux kill-session -t \'$3\'',
    'tmux kill-ses -t cw-other-2',
    'tmux kill-window -t cw-other-2:0',
    'tmux killw -t cw-other-2',
    'tmux kill-pane -t cw-other-2:0.0',
    'tmux killp -t %9',
    'tmux kill-pane -t @3',
    'tmux respawn-pane -k -t cw-other-2',
    'tmux respawnw -k -t cw-other-2:1 claude',
    'tmux ls; tmux kill-session -t cw-other-2',
    'for s in $(tmux ls -F "#S"); do tmux kill-session -t "$s"; done',
    "bash -c 'tmux kill-session -t cw-other-2'",
    'tmux -S /tmp/tmux-1000/codeworks kill-session -t x',
    'tmux kill-session -t cw-webapp-1 \\; kill-session -t cw-other-2',
  ];
  for (const line of others) {
    it(`refuses ${JSON.stringify(line)}`, () => {
      expect(refused(line)).toMatchObject({ refused: true, rule: 'tmux-other-session' });
    });
  }

  it('refuses kill-session -a, which ends every other session', () => {
    expect(refused('tmux kill-session -a')).toMatchObject({ refused: true, rule: 'tmux-kill-others' });
    expect(refused('tmux kill-session -a -t cw-webapp-1')).toMatchObject({ refused: true, rule: 'tmux-kill-others' });
    expect(refused('tmux -L codeworks kill-session -at cw-webapp-1', OUTSIDE)).toMatchObject({ refused: true, rule: 'tmux-kill-others' });
  });

  it('names the session it would end and this session in the reason', () => {
    const v = refused('tmux kill-session -t cw-other-2');
    expect(v.refused && v.reason).toContain("This would end the CodeWorks session 'cw-other-2', which is not this session");
    expect(v.refused && v.reason).toContain("this session is 'cw-webapp-1'");
  });

  const own = [
    'tmux kill-session',
    'tmux kill-session -t cw-webapp-1',
    'tmux kill-session -t =cw-webapp-1',
    'tmux kill-session -t cw-webapp-1:0',
    'tmux -L codeworks kill-session -t cw-webapp-1',
    'tmux kill-window',
    'tmux kill-window -t 1',
    'tmux kill-window -t :2',
    'tmux kill-pane',
    'tmux kill-pane -t %5',
    'tmux kill-pane -t cw-webapp-1:0.1',
    'tmux respawn-pane -t cw-other-2',
  ];
  for (const line of own) {
    it(`lets its own session go: ${JSON.stringify(line)}`, () => expect(refused(line)).toEqual({ refused: false }));
  }

  it('lets a command line end a session it made itself, but not one of the same name made elsewhere', () => {
    expect(refused('tmux new-session -d -s cw-proto bash; sleep 1; tmux kill-session -t cw-proto')).toEqual({ refused: false });
    expect(refused('tmux -L codeworks new -d -s cw-x && tmux -L codeworks kill-session -t =cw-x')).toEqual({ refused: false });
    expect(refused('tmux kill-session -t cw-proto; tmux new-session -d -s cw-proto')).toMatchObject({ refused: true, rule: 'tmux-other-session' });
    // Outside CodeWorks the plain tmux command makes it in the default tmux server, not CodeWorks' one.
    expect(refused('tmux new-session -d -s cw-proto; tmux -L codeworks kill-session -t cw-proto', OUTSIDE)).toMatchObject({ refused: true });
    expect(refused('tmux new-session -d -s cw-a; tmux kill-session -t cw-b')).toMatchObject({ refused: true });
  });

  it('outside CodeWorks: a cw- session on the CodeWorks or default server is refused, its own tmux sessions are not', () => {
    expect(refused('tmux kill-session -t cw-webapp-1', OUTSIDE)).toMatchObject({ refused: true, rule: 'tmux-other-session' });
    expect(refused('tmux -L codeworks kill-session', OUTSIDE)).toMatchObject({ refused: true });
    expect(refused('tmux -L codeworks kill-session -t anything', OUTSIDE)).toMatchObject({ refused: true });
    expect(refused('tmux kill-session -t work', OUTSIDE)).toEqual({ refused: false });
    expect(refused('tmux kill-session', OUTSIDE)).toEqual({ refused: false });
    expect(refused('tmux kill-session -a -t work', OUTSIDE)).toEqual({ refused: false });
  });

  it('leaves tmux servers that are not CodeWorks\' alone, such as a test copy\'s', () => {
    expect(refused('tmux -L cw-test kill-session -t cw-x')).toEqual({ refused: false });
    expect(refused('tmux -S /tmp/claude-1000/x/test.sock kill-session -t cw-x')).toEqual({ refused: false });
  });

  it('reads CodeWorks\' socket name from its setting', () => {
    const env = { ...INSIDE, socket: 'cwalt', tmuxEnv: '/tmp/tmux-1000/cwalt,1,0' };
    expect(refused('tmux kill-session -t other', env)).toMatchObject({ refused: true, rule: 'tmux-other-session' });
    expect(refused('tmux -L codeworks kill-session -t other', env)).toEqual({ refused: false });
  });
});

describe('session guard: pkill, killall and kill aimed at tmux, Claude or adb', () => {
  const lines: Array<[string, string]> = [
    ['pkill tmux', 'pkill'], ['pkill -9 tmux', 'pkill'], ['pkill -KILL claude', 'pkill'], ['pkill -f claude', 'pkill'],
    ['pkill -f "claude --resume"', 'pkill'], ['pkill -f cw-', 'pkill'], ['pkill -f codeworks', 'pkill'], ['pkill -i TMUX', 'pkill'],
    ['pkill -f "bin/claude"', 'pkill'], ['pkill -x adb', 'pkill'], ['pkill -f .', 'pkill'], ['pkill -u owner', 'pkill'],
    ['pkill -v vite', 'pkill'], ['pkill --signal 9 tmux', 'pkill'], ['sudo pkill -9 -f claude', 'pkill'], ['/usr/bin/pkill tmux', 'pkill'],
    ['pkill -t pts/3 -u owner', 'pkill'], ['pkill "tm[u]x"', 'pkill'],
    ['killall tmux', 'killall'], ['killall -9 claude', 'killall'], ['killall claude.exe', 'killall'], ['killall adb', 'killall'],
    ['killall /usr/bin/tmux', 'killall'], ['killall -r "^tm"', 'killall'], ['killall -u owner', 'killall'], ['killall5 -9', 'killall'],
    ['killall -s KILL tmux', 'killall'],
    ['kill -9 -1', 'kill-all'], ['kill -- -1', 'kill-all'], ['kill -s KILL -1', 'kill-all'],
    ['kill $(pgrep tmux)', 'kill-found'], ['kill -9 $(pgrep -f claude)', 'kill-found'], ['kill `pidof tmux`', 'kill-found'],
    ['kill -9 "$(pidof adb)"', 'kill-found'], ['pgrep tmux | xargs kill', 'kill-found'], ['pgrep -f claude | xargs -r kill -9', 'kill-found'],
    ['bash -c "pkill tmux"', 'pkill'],
  ];
  for (const [line, rule] of lines) {
    it(`refuses ${JSON.stringify(line)}`, () => expect(refused(line)).toMatchObject({ refused: true, rule }));
  }
});

describe('session guard: kill -1', () => {
  it("lets a bare 'kill -1' run (bash reads -1 as signal 1), and refuses -1 as the target", () => {
    expect(refused('kill -1')).toEqual({ refused: false });
    expect(refused('kill -1 12345')).toEqual({ refused: false });
    expect(refused('kill -9 -1')).toMatchObject({ refused: true, rule: 'kill-all' });
    expect(refused('kill -- -1')).toMatchObject({ refused: true, rule: 'kill-all' });
  });
});

describe('session guard: patterns that would take regular expressions too long', () => {
  it('spots nested repeats, repeated choices, back-references, long and repeat-heavy patterns, and leaves ordinary ones alone', () => {
    for (const p of ['(.*.*)*xyz', '(a+)+$', '((ab)*c)*', '(?:x+)+', '(a|aa)+', '(.)\\1', 'x'.repeat(201), '.*.*.*.*.*q', '(a{2,})*'])
      expect(riskyPattern(p), p).toBe(true);
    for (const p of ['tmux', 'cw-', '.', 'claude --resume', 'tm[u]x', '^tm', 'bin/claude', 'node .*server', '(tmux|claude)', '[(*+]*', 'a\\(b*\\)*'])
      expect(riskyPattern(p), p).toBe(false);
  });

  // Patterns that would really stall are tried in a separate process (see "as a hook" below), so a stall fails the test
  // instead of freezing it.
  it('checks a pattern it will not try as a regular expression for the names tmux, Claude and adb instead', () => {
    expect(refused("killall -r '(a|claude)+'")).toMatchObject({ refused: true, rule: 'killall' });
    expect(refused(`pkill -f '${'x'.repeat(300)}adb'`)).toMatchObject({ refused: true, rule: 'pkill' });
    expect(refused(`pkill -f '${'x'.repeat(300)}'`)).toEqual({ refused: false });
  });
});

describe('session guard: adb kill-server', () => {
  for (const line of ['adb kill-server', '/srv/android/sdk/platform-tools/adb kill-server', 'adb -P 5037 kill-server', 'adb -s emulator-5554 kill-server', 'adb -H localhost -P 5037 kill-server', "bash -c 'adb kill-server'", 'adb devices && adb kill-server']) {
    it(`refuses ${JSON.stringify(line)}`, () => expect(refused(line)).toMatchObject({ refused: true, rule: 'adb-kill-server' }));
  }
});

describe('session guard: everyday commands still run', () => {
  const lines = [
    'ls -la', 'git status', 'npm test', 'tmux ls', 'tmux -L codeworks ls', 'tmux list-sessions -F "#S"',
    'tmux capture-pane -p -t cw-other-2', 'tmux display -p "#S"', 'tmux new-session -d -s scratch', 'tmux kill-s -t x',
    'tmux has-session -t cw-other-2', 'tmux -V',
    'git commit -m "Refuse tmux kill-server and adb kill-server"',
    "git commit -F - <<'EOF'\nBlock tmux kill-server, pkill tmux and adb kill-server.\nEOF",
    "cat > notes.md <<EOF\ntmux kill-server\npkill -f claude\nEOF",
    "git commit -m \"$(cat <<'EOF'\nRefuse tmux kill-server (and pkill -f claude)\n\nCo-Authored-By: x\nEOF\n)\"",
    "gh pr create --title t --body \"$(cat <<'EOF'\n## Summary\n- adb kill-server is refused; ) too\nEOF\n)\"",
    'grep -rn "tmux kill-server" docs/', 'echo tmux kill-server', 'printf "%s\\n" "pkill tmux"', 'man tmux',
    '# tmux kill-server', 'echo hi # tmux kill-server',
    'pkill -f vite', 'pkill -f "node server.js"', 'pkill -F /tmp/app.pid', 'killall vite', 'killall -9 node-dev',
    'kill 12345', 'kill -9 12345', 'kill -1 12345', 'kill %1', 'kill -l', 'kill $(cat /tmp/app.pid)', 'kill $(pgrep -f vite)',
    'pgrep tmux', 'pgrep -f claude | wc -l', 'pidof tmux',
    'adb devices', 'adb -s emulator-5554 shell getprop ro.serialno', 'adb start-server', 'adb shell "kill-server"',
    'ssh box ls', 'ssh box', "bash -c 'echo ok'", 'bash script.sh', 'sh -c', 'command -v tmux', 'which tmux',
    'echo $((1 + 2))', 'echo ${HOME}', 'x=1; echo $x', 'find . -name "*.ts" -exec grep -l tmux {} +',
    'node -e "console.log(1)"', 'python3 -c "print(1)"', '', '   ', ';;', '))',
  ];
  for (const line of lines) {
    it(`lets ${JSON.stringify(line)} run`, () => {
      expect(refused(line)).toEqual({ refused: false });
      expect(refused(line, OUTSIDE)).toEqual({ refused: false });
    });
  }
});

describe('session guard: reading tmux command names the way tmux does', () => {
  it('knows short names and unique beginnings, and that ambiguous beginnings name nothing', () => {
    expect(tmuxCommand('kill-server')).toBe('kill-server');
    expect(tmuxCommand('kill-ser')).toBe('kill-server');
    expect(tmuxCommand('kill-ses')).toBe('kill-session');
    expect(tmuxCommand('kill-s')).toBe('');
    expect(tmuxCommand('killw')).toBe('kill-window');
    expect(tmuxCommand('ls')).toBe('list-sessions');
    expect(tmuxCommand('')).toBe('');
  });
});

describe('session guard: taking away what wraps the real command', () => {
  const lines: Array<[string, string]> = [
    ['nohup -- tmux kill-server', 'tmux-kill-server'],
    ['time -p tmux kill-server', 'tmux-kill-server'],
    ['pkexec tmux kill-server', 'tmux-kill-server'],
    ['strace -f -o /tmp/x tmux kill-server', 'tmux-kill-server'],
    ['chronic tmux kill-server', 'tmux-kill-server'],
    ['nohup sudo env A=1 timeout 3 stdbuf -oL nice -n 5 command exec /usr/bin/tmux kill-server', 'tmux-kill-server'],
    ['sudo -- tmux kill-server', 'tmux-kill-server'],
    ['env -i -- tmux kill-server', 'tmux-kill-server'],
    ['timeout --foreground -k 5 10 tmux kill-server', 'tmux-kill-server'],
    ['stdbuf -o L -e L tmux kill-server', 'tmux-kill-server'],
    ['A=1 B=2 C=3 D=4 E=5 F=6 G=7 H=8 I=9 J=10 K=11 L=12 M=13 N=14 O=15 P=16 Q=17 R=18 S=19 T=20 U=21 V=22 W=23 X=24 Y=25 Z=26 AA=1 BB=2 CC=3 DD=4 EE=5 FF=6 GG=7 tmux kill-server', 'tmux-kill-server'],
    ['true |& tmux kill-server', 'tmux-kill-server'],
    ['tmux kill-\\\nserver', 'tmux-kill-server'],
    ["bash -o pipefail -xc -- 'tmux kill-server'", 'tmux-kill-server'],
    ['C="tmux kill-server"; $C', 'tmux-kill-server'],
    ['function f { tmux kill-server; }', 'tmux-kill-server'],
    ['retry() { "$@"; }; retry tmux kill-server', 'tmux-kill-server'],
    ['retry () { for i in 1 2; do "$@" && return; done; }; retry pkill -f claude', 'pkill'],
    ['echo "$(echo `tmux kill-server`)"', 'tmux-kill-server'],
  ];
  for (const [line, rule] of lines) {
    it(`refuses ${JSON.stringify(line)}`, () => {
      expect(refused(line)).toMatchObject({ refused: true, rule });
      expect(refused(line, OUTSIDE)).toMatchObject({ refused: true, rule });
    });
  }

  const fine = [
    'retry() { "$@"; }; retry npm test', '"$VIRTUAL_ENV/bin/python" -m pytest', '$(npm bin)/vitest run', '$SHELL -lc "npm test"',
    'eval "$(ssh-agent -s)"', 'cd "$(git rev-parse --show-toplevel)" && npm test', 'SUDO=sudo; $SUDO apt install tmux',
    '"$EDITOR" notes.txt', 'for f in *.ts; do echo "$f"; done', 'pkill -f "$APP_DIR/server"', 'killall "node-$V"', 'adb -s "$SERIAL" shell getprop',
    'a=(1 2 3); echo "${a[0]}"', 'time -p npm test', 'nohup -- npm run dev &', 'pgrep -f vite | xargs kill', 'git log --format="%H $(echo x)"',
  ];
  for (const line of fine) {
    it(`lets ${JSON.stringify(line)} run`, () => {
      expect(refused(line)).toEqual({ refused: false });
      expect(refused(line, OUTSIDE)).toEqual({ refused: false });
    });
  }
});

describe('session guard: tmux abbreviations, options before the command, and commands tmux runs itself', () => {
  const lines: Array<[string, string, typeof INSIDE]> = [
    ['tmux -f /dev/null -L codeworks kill-ses -a', 'tmux-kill-others', OUTSIDE],
    ['tmux -2uL codeworks kill-sess -at cw-webapp-1', 'tmux-kill-others', OUTSIDE],
    ['tmux -f/dev/null -S /tmp/tmux-1000/codeworks kill-session -aC', 'tmux-kill-others', OUTSIDE],
    ['tmux -S/tmp/x kill-ser', 'tmux-kill-server', OUTSIDE],
    ['tmux -f ~/.tmux.conf -L x kill-serve', 'tmux-kill-server', OUTSIDE],
    ['tmux -Lcodeworks killw -t cw-other-2', 'tmux-other-session', OUTSIDE],
    ['tmux kill-p -t cw-other-2', 'tmux-other-session', INSIDE],
    ['tmux kill-w -t cw-other-2:1', 'tmux-other-session', INSIDE],
    ['tmux if-shell true kill-server', 'tmux-kill-server', INSIDE],
    ["tmux if -F 1 'kill-session -t cw-other-2'", 'tmux-other-session', INSIDE],
    ["tmux if-shell 'tmux kill-server' 'display ok'", 'tmux-kill-server', INSIDE],
    ['tmux -L codeworks if true "ls" "kill-ses -a"', 'tmux-kill-others', OUTSIDE],
    ['tmux confirm-before -p "sure?" kill-server', 'tmux-kill-server', INSIDE],
    ['tmux run-shell -C "kill-server"', 'tmux-kill-server', INSIDE],
    ["tmux new-window 'tmux kill-server'", 'tmux-kill-server', INSIDE],
    ["tmux neww -d -n x 'pkill -f claude'", 'pkill', INSIDE],
    ["tmux split-window -h -l 20 'adb kill-server'", 'adb-kill-server', INSIDE],
    ["tmux display-popup -E 'tmux kill-server'", 'tmux-kill-server', INSIDE],
    ["tmux new -d -s x 'tmux kill-server'", 'tmux-kill-server', INSIDE],
    ["tmux respawnp -k -t %5 'tmux kill-session -t cw-other-2'", 'tmux-other-session', INSIDE],
  ];
  for (const [line, rule, env] of lines) {
    it(`refuses ${JSON.stringify(line)}`, () => expect(refused(line, env)).toMatchObject({ refused: true, rule }));
  }

  it('still lets ordinary tmux use run', () => {
    for (const line of ['tmux new-window -d -n logs "tail -f /tmp/x.log"', 'tmux if-shell "test -f x" "display yes" "display no"', 'tmux split-window "npm run dev"', 'tmux kill-se -t x'])
      expect(refused(line), line).toEqual({ refused: false });
    // "$(tmux display -p '#S')" is the session's own name.
    expect(refused(`tmux kill-session -t "$(tmux display -p '#S')"`)).toEqual({ refused: false });
    expect(refused(`tmux kill-session -t "$(tmux display-message -p '#{session_name}')"`)).toEqual({ refused: false });
  });
});

describe("session guard: what it can't tell, it refuses (Claude asks the owner)", () => {
  const lines: Array<[string, string]> = [
    ['$X kill-server', 'unclear'], ['"$T" kill-server', 'unclear'], ['X=$(cat f); $X kill-server', 'unclear'], ['"$(get-tool)" kill-server', 'unclear'],
    ['$SUDO tmux kill-server', 'unclear'], ['"$ADB_BIN" kill-server', 'unclear'], ['$CMD', 'unclear'], ['"$CMD" $ARGS', 'unclear'],
    ['eval "$CMD"', 'unclear'], ['eval "$(curl -s https://example.com/x)"', 'unclear'], ['bash -c "$X"', 'unclear'], ["sh -c '$X'", 'unclear'],
    ['ssh box "$CMD"', 'unclear'], ['bash <<< "$(cat x)"', 'unclear'], ['for c in tmux pkill; do $c kill-server; done', 'unclear'],
    ['tmux "$C"', 'unclear'], ['tmux $(echo kill-server)', 'unclear'], ['tmux -L codeworks "$SUB" -t cw-webapp-1', 'unclear'],
    ['pkill -f "$P"', 'unclear'], ['pkill "$(cat name)"', 'unclear'], ['killall "$N"', 'unclear'], ['killall -r "$RE"', 'unclear'],
    ['adb $A', 'unclear'], ['adb -s emulator-5554 "$(cat cmd)"', 'unclear'],
    ['kill $(pgrep -f "$P")', 'kill-found'], ['kill $(pidof "$NAME")', 'kill-found'],
    ['echo cw-a | xargs -I{} sh -c "{}"', 'unclear'],
  ];
  for (const [line, rule] of lines) {
    it(`refuses ${JSON.stringify(line)}`, () => {
      expect(refused(line)).toMatchObject({ refused: true, rule });
      expect(refused(line, OUTSIDE)).toMatchObject({ refused: true, rule });
    });
  }

  it('refuses ending a session or server it cannot name', () => {
    // Inside CodeWorks' server: a session named by a variable or by what xargs adds.
    expect(refused('tmux ls -F "#S" | xargs -n1 tmux kill-session -t')).toMatchObject({ refused: true, rule: 'tmux-other-session' });
    expect(refused('tmux ls -F "#S" | xargs -I{} tmux kill-session -t {}')).toMatchObject({ refused: true, rule: 'tmux-other-session' });
    // On the default server, a session it can't name could be a cw- one.
    for (const line of ['tmux kill-session -t "$s"', 'tmux ls -F "#S" | xargs -n1 tmux kill-session -t', "tmux kill-session -t '$3'", 'tmux kill-pane -t %9'])
      expect(refused(line, OUTSIDE), line).toMatchObject({ refused: true, rule: 'tmux-other-session' });
    // A tmux server named by a variable could be CodeWorks' one.
    expect(refused('tmux -L "$SOCK" kill-session -a', OUTSIDE)).toMatchObject({ refused: true, rule: 'tmux-kill-others' });
    expect(refused('tmux -S "$TMUX_SOCK" kill-session -t work', OUTSIDE)).toMatchObject({ refused: true, rule: 'tmux-other-session' });
    // What it can name stays as before.
    expect(refused('tmux kill-session', OUTSIDE)).toEqual({ refused: false });
    expect(refused('tmux kill-session -t work', OUTSIDE)).toEqual({ refused: false });
  });

  it('refuses commands nested deeper than it follows', () => {
    expect(refused('eval '.repeat(12) + 'ls')).toMatchObject({ refused: true, rule: 'unclear' });
    expect(refused('echo ' + '$('.repeat(12) + 'ls' + ')'.repeat(12))).toMatchObject({ refused: true, rule: 'unclear' });
    expect(refused('('.repeat(20000) + 'ls' + ')'.repeat(20000))).toMatchObject({ refused: true, rule: 'unclear' });
    expect(refused('sudo '.repeat(40) + 'ls')).toMatchObject({ refused: true, rule: 'unclear' });
    // Ordinary nesting is fine.
    expect(refused('echo $(echo $(echo $(date)))')).toEqual({ refused: false });
    expect(refused("bash -c \"sh -c 'eval ls'\"")).toEqual({ refused: false });
  });

  it('says why in words Claude can pass on, with the question card text', () => {
    const v = refused('$X kill-server');
    expect(v.refused && v.reason).toContain("The guard can't tell which program '$X' is. If it is tmux:");
    expect(v.refused && refusalText(v.reason)).toContain('question card');
    const p = refused('pkill -f "$(cat name)"');
    expect(p.refused && p.reason).toContain("'$(…)'");
  });
});

describe('session guard: it always answers fast (Claude Code runs the command anyway after 10 seconds)', () => {
  /** Text of about MAX_COMMAND characters made of one piece repeated. */
  const fill = (unit: string, tail = '') => unit.repeat(Math.floor((MAX_COMMAND - tail.length) / unit.length)) + tail;
  /**
   * The verdict and the best time of up to 5 runs, stopping at the first under `ceilingMs`: a busy box (load 20 to 50) stalls
   * one run for hundreds of ms, while a slow path is slow on every run (helpers/timing.ts has the reasoning). The guard's own
   * time limit (MAX_MS) still applies inside each run and refuses a command that takes too long, which the verdicts show.
   */
  const timed = (cmd: string, ceilingMs = Infinity) => {
    let v = checkCommand(cmd, INSIDE); let ms = Infinity;
    for (let i = 0; i < 5 && ms >= ceilingMs; i++) { const t0 = performance.now(); v = checkCommand(cmd, INSIDE); ms = Math.min(ms, performance.now() - t0); }
    return { v, ms };
  };

  it('refuses a command too long to check, with its question-card message', async () => {
    const long = 'echo ' + 'x'.repeat(MAX_COMMAND);
    const { v, ms } = timed(long, 500);
    expect(v).toMatchObject({ refused: true, rule: 'too-long' });
    expect(v.refused && v.reason).toContain('characters long');
    expect(ms).toBeLessThan(500); // about a few ms on a quiet box
    expect(timed('x'.repeat(5_000_000)).v).toMatchObject({ refused: true, rule: 'too-long' });
    // Up to the limit it is read as usual.
    expect(timed('echo ' + 'x'.repeat(MAX_COMMAND - 5)).v).toEqual({ refused: false });
    expect(timed(fill('echo ok; ', 'tmux kill-server')).v).toMatchObject({ refused: true, rule: 'tmux-kill-server' });
  });

  it('refuses when what it reads again (eval, sh -c) adds up to too much', () => {
    expect(timed(fill('eval ', 'ls')).v).toMatchObject({ refused: true });
    const big = `bash -c '${'echo x; '.repeat(Math.floor(MAX_COMMAND / 8) - 10)}'`;
    expect(timed(`${big}; ${big}; ${big}; ${big}; ${big}`.slice(0, MAX_COMMAND)).v).toMatchObject({ refused: false });
  });

  it('checks the hardest commands up to the limit in well under a second', () => {
    const cases = [
      fill('a;'), fill('a|'), fill('/', 'x'), fill('a=b '), fill('a $(b) '), fill('`a` '), fill('f(){ f; }; '), fill('pgrep tmux|kill|'),
      fill('kill -9 '), fill('$a'), fill('${'), fill('"$('), "echo $'" + fill('\\', "'"), 'cat <<EOF\n' + fill('x\n', 'EOF'),
      'tmux ' + fill('ls \\; '), 'pkill -f ' + fill('(a+)+'), fill('sudo ', 'ls'), fill('A=1 ', 'tmux kill-server'),
      'pgrep tmux | ' + fill('cat | ', 'xargs kill'), fill("bash -c '"),
    ];
    for (const c of cases) {
      expect(c.length).toBeLessThanOrEqual(MAX_COMMAND + 20);
      const { ms } = timed(c.slice(0, MAX_COMMAND), 2500);
      expect(ms, c.slice(0, 40)).toBeLessThan(2500);
    }
  });

  it("answers a pattern like '(a+)+$' at once, and still finds tmux, Claude or adb in such a pattern", () => {
    for (const cmd of ["pkill -f '(a+)+$'", "pgrep -f '(a+)+$' | xargs kill", "killall -r '(a+)+$'", `pkill -f '(a+)+${'a'.repeat(5000)}$'`]) {
      const { v, ms } = timed(cmd, 1000);
      expect(v, cmd).toEqual({ refused: false });
      expect(ms, cmd).toBeLessThan(1000);
    }
    for (const cmd of ["pkill -f '(t+)+mux$'", "killall -r '(a|claude)+$'", "pgrep -f '(.*.*)*adb' | xargs kill"]) {
      const { v, ms } = timed(cmd, 1000);
      expect(v.refused, cmd).toBe(true);
      expect(ms, cmd).toBeLessThan(1000);
    }
  });

  it('gives up and refuses once its time is spent', () => {
    expect(checkCommand('ls', INSIDE, { timeLimitMs: -1 })).toMatchObject({ refused: true, rule: 'too-slow' });
    expect(checkCommand('ls', INSIDE)).toEqual({ refused: false });
  });

  // Every regular expression written in the guard itself, read from its source.
  const ownRegexes = (() => {
    const src = fs.readFileSync(GUARD, 'utf8');
    const file = ts.createSourceFile(GUARD, src, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
    const out: Array<{ source: string; flags: string }> = [];
    const visit = (n: ts.Node) => {
      if (ts.isRegularExpressionLiteral(n)) { const t = n.text; const end = t.lastIndexOf('/'); out.push({ source: t.slice(1, end), flags: t.slice(end + 1) }); }
      ts.forEachChild(n, visit);
    };
    visit(file);
    return out;
  })();

  it("keeps the guard's own regular expressions free of repeats inside repeats", () => {
    expect(ownRegexes.length).toBeGreaterThan(15);
    for (const r of ownRegexes) expect(riskyPattern(r.source), `/${r.source}/`).toBe(false);
  });

  it("the guard's own regular expressions answer fast on long text", () => {
    // The best of up to 5 runs under 3 s (helpers/timing.ts): about 100 ms or less on a quiet box.
    expectFast('the guard\'s own regexes on long text', () => {
      for (const r of ownRegexes) {
        const re = new RegExp(r.source, r.flags.replace('g', ''));
        for (const ch of ['/', 'a', ' ', '$', '{', '-', '9', 'x', '\t', '[', '\\', 'A', '.', '=']) re.test(ch.repeat(50_000) + '!\n');
      }
    }, 3000);
  });
});

describe('session guard: what Claude is told', () => {
  it('says the command did not run and to ask the owner with a question card', () => {
    const t = refusalText('Because.');
    expect(t).toContain('this command was not run');
    expect(t).toContain('Because.');
    expect(t).toContain('question card');
    expect(t).toContain('AskUserQuestion');
    expect(t).toMatch(/do not write it another way/i);
  });
});

// ---- running the guard the way Claude Code does --------------------------------------------------------------------

interface Run { code: number | null; stdout: string; stderr: string }
function runGuard(input: unknown, args: string[] = [], env: Record<string, string> = {}, killAfterMs = 0): Promise<Run> {
  return new Promise((resolve, reject) => {
    // Only what the test names: never the TMUX or CODEWORKS_TMUX of the session running the tests.
    const child = spawn(process.execPath, [GUARD, '--socket', 'codeworks', ...args], { env: { PATH: process.env.PATH ?? '', ...env }, stdio: ['pipe', 'pipe', 'pipe'] });
    let stdout = '', stderr = '';
    child.stdout.on('data', (d) => { stdout += d; });
    child.stderr.on('data', (d) => { stderr += d; });
    // Stands in for Claude Code giving up on a hook that runs too long (it then runs the command anyway).
    const timer = killAfterMs ? setTimeout(() => { stderr += `still running after ${killAfterMs} ms`; child.kill('SIGKILL'); }, killAfterMs) : undefined;
    child.on('error', reject);
    child.on('close', (code) => { clearTimeout(timer); resolve({ code, stdout, stderr }); });
    child.stdin.end(typeof input === 'string' ? input : JSON.stringify(input));
  });
}
const bash = (command: string) => ({ session_id: 's1', cwd: '/tmp', hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_use_id: 'toolu_1', tool_input: { command, description: 'x' } });

describe('session guard as a hook (a real node process, JSON on standard input)', () => {
  const servers: http.Server[] = [];
  const dirs: string[] = [];
  afterEach(() => { for (const s of servers.splice(0)) s.close(); for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true }); });

  it('refuses with exit code 2 and the reason on standard error', async () => {
    const r = await runGuard(bash('cd /tmp && tmux kill-server'));
    expect(r.code).toBe(2);
    expect(r.stderr).toContain('CodeWorks session guard: this command was not run.');
    expect(r.stderr).toContain("'tmux kill-server' ends a whole tmux server");
    expect(r.stderr).toContain('question card');
    expect(r.stdout).toBe('');
  });

  it('answers a nested-repeat pkill pattern well inside Claude Code\'s 10 second limit', async () => {
    const t0 = Date.now();
    for (const cmd of ["pkill -f '(.*.*)*xyz'", "pgrep -f '(.*.*)*xyz' | xargs kill", "killall -r '(.*.*)*xyz'"])
      expect(await runGuard(bash(cmd), [], {}, 3000), cmd).toEqual({ code: 0, stdout: '', stderr: '' });
    for (const cmd of ["pkill -f '(.*.*)*tmux'", "killall -r '(.*.*)*claude'"])
      expect((await runGuard(bash(cmd), [], {}, 3000)).code, cmd).toBe(2);
    expect(Date.now() - t0).toBeLessThan(5000);
  });

  it('refuses a very long command and one it cannot tell, at once, with the question-card message', async () => {
    const t0 = Date.now();
    for (const cmd of ['echo ' + 'x'.repeat(2_000_000), 'a|'.repeat(MAX_COMMAND / 2 - 10) + 'tmux kill-server', '$X kill-server']) {
      const r = await runGuard(bash(cmd), [], {}, 3000);
      expect(r.code, cmd.slice(0, 30)).toBe(2);
      expect(r.stderr).toContain('question card');
    }
    expect(Date.now() - t0).toBeLessThan(5000);
  });

  it('lets ordinary commands through with exit code 0 and says nothing', async () => {
    const r = await runGuard(bash('git status && npm test'));
    expect(r).toEqual({ code: 0, stdout: '', stderr: '' });
  });

  it('uses the session it runs in (CODEWORKS_TMUX, TMUX) to tell its own session from the others', async () => {
    const env = { CODEWORKS_TMUX: 'cw-webapp-1', TMUX: '/tmp/tmux-1000/codeworks,1,0', TMUX_PANE: '%5' };
    expect((await runGuard(bash('tmux kill-session'), [], env)).code).toBe(0);
    expect((await runGuard(bash('tmux kill-session -t cw-webapp-1'), [], env)).code).toBe(0);
    expect((await runGuard(bash('tmux kill-session -t cw-other-2'), [], env)).code).toBe(2);
    expect((await runGuard(bash('tmux kill-session'), [], { TMUX: '/tmp/tmux-1000/codeworks,1,0' })).code).toBe(2);
  });

  it('checks the Monitor tool\'s command too, and lets every other tool and anything unreadable through', async () => {
    expect((await runGuard({ tool_name: 'Monitor', tool_input: { command: 'pkill -f claude', description: 'x' } })).code).toBe(2);
    expect((await runGuard({ tool_name: 'Read', tool_input: { file_path: '/tmp/x' } })).code).toBe(0);
    expect((await runGuard('not json')).code).toBe(0);
    expect((await runGuard('')).code).toBe(0);
    expect((await runGuard({ tool_name: 'Bash', tool_input: { command: 42 } })).code).toBe(0);
  });

  it('reports a refusal to CodeWorks with the hook key from its file, and nothing for commands it lets through', async () => {
    const got: Array<{ url?: string; auth?: string; body: Record<string, unknown> }> = [];
    const srv = http.createServer((req, res) => {
      let b = '';
      req.on('data', (d) => { b += d; });
      req.on('end', () => { got.push({ url: req.url, auth: req.headers.authorization, body: JSON.parse(b) }); res.end('{}'); });
    });
    servers.push(srv);
    await new Promise<void>((r) => srv.listen(0, '127.0.0.1', () => r()));
    const port = (srv.address() as { port: number }).port;
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cwguard-'));
    dirs.push(dir);
    const auth = path.join(dir, 'hook-auth-header');
    fs.writeFileSync(auth, 'Authorization: Bearer key-123\n');
    const args = ['--port', String(port), '--auth', auth];

    expect((await runGuard(bash('ls'), args)).code).toBe(0);
    expect(got).toEqual([]);

    const r = await runGuard(bash('adb kill-server'), args);
    expect(r.code).toBe(2);
    expect(got).toHaveLength(1);
    expect(got[0].url).toBe('/api/hooks');
    expect(got[0].auth).toBe('Bearer key-123');
    expect(got[0].body).toMatchObject({ hook_event_name: 'GuardRefused', session_id: 's1', tool_name: 'Bash', tool_use_id: 'toolu_1', rule: 'adb-kill-server', tool_input: { command: 'adb kill-server' } });
    expect(String(got[0].body.reason)).toContain('adb kill-server');
  });

  it("in a pane with its own key (CODEWORKS_KEY_FILE) reports with that key, not the shared file's; a blank one counts as none", async () => {
    const got: Array<{ auth?: string }> = [];
    const srv = http.createServer((req, res) => { req.resume(); req.on('end', () => { got.push({ auth: req.headers.authorization }); res.end('{}'); }); });
    servers.push(srv);
    await new Promise<void>((r) => srv.listen(0, '127.0.0.1', () => r()));
    const port = (srv.address() as { port: number }).port;
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cwguard-'));
    dirs.push(dir);
    const shared = path.join(dir, 'hook-auth-header');
    const own = path.join(dir, 'pane.key');
    fs.writeFileSync(shared, 'Authorization: Bearer shared-1\n');
    fs.writeFileSync(own, 'Authorization: Bearer own-1\n');
    const args = ['--port', String(port), '--auth', shared];
    expect((await runGuard(bash('adb kill-server'), args, { CODEWORKS_KEY_FILE: own })).code).toBe(2);
    expect((await runGuard(bash('adb kill-server'), args, { CODEWORKS_KEY_FILE: '' })).code).toBe(2);
    expect(got.map((g) => g.auth)).toEqual(['Bearer own-1', 'Bearer shared-1']);
  });

  it('still refuses when CodeWorks is down or the key file is missing', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cwguard-'));
    dirs.push(dir);
    expect((await runGuard(bash('tmux kill-server'), ['--port', '9', '--auth', path.join(dir, 'missing')])).code).toBe(2);
    fs.writeFileSync(path.join(dir, 'auth'), 'Authorization: Bearer k\n');
    expect((await runGuard(bash('tmux kill-server'), ['--port', '9', '--auth', path.join(dir, 'auth')])).code).toBe(2);
  });

  it('a refusal shows in CodeWorks\' Activity as a guard_refused event of that session', async () => {
    const t = makeCtx();
    const app = await buildApp(t.ctx);
    await app.listen({ port: 0, host: '127.0.0.1' });
    try {
      const port = (app.server.address() as { port: number }).port;
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cwguard-'));
      dirs.push(dir);
      const auth = path.join(dir, 'hook-auth-header');
      fs.writeFileSync(auth, `Authorization: Bearer ${HOOK_TOKEN}\n`);
      const r = await runGuard(bash('pkill -f claude'), ['--port', String(port), '--auth', auth]);
      expect(r.code).toBe(2);
      const ev = t.ctx.events.query({ kind: 'guard_refused' })[0];
      expect(ev).toMatchObject({ session_id: 's1', kind: 'guard_refused', summary: 'Session guard refused: pkill -f claude' });
      expect((ev?.payload as Record<string, unknown>).reason).toContain('pkill');
    } finally { await app.close(); await t.cleanup(); }
  });
});
