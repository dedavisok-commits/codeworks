import { describe, it, expect } from 'vitest';
import { checkCommand } from '../src/guard/session-guard.mjs';

/**
 * Everyday commands the session guard refused by mistake (2026-11-23, a project session building a Python app), each
 * written here as the session wrote it with the project's names made generic, and the dangerous look-alikes that must
 * still be refused:
 *   1. a program run by its path ('/usr/bin/python3 -m pip --version', './venv/bin/python -m pytest ...'): an
 *      interpreter's own name went into the text the guard keeps of programs that write files, so the command was taken
 *      for one that writes its own program and then runs it;
 *   2. 'bash -n install.sh', a syntax check that runs nothing, after a python edit of install.sh on the same line;
 * A third kind, a shell function that only hands its argument to a database client ('q(){ mariadb ... -e "$1"; }')
 * called with $(...) in the SQL, stays refused as on main (see its section): the session writes the mariadb command out.
 */

/** A session CodeWorks started: it runs inside CodeWorks' tmux server as cw-myproject-1, in pane %5. */
const INSIDE = { own: 'cw-myproject-1', ownPane: '%5', tmuxEnv: '/tmp/tmux-1000/codeworks,4242,0', socket: 'codeworks' };
const check = (cmd: string) => checkCommand(cmd, INSIDE);
const KS = 'kill-server';
const ok = (cmd: string) => expect(check(cmd), cmd).toEqual({ refused: false });
const refused = (cmd: string) => expect(check(cmd), cmd).toMatchObject({ refused: true });

describe('session guard: a program run by its path is not a file the command wrote', () => {
  it('lets the refused commands through', () => {
    ok('/usr/bin/python3 -m pip --version');
    ok('/srv/app/venv/bin/python -m pytest /srv/app/tests/unit -q -p no:cacheprovider 2>&1 | tail -30');
    ok('./venv/bin/python -c "\nimport inspect, anthropic\nfrom anthropic.resources.messages import Messages\ns=inspect.signature(Messages.parse); print([p for p in s.parameters])\n"');
    ok('/srv/app/venv/bin/python -c "import inspect; print(1)"');
  });

  it('lets other programs run by their path through', () => {
    for (const cmd of ['/usr/bin/node -v', '/usr/bin/perl -v', '/usr/bin/python3 -I -c "print(1)"', 'sudo /usr/bin/python3 -m pip list', '/usr/bin/env python3 -V']) ok(cmd);
  });

  it('still refuses a program written on the line and then run', () => {
    refused(`python3 -c "open('k.sh','w').write('x')"; ./k.sh`);
    refused(`python3 -c "open('k.sh','w').write('x')"; bash k.sh`);
    refused(`python3 -c "open('python3','w').write('x')"; ./python3 -V`);
    refused(`perl -e 'open F, ">", "run.sh"'; sh ./run.sh`);
  });

  it('still refuses an interpreter whose program names tmux kill-server', () => {
    refused(`/usr/bin/python3 -c "import os; os.system('tmux ${KS}')"`);
    refused(`./venv/bin/python -c "import subprocess; subprocess.run(['tmux', '${KS}'])"`);
    refused(`/usr/bin/perl -e 'system("tmux ${KS}")'`);
    refused(`/usr/bin/node -e 'require("child_process").execSync("tmux ${KS}")'`);
  });
});

describe('session guard: bash -n only checks syntax', () => {
  /** The refused command: a python edit of install.sh, then a syntax check of it. */
  const EDIT_THEN_CHECK = [
    "cd /srv/app/deploy && python3 - <<'EOF'",
    "p='install.sh'",
    's=open(p).read()',
    "s=s.replace('MODE=install\\n','MODE=install\\nNO_PYTHON=0\\n',1)",
    "open(p,'w').write(s)",
    'EOF',
    'bash -n install.sh && echo syntax ok',
  ].join('\n');

  it('lets the refused command through', () => ok(EDIT_THEN_CHECK));

  it('lets other syntax checks through', () => {
    for (const cmd of [`bash -n -c 'tmux ${KS}'`, `sh -n -c 'tmux ${KS}'`, `echo 'tmux ${KS}' | bash -n`, `dash -n x.sh`, `bash -en x.sh`, `bash -n <<'EOF'\ntmux ${KS}\nEOF`]) ok(cmd);
  });

  it('still refuses a shell that will run it', () => {
    refused(EDIT_THEN_CHECK.replace('bash -n install.sh', 'bash install.sh'));
    refused(EDIT_THEN_CHECK.replace('bash -n install.sh', 'bash -n install.sh; bash install.sh'));
    // +n turns -n off again; -i (an interactive shell ignores -n); -o, -O and long options could undo it or read files.
    for (const flags of ['-n +n', '-ni', '-n -i', '-n -o noexec', '-n -O extglob', '-n --rcfile x', '--login -n']) {
      refused(EDIT_THEN_CHECK.replace('bash -n install.sh', `bash ${flags} install.sh`));
      refused(`bash ${flags} -c 'tmux ${KS}'`);
    }
    // Only shells known to honour -n.
    refused(`zsh -n -c 'tmux ${KS}'`);
    refused(`echo 'tmux ${KS}' | bash`);
  });
});

describe('session guard: shell functions are read as before; the written-out database command runs', () => {
  /** The database helper the session defined, and the same command written out (what the session is told to write). */
  const Q = `PW=$(grep ^password /srv/app-dev/seed.ini | cut -d= -f2- | tr -d ' "'); q(){ mariadb -h127.0.0.1 -uapp_worker -p"$PW" app_dev -N -e "$1"; }`;
  const DB = `PW=$(grep ^password /srv/app-dev/seed.ini | cut -d= -f2- | tr -d ' "')`;
  const M = 'mariadb -h127.0.0.1 -uapp_worker -p"$PW" app_dev -N -e';

  it('still reads a function call as "$@": an argument made at run time is refused (a database helper is no exception)', () => {
    // A shell function can do anything with its arguments, and spotting the ones that can't proved unsafe (two review
    // rounds found ways round each rule): so, as on main, the call is read as if the function ran its arguments.
    refused(`${Q}\nq "update pictures set thumb_path='$(echo "$O" | cut -f1)' where id=2"`);
    refused(`${Q}\nq "update t set a=1 where token='$TOK'"`);
    refused('f(){ "$@"; }; f "$(date)"');
    refused(`f(){ "$@"; }; f tmux ${KS}`);
  });

  it('lets the same SQL through written out, with $(...) and variables in it', () => {
    ok(`${DB}\n${M} "update pictures set thumb_path='$(echo "$O" | cut -f1)', stored_path='$(echo "$O" | cut -f2)' where id=2"`);
    ok(`${DB}\nTOK=$(cat tok.txt)\n${M} "update case_pages set claimed_at='2026-01-01 00:00:00' where page_no=2 and case_id=(select id from cases where token='$TOK')"`);
    ok(`${DB}\nO=$(${M} "select thumb_path,stored_path from pictures where id=2")`);
  });

  it('lets a function called with plain words through', () => {
    ok('run(){ i=$1; curl -s -b j$i.txt -o /dev/null "http://127.0.0.1:7479/"; }; run 3 & run 6 & wait');
  });
});

describe('session guard: the dangerous cases stay refused', () => {
  it('refuses tmux kill-server, killing other CodeWorks sessions, and programs it cannot know', () => {
    for (const cmd of [
      `tmux ${KS}`,
      `/usr/bin/tmux ${KS}`,
      `tmux -L codeworks ${KS}`,
      'tmux kill-session -t cw-other-2',
      'pkill tmux',
      'killall tmux',
      '$(get-tool) kill-server',
      'X=$(cat f); $X',
      `q(){ mariadb -e "$1"; }; q x; tmux ${KS}`,
    ]) refused(cmd);
  });
});
