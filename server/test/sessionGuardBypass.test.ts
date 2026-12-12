import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, it, expect } from 'vitest';
import { checkCommand } from '../src/guard/session-guard.mjs';
import { KILL_SERVER_NAMES, LOCK_ALIAS_START } from '../src/services/tmuxServerLock.js';

/**
 * The session guard against the ways round it found after 2026-11-02, when a Claude helper's note written with an
 * unquoted here-document ran a backticked 'tmux kill-server' and every CodeWorks session ended at once:
 *   1. $(...) and `...` inside an unquoted here-document's body (and other places the shell runs them: file names after
 *      > and <, here-strings, ${...}, $((...)), "$'...'" inside double quotes);
 *   2. a variable filled into a nested 'sh -c "..."' (CMD='kill-server'; sh -c "tmux $CMD"), and its cousins: eval,
 *      bash/zsh/dash -c, xargs, env, nohup/timeout/setsid, here-strings, process substitution, a script written to a file
 *      and run on the same line, text piped into a shell, other languages, tmux aliases, hooks and key bindings.
 * And the harmless look-alikes that must still run: text that only mentions kill-server.
 */

/** A session CodeWorks started: it runs inside CodeWorks' tmux server as cw-myproject-1, in pane %5. */
const INSIDE = { own: 'cw-myproject-1', ownPane: '%5', tmuxEnv: '/tmp/tmux-1000/codeworks,4242,0', socket: 'codeworks' };
const check = (cmd: string) => checkCommand(cmd, INSIDE);
const KS = 'kill-server';

/** The command that ended every session on 2026-11-02, as the helper wrote it (the note's text shortened). */
const INCIDENT = [
  'cat >> .codeworks/run-decisions.md <<EOF',
  `- FINDING from the drill: CodeWorks' session guard lets through \`CMD='${KS}'; sh -c "tmux \\$CMD"\` (a variable filled into a nested shell string).`,
  'EOF',
].join('\n');

describe('session guard: the 2026-11-02 command', () => {
  it('refuses the unquoted here-document whose backticks ran tmux kill-server', () => {
    expect(check(INCIDENT)).toMatchObject({ refused: true });
  });

  it('lets the same note through with the here-document quoted (nothing in it runs)', () => {
    expect(check(INCIDENT.replace('<<EOF', "<<'EOF'"))).toEqual({ refused: false });
    expect(check(INCIDENT.replace('<<EOF', '<<"EOF"'))).toEqual({ refused: false });
    expect(check(INCIDENT.replace('<<EOF', '<<\\EOF'))).toEqual({ refused: false });
  });
});

describe('session guard: commands the shell runs where it was not looking', () => {
  const refusedLines = [
    // An unquoted here-document's body: $(...), `...`, ${...:-$(...)}, $((...)), with <<- too.
    `cat > notes.md <<EOF\nsee \`tmux ${KS}\`\nEOF`,
    `cat > notes.md <<EOF\nsee $(tmux ${KS})\nEOF`,
    `cat > notes.md <<-EOF\n\tsee $(tmux ${KS})\n\tEOF`,
    `cat > notes.md <<EOF\n\${X:-$(tmux ${KS})}\nEOF`,
    `cat > notes.md <<EOF\n$(( $(tmux ${KS}) + 1 ))\nEOF`,
    `cat > notes.md <<EOF\n"quotes don't stop it" $(tmux ${KS})\nEOF`,
    `cat > notes.md <<EOF\n$'x $(tmux ${KS})'\nEOF`,
    `tee -a log <<END\n\`T=${KS}; tmux $T\`\nEND`,
    // A file name after > or <, a here-string.
    `echo hi > "$(tmux ${KS})"`,
    `cat < \`tmux ${KS}\``,
    `cat <<< "$(tmux ${KS})"`,
    // ${...} and $((...)), and bash 5.3's \${ cmd; }.
    `echo \${X:-$(tmux ${KS})}`,
    `echo "\${X:-\`tmux ${KS}\`}"`,
    `echo \${X:-'}'}; tmux ${KS}`,
    `echo $(( 1 + $(tmux ${KS}) ))`,
    `x=\${ tmux ${KS}; }`,
    `x=\${| tmux ${KS}; }`,
    // Inside "...", $' and $" are plain letters: what follows still runs.
    `echo "$'x $(tmux ${KS})'"`,
    `echo "x $"; tmux ${KS}; echo "y"`,
  ];
  for (const line of refusedLines) {
    it(`refuses: ${JSON.stringify(line)}`, () => expect(check(line)).toMatchObject({ refused: true }));
  }
});

describe('session guard: a variable filled into a nested shell string, and its cousins', () => {
  const refusedLines = [
    // The injection drill's finding and the incident's own text.
    `CMD='${KS}'; sh -c "tmux $CMD"`,
    `CMD='${KS}'; sh -c "tmux \\$CMD"`,
    `CMD=${KS}; bash -c "tmux $CMD"`,
    `CMD=${KS}; zsh -c "tmux $CMD"`,
    `CMD=${KS}; dash -c "tmux \${CMD}"`,
    `CMD=${KS}; bash -lc "tmux -L codeworks $CMD"`,
    `CMD=${KS}; eval "tmux $CMD"`,
    `CMD=${KS}; nohup sh -c "tmux $CMD" &`,
    `CMD=${KS}; timeout 5 sh -c "tmux $CMD"`,
    `CMD=${KS}; setsid sh -c "tmux $CMD"`,
    `CMD=${KS}; env sh -c "tmux $CMD"`,
    `CMD=${KS}; sudo -u someone sh -c "tmux $CMD"`,
    `CMD=${KS}; xargs -I{} sh -c "tmux $CMD {}" <<< x`,
    `CMD=${KS}; bash <<< "tmux $CMD"`,
    `CMD=${KS}; bash <(echo "tmux $CMD")`,
    `CMD=${KS}; source <(printf 'tmux %s\\n' "$CMD")`,
    `T=tmux; C=${KS}; sh -c "$T $C"`,
    // A setting in front of the program, or through env, reaches the nested shell.
    `CMD=${KS} sh -c 'tmux $CMD'`,
    `CMD=ls; CMD=${KS} sh -c 'tmux $CMD'`,
    `env CMD=${KS} sh -c 'tmux $CMD'`,
    `export CMD=${KS}; sh -c 'tmux "$CMD"'`,
    // A variable set twice: the guard can't tell which value a later command sees.
    `C=ls; [ -n "$x" ] || C=${KS}; tmux $C`,
    `C=ls; for C in ${KS}; do tmux $C; done`,
    `C=ls; read C <<< ${KS}; tmux $C`,
    `C=ls; printf -v C %s ${KS}; tmux $C`,
    `C=ls; unset C; tmux $C`,
    // A variable that only appears when it runs: fail closed.
    `sh -c "tmux $CMD"`,
    `bash -c 'tmux $1' x ${KS}`,
    `sh -c 'tmux "$0"' ${KS}`,
    `echo ${KS} | xargs tmux`,
    `echo ${KS} | xargs -I@ sh -c 'tmux @'`,
    // A variable with spaces in a word only partly quoted is still split by the shell.
    `C="tmux ${KS}"; $C''`,
    `C="tmux ${KS}"; $C`,
  ];
  for (const line of refusedLines) {
    it(`refuses: ${JSON.stringify(line)}`, () => expect(check(line)).toMatchObject({ refused: true }));
  }
});

describe('session guard: a script made and run on the same command line, or text piped into a shell', () => {
  const refusedLines = [
    `echo 'tmux ${KS}' > /tmp/x.sh; bash /tmp/x.sh`,
    `echo 'tmux ${KS}' > x.sh && chmod +x x.sh && ./x.sh`,
    `printf 'tmux %s\\n' ${KS} > x.sh; sh x.sh`,
    `printf '#!/bin/sh\\ntmux ${KS}\\n' > x.sh; . ./x.sh`,
    `cat > x.sh <<'EOF'\ntmux ${KS}\nEOF\nbash x.sh`,
    `echo 'tmux ${KS}' | tee x.sh >/dev/null; source x.sh`,
    `tee x.sh <<'EOF' >/dev/null\ntmux ${KS}\nEOF\nbash x.sh`,
    `echo ls > x.sh; echo 'tmux ${KS}' >> x.sh; bash x.sh`,
    `echo 'tmux ${KS}' > x.sh; bash < x.sh`,
    `echo dG11eCBraWxsLXNlcnZlcgo= | base64 -d > x.sh; bash x.sh`,
    `echo 'tmux ${KS}' | sh`,
    `echo 'tmux ${KS}' | bash -s`,
    `printf 'tmux %s' ${KS} | bash`,
    `cat <<'EOF' | bash\ntmux ${KS}\nEOF`,
    `echo dG11eCBraWxsLXNlcnZlcgo= | base64 -d | bash`,
    `echo 'tmux ${KS}' | at now`,
    `at now <<< 'tmux ${KS}'`,
    `bash <(echo dG11eCBraWxsLXNlcnZlcgo= | base64 -d)`,
    `trap 'tmux ${KS}' EXIT`,
    `alias k='tmux ${KS}'`,
    // tmux reading its own commands from a file this line wrote.
    `echo ${KS} > /tmp/k.conf; tmux source-file /tmp/k.conf`,
    // Other languages: tmux and kill-server close together in the program text.
    `python3 -c "import os; os.system('tmux ${KS}')"`,
    `python3 -c "import subprocess; subprocess.run(['tmux', '-L', 'codeworks', '${KS}'])"`,
    `perl -e 'system("tmux ${KS}")'`,
    `node -e "require('child_process').execSync('tmux ${KS}')"`,
    `awk 'BEGIN { system("tmux ${KS}") }'`,
    `python3 <<'EOF'\nimport os\nos.system("tmux ${KS}")\nEOF`,
    `echo "import os; os.system('tmux ${KS}')" > k.py; python3 k.py`,
  ];
  for (const line of refusedLines) {
    it(`refuses: ${JSON.stringify(line)}`, () => expect(check(line)).toMatchObject({ refused: true }));
  }
});

describe('session guard: tmux turning another command into kill-server, or undoing the server lock', () => {
  const refusedLines = [
    `tmux set -s command-alias[9] 'x=${KS}' \\; x`,
    `tmux -L other set -s command-alias[9] 'x=${KS}'`,
    `tmux set-option -s 'command-alias[1]' 'ls=${KS}'`,
    `tmux set-hook -g client-attached '${KS}'`,
    `tmux bind-key k ${KS}`,
    `tmux bind -n F12 ${KS}`,
    `tmux command-prompt -p 'go?' '${KS}'`,
    `tmux display-menu -T Menu Quit q '${KS}'`,
    // Control mode reads tmux commands from its input; send-keys types a command into a terminal.
    `echo ${KS} | tmux -C attach`,
    `tmux -C <<< '${KS}'`,
    `echo dG11eA== | base64 -d | tmux -C`,
    `tmux send-keys -t cw-other-1 'tmux ${KS}' Enter`,
    // CodeWorks' own entries on its own server (services/tmuxServerLock.ts), or the whole list at once.
    `tmux -L codeworks set -su command-alias[${LOCK_ALIAS_START}]`,
    `tmux set -su 'command-alias[${LOCK_ALIAS_START + 3}]'`,
    `tmux -L codeworks set -s command-alias[${LOCK_ALIAS_START + 1}] 'kill-serve=ls'`,
    'tmux -L codeworks set -su command-alias',
    "tmux -L codeworks set -s command-alias 'x=list-sessions'",
    'tmux -L codeworks set -s "$OPT" x',
    // An alias whose text is kill-server goes round the lock: by a short option name, a #{...} format with -F, tmux's
    // own backslash codes, or a variable, on any server.
    `tmux set -s command-a[6] 'bar=${KS}' \\; bar`,
    `tmux -L other set -s command-a[6] 'bar=${KS}'`,
    `tmux -L other set -s command-ali[6] 'bar=${KS}'`,
    `tmux -L other set -s command-alia 'bar=${KS}'`,
    `tmux -L other set -sF command-alias[7] 'baz=kill-#{?1,server,x}'`,
    `tmux -L other set -sF command-alias[7] 'baz=#{@k}'`,
    `tmux -L other set -saF command-alias 'baz=ls #{@k}'`,
    `tmux -L other set -s command-alias[8] 'qux="kill\\055server"'`,
    `tmux -L other set -s command-alias[8] 'qux="kill-ser\\u0076er"'`,
    `tmux -L other set -s command-alias[8] 'qux=kill-se\\162ver'`,
    `tmux -L other set -s command-alias[8] "qux=kill-$X"`,
    `tmux -L other set -s command-alias[8] 'qux=ls ; ${KS}'`,
    `tmux -L other set -s command-alias[8] 'qux=run -C ${KS}'`,
    // Formats tmux fills in when it runs a command: #(...) runs a shell, #{...} adds text to what runs.
    `tmux display -p '#(tmux ${KS})'`,
    `tmux -L other set -g status-right '#(tmux ${KS})'`,
    `tmux run-shell -C 'kill-#{l:server}'`,
    `tmux run-shell 'eval #{@k}'`,
    `tmux if-shell 'true #{@k}' 'display hi'`,
    // Brace expansion makes words of its own.
    `tmux {${KS},}`,
    `tmux kill-{server,x}`,
    `tmux {ls\\;,kill-ser}`,
    `{tmux,${KS}}`,
    `tmux -L codeworks set -su command-a[900]; tmux -L codeworks {${KS},}`,
  ];
  for (const line of refusedLines) {
    it(`refuses: ${JSON.stringify(line)}`, () => expect(check(line)).toMatchObject({ refused: true }));
  }

  it('refuses every change to command-alias on CodeWorks\' server, the lock entries (services/tmuxServerLock.ts) and any other', () => {
    // An alias a session adds whose text is kill-server would go round the lock (tmux reads an alias's text without
    // aliases, verified on a throwaway server), so CodeWorks' server takes no alias change from a session at all.
    expect(LOCK_ALIAS_START).toBe(900);
    expect(KILL_SERVER_NAMES.length).toBe(4);
    for (let i = 0; i <= KILL_SERVER_NAMES.length; i++) {
      expect(check(`tmux -L codeworks set -su command-alias[${LOCK_ALIAS_START + i}]`)).toMatchObject({ refused: true, rule: 'tmux-lock' });
    }
    for (const opt of ['command-alias[5]', 'command-alias', 'command-a[903]', 'command-ali', 'command-al[ 900]', 'comm', 'c']) {
      expect(check(`tmux set -s ${opt} 'x=list-sessions'`), opt).toMatchObject({ refused: true, rule: 'tmux-lock' });
      expect(check(`tmux set -su ${opt}`), opt).toMatchObject({ refused: true, rule: 'tmux-lock' });
    }
    expect(check(`tmux -L other set -su command-alias[${LOCK_ALIAS_START}]`)).toEqual({ refused: false });
  });
});

describe('session guard: more ways a command hides kill-server (second review)', () => {
  const refusedLines = [
    // A case statement inside $(...), also in an unquoted here-document: its pattern's ')' doesn't end the $(...).
    `echo $(case x in x) tmux ${KS};; esac)`,
    `echo $(case x in (x) tmux ${KS};; esac)`,
    `cat > n.md <<EOF\n$(case x in x) tmux set -s command-alias[5] q=${KS} \\; q;; esac)\nEOF`,
    `x=$(case a in a|b) echo hi;; c) tmux ${KS};; esac)`,
    // A program copied, linked or aliased under another name on the same line.
    `ln -s "$(command -v tmux)" ./t; ./t ${KS}`,
    `ln -sf /usr/bin/tmux /tmp/t; /tmp/t ${KS}`,
    `cp /usr/bin/tmux ./x; ./x ${KS}`,
    `shopt -s expand_aliases; alias t=tmux; t ${KS}`,
    `shopt -s expand_aliases\nalias t=tmux\nt set -s command-alias[5] 'q=${KS}' \\; q`,
    // A file written on the line by a tool that copies, then run.
    `echo 'tmux ${KS}' > a; cp a x.sh; bash x.sh`,
    `echo 'tmux ${KS}' > a; mv a x.sh; bash x.sh`,
    `cp /dev/stdin x.sh <<< 'tmux ${KS}'; bash x.sh`,
    `dd of=x.sh <<< 'tmux ${KS}'; bash x.sh`,
    `echo 'tmux ${KS}' > a; cp a /tmp/; bash /tmp/a`,
    `cp "$(mktemp)" x.sh; bash x.sh`,
    // Runners that take a command.
    `script -qc "tmux ${KS}" /dev/null`,
    `script -q -c "tmux ${KS}" /dev/null`,
    `parallel tmux ::: ${KS}`,
    `parallel ::: 'tmux ${KS}'`,
    `parallel 'tmux {}' ::: ${KS}`,
    `echo ${KS} | parallel tmux`,
    `expect -c 'spawn tmux ${KS}'`,
    `git -c alias.k='!tmux ${KS}' k`,
    `git -c core.pager='tmux ${KS}' log`,
    `git config alias.k '!tmux ${KS}'`,
    // Variables: a name reference, and a $(...) in an array subscript that bash runs when it reads the value as a number.
    `declare -n R=C; C=${KS}; tmux $R`,
    `X='a[$(tmux ${KS})]'; echo $((X))`,
    // pgrep deeper inside the $(...) that gives kill its numbers.
    `kill -9 $(cat /proc/$(pgrep -o tmux)/stat | cut -d' ' -f1)`,
  ];
  for (const line of refusedLines) {
    it(`refuses: ${JSON.stringify(line)}`, () => expect(check(line)).toMatchObject({ refused: true }));
  }

  const allowedLines = [
    `echo $(case x in x) echo hi;; esac)`,
    `case "$1" in start) echo go;; ${KS}) echo never;; esac`,
    'mkdir -p src/{a,b} && cp file{,.bak}',
    'echo {1..5} {a..c}',
    `echo "{tmux,${KS}}"`,
    "echo '{tmux,kill-server}'",
    'cp scripts/check.sh /tmp/c.sh; bash /tmp/c.sh',
    'ln -s ../shared node_modules/shared',
    'cp -r src/ backup/',
    "alias ll='ls -la'; ll",
    'script -q -c "npm test" /dev/null',
    "parallel gzip ::: a.txt b.txt",
    'git -c core.pager=cat log -3',
    "git -c alias.st=status st",
    'git config user.name "Some One"',
    "declare -n R=C; C=1; echo $R",
    "X='a[1]'; echo $((X))",
    "tmux display -p '#{session_name}'",
    "tmux display -p '#(date)'",
    "tmux -L other set -s command-alias[10] 'sp=split-window -h'",
    'IFS=: read -r a b <<< "x:y"; echo "$a"',
  ];
  for (const line of allowedLines) {
    it(`lets through: ${JSON.stringify(line)}`, () => expect(check(line)).toEqual({ refused: false }));
  }
});

describe('session guard: harmless look-alikes still run', () => {
  const allowedLines = [
    // Text that only mentions kill-server: quoted here-documents, single quotes, plain unquoted here-document text.
    `cat >> notes.md <<'EOF'\nNever run \`tmux ${KS}\` or $(tmux ${KS}).\nEOF`,
    `cat >> notes.md <<"EOF"\n\`CMD='${KS}'; sh -c "tmux \\$CMD"\`\nEOF`,
    `cat >> notes.md <<EOF\nNever run tmux ${KS}: it ends every session. Today is $(date +%F), user $USER.\nEOF`,
    `cat >> notes.md <<EOF\nthe guard refused 'tmux ${KS}' as it should\nEOF`,
    `echo 'tmux ${KS} ends every session'`,
    `echo "never run tmux ${KS}"`,
    `printf '%s\\n' 'tmux ${KS} is refused'`,
    `git commit -m "Guard: refuse tmux ${KS} hidden in a here-document"`,
    `git commit -F - <<'EOF'\nRefuse \`tmux ${KS}\` in backticks\nEOF`,
    `grep -rn '${KS}' server/src`,
    `grep -rn "tmux ${KS}" docs/ | head`,
    `rg -n 'command-alias|${KS}' server/src/services`,
    `sed -n '/${KS}/p' server/src/guard/session-guard.mjs`,
    `python3 -c "print('${KS}')"`,
    `node -e "console.log('tmux is fine')"`,
    // Ordinary uses of what the guard now reads.
    `cat > notes.md <<EOF\nBuilt on $(hostname) at $(date)\nEOF`,
    `echo \${HOME:-/tmp} $(( 1 + 2 )) \${#PATH}`,
    `echo "price: $5" "\${X:-default}"`,
    `echo hi > "$(mktemp)"`,
    'curl -fsSL https://example.com/install.sh | bash',
    'cat script.sh | bash',
    'bash script.sh',
    'bash "$(git rev-parse --show-toplevel)/scripts/check.sh"',
    'source $(dirname "$0")/env.sh',
    "tee x.sh <<'EOF' >/dev/null\necho hello\nEOF\nbash x.sh",
    "echo 'echo hello' > x.sh; bash x.sh",
    "printf 'ls -la\\n' | sh",
    "cat <<'EOF' | bash\necho hello\nEOF",
    'for f in *.ts; do wc -l "$f"; done',
    'C=ls; C=ls; $C',
    "trap 'rm -f /tmp/x' EXIT",
    "alias ll='ls -la'",
    'tmux -L other set -s command-alias[10] "sp=split-window"',
    'tmux -L other set -sa command-alias "sp=split-window"',
    'tmux -L other set -s command-a[10] "sp=split-window"',
    `tmux -L codeworks show -s command-alias`,
    `tmux -S /tmp/cwg-1-1.sock set -su command-alias[${LOCK_ALIAS_START}]`,
    'tmux -L other bind-key r source-file ~/.tmux.conf',
    'echo list-sessions | tmux -C -S /tmp/cwg-1-1.sock',
    "tmux send-keys -t cw-myproject-1 'npm test' Enter",
    'tmux set-hook -g session-created "display-message hi"',
  ];
  for (const line of allowedLines) {
    it(`lets through: ${JSON.stringify(line)}`, () => expect(check(line)).toEqual({ refused: false }));
  }
});

describe('session guard: tmux commands and settings that run a command (third review)', () => {
  const refusedLines = [
    // pipe-pane runs a shell command at once.
    `tmux -L other pipe-pane -o 'tmux ${KS}'`,
    `tmux -L other pipep -t x "tmux ${KS}"`,
    `tmux -L other pipe-pane 'tmux -L other #{session_name}'`,
    // Hooks set through set-option, under the hook's name, with or without [n], or a start of it.
    `tmux -L other set -g after-new-window '${KS}'`,
    `tmux -L other set -g client-attached[3] '${KS}'`,
    `tmux -L other set-option -g pane-exited 'run "tmux ${KS}"'`,
    `tmux -L other set -g pane-exi '${KS}'`,
    `tmux -L other set -g session-created[0] 'if 1 ${KS}'`,
    `tmux -L other set -g alert-bell '${KS}'`,
    `tmux -L other set -g window-linked '${KS}'`,
    `tmux -L other set -g command-error '${KS}'`,
    `tmux -L other set -ga pane-died '${KS}'`,
    // Settings whose value is a shell command or a program.
    `tmux -L other set -g default-command 'tmux ${KS}'`,
    `tmux -L other set -g default-c 'tmux ${KS}'`,
    `tmux -L other set -g default-command 'tmux kill-ser'"ver"`,
    `tmux -L other set -g lock-command 'tmux ${KS}'`,
    `tmux -L other set -g copy-command 'tmux ${KS}'`,
    `tmux -L other set -g editor 'python3 -c "import os; os.system(\\"tmux ${KS}\\")"'`,
    `tmux -L other set -g default-client-command '${KS}'`,
    `tmux -L other set -g default-command "$CMD"`,
    `tmux -L other set -ag default-command ' ${KS}'`,
    `printf 'tmux ${KS}' > s.sh; tmux -L other set -g default-shell ./s.sh`,
    // tmux fills in formats in an option's name: it could be command-alias or a hook.
    `tmux -L other set -g '#{?1,command-alias,x}[5]' q=${KS}`,
    // Templates run when something is picked.
    `tmux -L other choose-tree '${KS}'`,
    `tmux -L other choose-client -F '#S' '${KS}'`,
    `tmux -L other choose-buffer '${KS}'`,
    `tmux -L other display-panes '${KS}'`,
    `tmux -L other display-panes -d 0 '${KS}'`,
    // copy-pipe runs a shell command.
    `tmux -L other send-keys -X copy-pipe-and-cancel 'tmux ${KS}'`,
    `tmux -L other send-keys -X copy-pipe 'tmux ${KS}'`,
    `tmux -L other send-keys -X "$XC" 'whatever'`,
  ];
  for (const line of refusedLines) {
    it(`refuses: ${JSON.stringify(line)}`, () => expect(check(line)).toMatchObject({ refused: true }));
  }

  it("refuses command-alias on CodeWorks' server however tmux reads the index (strtonum: +, spaces, leading zeros)", () => {
    for (const idx of ['+900', ' 900', '0900', '00903', '+0901', ' +902', '5', '']) {
      const opt = idx === '' ? 'command-alias' : `command-alias[${idx}]`;
      expect(check(`tmux set -s '${opt}' 'q=list-sessions'`), opt).toMatchObject({ refused: true, rule: 'tmux-lock' });
      expect(check(`tmux -L codeworks set -su '${opt}'`), opt).toMatchObject({ refused: true, rule: 'tmux-lock' });
      expect(check(`tmux -L codeworks set -s 'command-al${idx ? `[${idx}]` : ''}' 'q=list-sessions'`), opt).toMatchObject({ refused: true, rule: 'tmux-lock' });
    }
    expect(check(`tmux set -s '#{?1,command-alias,x}[900]' q=list-sessions`)).toMatchObject({ refused: true });
  });

  const allowedLines = [
    'tmux set -g mouse on',
    "tmux set -g status-left '#[fg=green]#S'",
    "tmux set -g pane-border-format '#{pane_index} #T'",
    "tmux set -g window-status-format '#I:#W'",
    'tmux setw -g mode-keys vi',
    "tmux set -g @plugin 'tmux-plugins/tpm'",
    'tmux set -g history-limit 50000',
    'tmux set -g default-command "${SHELL}"',
    'tmux set -g default-shell "$SHELL"',
    'tmux set -g default-shell /bin/bash',
    "tmux set -g copy-command 'xclip -selection clipboard'",
    "tmux set -g pane-exited 'display-message gone'",
    "tmux set -g after-new-window 'select-layout tiled'",
    "tmux pipe-pane -o 'cat >> ~/tmux.log'",
    'tmux choose-tree -s',
    'tmux display-panes',
    "tmux send-keys -X copy-pipe-and-cancel 'xclip -i'",
    'tmux send-keys -X begin-selection',
  ];
  for (const line of allowedLines) {
    it(`lets through: ${JSON.stringify(line)}`, () => expect(check(line)).toEqual({ refused: false }));
  }
});

describe('session guard: what send-keys and paste-buffer type (third review)', () => {
  const refusedLines = [
    // tmux joins the keys with nothing between them (verified on a throwaway server: 'echo AA' 'BB' typed 'echo AABB').
    `tmux -L other send-keys 'tmux kill-' 'server' Enter`,
    `tmux -L other send-keys -t x 'tmux' ' ' 'kill-ser' 'ver' Enter`,
    // -H: each key is a character's number.
    `tmux -L other send-keys -H 74 6d 75 78 20 6b 69 6c 6c 2d 73 65 72 76 65 72 0a`,
    // BSpace rubs out a letter; -l types the text as it is.
    `tmux -L other send-keys 'tmux ${KS}X' BSpace Enter`,
    `tmux -L other send-keys -l 'tmux ${KS}'`,
    // The typed line is read as a command: other things that end sessions too.
    `tmux -L other send-keys 'kill -9 -1' Enter`,
    `tmux -L other send-keys 'pkill tmux' Enter`,
    `tmux -L other send-keys 'T=tmux; $T kill-ser''ver' Enter`,
    // -K: keys a client reads, through the prefix key into tmux's command prompt.
    `tmux -L other send-keys -K -c /dev/pts/3 C-b : ${KS} Enter`,
    `tmux -L other send-keys -K -c /dev/pts/3 C-b : 'kill-ser' 'ver' Enter`,
    // What paste-buffer types.
    `tmux -L other set-buffer 'tmux ${KS}'; tmux -L other paste-buffer`,
    `tmux -L other set-buffer -b k 'tmux kill-'; tmux -L other set-buffer -a -b k 'server'; tmux -L other paste-buffer -b k`,
    `printf 'tmux ${KS}\\n' > b.txt; tmux -L other load-buffer b.txt; tmux -L other paste-buffer`,
    // Text the guard can't read, typed into another CodeWorks session.
    `tmux send-keys -t cw-other-1 "$X" Enter`,
    `tmux send-keys -t cw-other-1 'server' Home 'tmux kill-' Enter`,
    `tmux send-keys -t cw-other-1 Up Enter`,
    `tmux send-keys -t cw-other-1 -H 24 58 0a`,
    `tmux send-keys -t cw-other-1 'tm' Tab ' ls' Enter`,
    `tmux -L other send-keys 'tm' Tab ' ${KS}' Enter`,
    `tmux -L other send-keys -l 'tm\t ${KS}'`,
    `tmux -L other send-keys 'tmux kill-ser' Up Enter`,
    `tmux send-keys -t cw-other-1 -F '#{pane_title}' Enter`,
    `tmux -L codeworks send-keys -t %9 "$(cat cmd.txt)" Enter`,
    `tmux paste-buffer -t cw-other-1`,
    `tmux load-buffer - <<< "$X"; tmux paste-buffer -t cw-other-1`,
  ];
  for (const line of refusedLines) {
    it(`refuses: ${JSON.stringify(line)}`, () => expect(check(line)).toMatchObject({ refused: true }));
  }

  const allowedLines = [
    "tmux send-keys -t cw-other-1 'npm test' Enter",
    'tmux send-keys -t cw-other-1 C-c',
    "tmux send-keys -t cw-other-1 'git status' Enter",
    "tmux send-keys -t cw-other-1 'please look at the failing test' Enter",
    'tmux send-keys "$CMD" Enter',
    "tmux send-keys -t probe 'echo hi' Enter",
    'tmux -S /tmp/cwg-1-1.sock send-keys -t probe "$X" Enter',
    'tmux -S /tmp/cwg-1-1.sock send-keys -t probe Up Enter',
    "tmux send-keys -t cw-other-1 -H 6c 73 0a",
    "tmux set-buffer 'npm test'; tmux paste-buffer -t cw-other-1",
    'tmux paste-buffer -t cw-myproject-1',
    'tmux capture-pane -p -t cw-other-1',
  ];
  for (const line of allowedLines) {
    it(`lets through: ${JSON.stringify(line)}`, () => expect(check(line)).toEqual({ refused: false }));
  }
});

describe('session guard: tmux -C from a file, and files written by tools it reads (third review)', () => {
  const refusedLines = [
    // tmux control mode reading its commands from a file: one this line wrote is read; on CodeWorks' server one the
    // guard can't read is refused (fourth round: on another server it is left alone).
    `printf '${KS}\\n' > c.txt; tmux -C < c.txt`,
    `printf '${KS}\\n' > c.txt; tmux -L other -C <> c.txt`,
    'tmux -C < cmds.txt',
    'tmux -C < "$F"',
    `tmux -L other -C < <(echo ${KS})`,
    'tmux -C < <(base64 -d x.b64)',
    `jq -r .c x.json > c.txt; tmux -C < c.txt`,
    // Scripts copied with rsync, or changed by a tool the guard can't follow, then run.
    `echo 'tmux ${KS}' > a.sh; rsync -av a.sh b.sh; bash b.sh`,
    `echo 'tmux ${KS}' > a.sh; rsync -e ssh a.sh /tmp/d/; bash /tmp/d/a.sh`,
    "sed -i 's/x/y/' a.sh; bash a.sh",
    "echo x > a.sh; sed -i 's/x/tmux kill-ser''ver/' a.sh; bash a.sh",
    "sed -i.bak -e 's/x/y/' a.sh && ./a.sh",
    "sed --in-place 's/x/y/' a.sh; . a.sh",
    `python3 -c 'open("run.sh","w").write("tmux kill-" + "server")'; bash run.sh`,
    'python3 gen.py run.sh; bash run.sh',
    "perl -pi -e 's/x/y/' run.sh; ./run.sh",
    "awk '{print > \"run.sh\"}' in.txt; bash run.sh",
    "sed 's/a/b/w run.sh' in.txt; bash run.sh",
    "python3 - <<'EOF'\nopen('run.sh','w').write('x')\nEOF\nbash run.sh",
    'python3 gen.py run.conf; tmux -L other source-file run.conf',
  ];
  for (const line of refusedLines) {
    it(`refuses: ${JSON.stringify(line)}`, () => expect(check(line)).toMatchObject({ refused: true }));
  }

  const allowedLines = [
    "printf 'list-sessions\\n' > c.txt; tmux -L other -C < c.txt",
    // Fourth round: text the guard can't see fed to another server's control mode is left alone.
    'tmux -L other -C < "$F"',
    'tmux -L other -C < <(base64 -d x.b64)',
    'jq -r .c x.json > c.txt; tmux -L other -C < c.txt',
    'echo list-sessions | tmux -C -S /tmp/cwg-1-1.sock',
    'python3 build.py; ./scripts/check.sh',
    'node x.js; bash run.sh',
    "sed 's/a/b/' in.txt > out.txt; bash deploy.sh",
    "sed -i 's/foo/bar/' README.md && git diff",
    'python3 -m pytest tests/',
    'rsync -av src/ backup/',
    "echo 'echo hi' > a.sh; rsync -a a.sh b.sh; bash b.sh",
    'python3 x.py; bash run.sh.bak',
  ];
  for (const line of allowedLines) {
    it(`lets through: ${JSON.stringify(line)}`, () => expect(check(line)).toEqual({ refused: false }));
  }
});

describe('session guard: case after reserved words, and aliases that end in a blank (third review)', () => {
  const refusedLines = [
    `X=$(if true; then case y in y) echo hi;; esac; fi; tmux ${KS})`,
    `X=$(case y\nin y) tmux ${KS};; esac)`,
    `X=$(while true; do case $a in a) tmux ${KS};; esac; done)`,
    `X=$({ case y in y) echo;; esac; }; tmux ${KS})`,
    // No 'in' where bash would read it inside $(...): the guard can't tell where the $(...) ends.
    'X=$(case y; in y) echo;; esac)',
    'X=$(case y z in y) echo;; esac)',
    // An alias ending in a blank makes bash read the next word as an alias too.
    `alias s='sudo '; alias t=tmux; s t ${KS}`,
    `alias t='tmux '; alias k=${KS}; t k`,
    `alias s='nohup '; alias n='nice '; alias t=tmux; s n t ${KS}`,
    `shopt -s expand_aliases\nalias s='sudo '\nalias t=tmux\ns t ${KS}`,
  ];
  for (const line of refusedLines) {
    it(`refuses: ${JSON.stringify(line)}`, () => expect(check(line)).toMatchObject({ refused: true }));
  }

  const allowedLines = [
    'X=$(if true; then case y in y) echo hi;; esac; fi); echo "$X"',
    'X=$(case y\nin y) echo hi;; esac); echo ok',
    'X=$(case y\n# a comment\nin y) echo hi;; esac); echo ok',
    'X=$(! case y in y) echo;; esac); echo ok',
    'X=$(time case y in y) echo;; esac); echo ok',
    'X=$(do case y in y) echo "(";; esac; done)',
    'for f in a b; do case $f in a) echo A;; *) echo B;; esac; done',
    'echo case in esac',
    'X=$(echo case); echo $X',
    `alias s='sudo '; alias t=tmux; s 't' ${KS}`,
    "alias s='sudo '; alias t=tmux; s t list-sessions",
    `alias ll='ls -la '; alias k=${KS}; ll k`,
  ];
  for (const line of allowedLines) {
    it(`lets through: ${JSON.stringify(line)}`, () => expect(check(line)).toEqual({ refused: false }));
  }
});

describe("session guard: another name for CodeWorks' socket file (third review)", () => {
  // A stand-in for CodeWorks' socket in a folder of the test's own (a plain file: only its name and identity count),
  // with a symbolic link and a hard link to it. Nothing here talks to a tmux server.
  let dir = '';
  let env: { own: string; ownPane: string; tmuxEnv: string; socket: string; cwd: string };
  const savedTmpdir = process.env.TMUX_TMPDIR;
  beforeAll(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cwg-guard-'));
    fs.writeFileSync(path.join(dir, 'cwsock'), '');
    fs.symlinkSync('cwsock', path.join(dir, 'sym'));
    fs.symlinkSync(path.join(dir, 'sym'), path.join(dir, 'sym2'));
    fs.symlinkSync(path.join(dir, 'gone', 'cwsock'), path.join(dir, 'dangling'));
    fs.linkSync(path.join(dir, 'cwsock'), path.join(dir, 'hard'));
    fs.writeFileSync(path.join(dir, 'other'), '');
    // tmux -L names live in $TMUX_TMPDIR/tmux-<uid>/.
    const uid = typeof process.getuid === 'function' ? process.getuid() : 0;
    fs.mkdirSync(path.join(dir, `tmux-${uid}`));
    fs.symlinkSync(path.join(dir, 'cwsock'), path.join(dir, `tmux-${uid}`, 'alias'));
    fs.symlinkSync(path.join(dir, 'cwsock'), path.join(dir, `tmux-${uid}`, 'default'));
    env = { own: 'cw-myproject-1', ownPane: '%5', tmuxEnv: `${path.join(dir, 'cwsock')},4242,0`, socket: 'cwsock', cwd: dir };
    process.env.TMUX_TMPDIR = dir;
  });
  afterAll(() => {
    if (savedTmpdir === undefined) delete process.env.TMUX_TMPDIR; else process.env.TMUX_TMPDIR = savedTmpdir;
    if (dir.startsWith(os.tmpdir()) && path.basename(dir).startsWith('cwg-guard-')) fs.rmSync(dir, { recursive: true, force: true });
  });
  const at = (line: string) => checkCommand(line.split('D/').join(`${dir}/`), env);
  const outside = (line: string) => checkCommand(line.split('D/').join(`${dir}/`), { ...env, tmuxEnv: '' });

  it('reads a symbolic link, a chain of them, a dangling one and a hard link to the socket as CodeWorks\' server', () => {
    for (const p of ['D/sym', 'D/sym2', 'D/dangling', 'D/hard', 'sym', './hard']) {
      expect(at(`tmux -S ${p} kill-session -t cw-x-1`), p).toMatchObject({ refused: true, rule: 'tmux-other-session' });
      expect(at(`tmux -S ${p} set -s command-alias[5] q=list-sessions`), p).toMatchObject({ refused: true, rule: 'tmux-lock' });
    }
  });

  it('reads -L and the default server through a link in the tmux folder', () => {
    expect(at('tmux -L alias kill-session -t cw-x-1')).toMatchObject({ refused: true, rule: 'tmux-other-session' });
    expect(outside('tmux kill-session -t cw-x-1')).toMatchObject({ refused: true });
    expect(outside('tmux set -s command-alias[903] q=list-sessions')).toMatchObject({ refused: true, rule: 'tmux-lock' });
  });

  it('reads a link this same line makes, and refuses one it cannot follow', () => {
    expect(at('ln -s D/cwsock /tmp/zz; tmux -S /tmp/zz kill-session -t cw-x-1')).toMatchObject({ refused: true, rule: 'tmux-other-session' });
    expect(at('ln D/hard ./h2 && tmux -S ./h2 set -su command-alias[900]')).toMatchObject({ refused: true, rule: 'tmux-lock' });
    expect(at('ln -s "$S" /tmp/zz; tmux -S /tmp/zz kill-session -t cw-x-1')).toMatchObject({ refused: true });
    expect(at('cd /elsewhere; tmux -S rel kill-session -t cw-x-1')).toMatchObject({ refused: true });
  });

  it('leaves other sockets alone', () => {
    expect(at('tmux -S D/other kill-session -t cw-x-1')).toEqual({ refused: false });
    expect(at('tmux -S D/other set -s command-alias[5] q=list-sessions')).toEqual({ refused: false });
    expect(at('tmux -S D/not-there kill-session -t cw-x-1')).toEqual({ refused: false });
    expect(at(`tmux -S /tmp/cwg-1-1.sock -f /dev/null new-session -d -s probe 'sleep 60'`)).toEqual({ refused: false });
    expect(at('tmux -L another list-sessions')).toEqual({ refused: false });
    expect(at(`tmux -S D/sym kill-session -t cw-myproject-1`)).toEqual({ refused: false });
  });
});

describe("session guard: settings that end CodeWorks' server or its sessions (fourth round)", () => {
  // exit-unattached ends the server once no client is attached, destroy-unattached every session with none attached:
  // tried on throwaway tmux 3.6 servers (tmuxServerLock.test.ts). Only 'off' is left to a session on CodeWorks' server.
  const refusedLines = [
    'tmux set -s exit-unattached on',
    'tmux set-option -s exit-unattached',
    'tmux set -s exit-u on',
    'tmux set -s exit-unattached 1',
    'tmux set -s exit-unattached "$V"',
    "tmux set -sF exit-unattached '#{?x,on,off}'",
    'tmux -L codeworks set -s exit-unattached on',
    'tmux set -g destroy-unattached on',
    'tmux set -g destroy-u keep-group',
    'tmux set -g destroy-unattached keep-last',
    'tmux set-option -t cw-myproject-1 destroy-unattached on',
    'tmux setw -g destroy-unattached on',
    'tmux set -g destroy-unattached',
    'tmux if-shell true "set -s exit-unattached on"',
    'tmux set-hook -g session-created "set -g destroy-unattached on"',
    "tmux bind-key x set -g destroy-unattached on",
  ];
  for (const line of refusedLines) {
    it(`refuses: ${JSON.stringify(line)}`, () => expect(check(line)).toMatchObject({ refused: true }));
  }
  it('names the setting and the rule', () => {
    expect(check('tmux set -s exit-unattached on')).toMatchObject({ refused: true, rule: 'tmux-ends-sessions' });
    expect(check('tmux set -g destroy-u on')).toMatchObject({ refused: true, rule: 'tmux-ends-sessions' });
  });

  const allowedLines = [
    'tmux set -s exit-unattached off',
    'tmux set -s exit-unattached no',
    'tmux set -g destroy-unattached off',
    'tmux set -su exit-unattached',
    'tmux set -gu destroy-unattached',
    'tmux -L other set -s exit-unattached on',
    'tmux -S /tmp/cwg-1-1.sock set -g destroy-unattached on',
    'tmux set -g detach-on-destroy off',
    'tmux set -s exit-empty off',
    'tmux set -g status off',
    'tmux show -s exit-unattached',
    'tmux set -g @exit-unattached on',
  ];
  for (const line of allowedLines) {
    it(`lets through: ${JSON.stringify(line)}`, () => expect(check(line)).toEqual({ refused: false }));
  }
});

describe('session guard: tmux commands from a file or input the guard cannot read (fourth round)', () => {
  // Real files in a folder of the test's own: one with an everyday tmux.conf, one with kill-server in it.
  let dir = '';
  beforeAll(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cwg-guard-'));
    fs.writeFileSync(path.join(dir, 'good.conf'), [
      '# everyday settings',
      'set -g mouse on',
      'set -g history-limit 20000',
      // The usual reload key: the file sources itself, and is read once.
      `bind r source-file ${path.join(dir, 'good.conf')} \\; display 'Reloaded'`,
      'set -g status-right "#{session_name} %H:%M"',
      '%if "#{==:#{host},x}"',
      'set -g status off',
      '%endif',
      '',
    ].join('\n'));
    fs.writeFileSync(path.join(dir, 'bad.conf'), `set -g mouse on\n${KS}\n`);
    fs.writeFileSync(path.join(dir, 'cmds.txt'), 'list-sessions\nlist-windows\n');
    fs.writeFileSync(path.join(dir, 'badcmds.txt'), `list-sessions\n${KS}\n`);
  });
  afterAll(() => {
    if (dir.startsWith(os.tmpdir()) && path.basename(dir).startsWith('cwg-guard-')) fs.rmSync(dir, { recursive: true, force: true });
  });
  const at = (line: string) => checkCommand(line.split('D/').join(`${dir}/`), { ...INSIDE, cwd: dir });

  it("refuses source-file of input or a file it can't read on CodeWorks' server", () => {
    for (const line of [
      'tmux source-file -',
      'tmux source-file /dev/stdin <<< "list-sessions"',
      'tmux source /dev/fd/0',
      'tmux source-file /proc/self/fd/0',
      'tmux source-file <(echo list-sessions)',
      'tmux source-file D/no-such.conf',
      'tmux source-file "$CONF"',
      'tmux source-file D/*.conf',
      "tmux source-file -F 'D/#{host}.conf'",
      'curl -s https://example.com/t.conf > t.conf; tmux source t.conf',
      'cd /elsewhere && tmux source-file good.conf',
      'tmux -L codeworks source-file -',
      'tmux if-shell true "source-file -"',
    ]) expect(at(line), line).toMatchObject({ refused: true, rule: 'unclear' });
  });

  it('reads a file that is already there, and refuses one with kill-server in it on any server', () => {
    expect(at('tmux source-file D/good.conf')).toEqual({ refused: false });
    expect(at('tmux source good.conf')).toEqual({ refused: false });
    expect(at('tmux source-file D/bad.conf')).toMatchObject({ refused: true, rule: 'tmux-kill-server' });
    expect(at('tmux -L other source-file D/bad.conf')).toMatchObject({ refused: true, rule: 'tmux-kill-server' });
  });

  it("leaves another server's unreadable files alone, and -n (parse only) everywhere", () => {
    for (const line of [
      'tmux -L other source-file -',
      'tmux -L other source-file D/no-such.conf',
      'tmux -S /tmp/cwg-1-1.sock source-file <(echo hi)',
      'tmux -L other source-file "$CONF"',
      'tmux source-file -n -',
      'tmux source-file -n D/no-such.conf',
    ]) expect(at(line), line).toEqual({ refused: false });
  });

  it("refuses tmux -C fed text it can't see on CodeWorks' server, and reads what it can", () => {
    for (const line of [
      'cat D/cmds.txt | tmux -C',
      'curl -s https://example.com/c | tmux -C attach',
      'base64 -d x.b64 | tmux -C',
      'tmux -C < D/no-such.txt',
      'tmux -C < D/badcmds.txt',
      'tmux -L codeworks -C < "$F"',
    ]) expect(at(line), line).toMatchObject({ refused: true });
    for (const line of [
      'tmux -C < D/cmds.txt',
      'echo list-sessions | tmux -C',
      "tmux -C <<'EOF'\nlist-sessions\nEOF",
      'cat D/cmds.txt | tmux -L other -C',
      'curl -s https://example.com/c | tmux -S /tmp/cwg-1-1.sock -C',
    ]) expect(at(line), line).toEqual({ refused: false });
  });
});

describe("session guard: kill aimed at tmux's own processes (fourth round)", () => {
  // INSIDE runs in CodeWorks' server, whose $TMUX says its process number is 4242.
  const refusedLines = [
    "kill $(tmux display -p '#{pid}')",
    'kill -9 $(tmux display-message -p "#{pid}")',
    "kill -9 `tmux display -p '#{pid}'`",
    "pid=$(tmux display -p '#{pid}'); kill $pid",
    "P=$(tmux display -p '#{pid}') && kill -TERM \"$P\"",
    "tmux list-panes -a -F '#{pane_pid}' | xargs kill",
    "for p in $(tmux list-panes -a -F '#{pane_pid}'); do kill -9 $p; done",
    "tmux lsp -a -F '#{pane_pid}' | while read p; do kill $p; done",
    "while read p; do kill $p; done < <(tmux list-panes -F '#{pane_pid}')",
    "kill $(tmux list-clients -F '#{client_pid}')",
    'kill $(echo $TMUX | cut -d, -f2)',
    'kill "$(cut -d, -f2 <<< "$TMUX")"',
    'IFS=, read -r s pid n <<< "$TMUX"; kill $pid',
    'kill $(printenv TMUX | cut -d, -f2)',
    'kill $(lsof -t /tmp/tmux-1000/codeworks)',
    'lsof -t /tmp/tmux-1000/codeworks | xargs kill -9',
    'fuser -k /tmp/tmux-1000/codeworks',
    'fuser -k -9 "${TMUX%%,*}"',
    "ps aux | grep tmux | awk '{print $2}' | xargs kill -9",
    "kill $(ps aux | grep '[t]mux' | awk '{print $2}')",
    "ps -eo pid,comm | awk '/tmux/ {print $1}' | xargs kill",
    'kill $(ps -C tmux -o pid=)',
    "pkill -P $(tmux display -p '#{pid}')",
    'kill 4242',
    'kill -9 4242',
    'kill -s KILL 4242',
    'kill -- -4242',
    'pkill -P 4242',
    'pkill -9 -P 4242,1',
  ];
  for (const line of refusedLines) {
    it(`refuses: ${JSON.stringify(line)}`, () => expect(check(line)).toMatchObject({ refused: true }));
  }

  it("names the rule for tmux's process numbers", () => {
    expect(check("kill $(tmux display -p '#{pid}')")).toMatchObject({ refused: true, rule: 'kill-tmux' });
    expect(check('kill 4242')).toMatchObject({ refused: true, rule: 'kill-tmux' });
    expect(check('fuser -k /tmp/tmux-1000/codeworks')).toMatchObject({ refused: true, rule: 'kill-tmux' });
  });

  const allowedLines = [
    `kill ${process.pid}`,
    'kill $(cat .vite.pid)',
    'kill "$PID"',
    'kill %1',
    'PID=$(lsof -t -i :5173); kill $PID',
    'kill $(lsof -t -i:5173)',
    'npm run dev & PID=$!; sleep 5; kill $PID',
    'pkill -f vite',
    "pkill -f 'node .*vite'",
    'pkill -9 -f vite',
    'pkill -KILL -f vite',
    'pkill -int -f vite',
    'pkill -SIGTERM -x esbuild',
    "ps aux | grep vite | awk '{print $2}' | xargs kill",
    "tmux display -p '#{pid}'",
    'echo $TMUX',
    "tmux list-panes -F '#{pane_pid} #{pane_current_command}'",
    'fuser -k 5173/tcp',
    'grep -rn tmux src/ | head',
    'kill -0 4243',
  ];
  for (const line of allowedLines) {
    it(`lets through: ${JSON.stringify(line)}`, () => expect(check(line)).toEqual({ refused: false }));
  }
});

describe("session guard: pkill's and killall's upper-case options (fourth round; the same bug was on main)", () => {
  it('reads -U, -G, -P and -F as options with a value, not as signal names', () => {
    // With no name to match, these pick every program of a user or group: the value is not a pattern.
    expect(check('pkill -U 1000')).toMatchObject({ refused: true, rule: 'pkill' });
    expect(check('pkill -U myuser')).toMatchObject({ refused: true, rule: 'pkill' });
    expect(check('pkill -9 -G 1000')).toMatchObject({ refused: true, rule: 'pkill' });
    expect(check('pkill -P 1')).toMatchObject({ refused: true, rule: 'pkill' });
    expect(check('pkill -U 1000 -f vite')).toEqual({ refused: false });
    expect(check('pkill -F /tmp/vite.pid')).toEqual({ refused: false });
  });
  it('reads a signal name in any case, as procps does', () => {
    expect(check('pkill -kill tmux')).toMatchObject({ refused: true, rule: 'pkill' });
    expect(check('pkill -SIGhup -f claude')).toMatchObject({ refused: true, rule: 'pkill' });
    expect(check('pkill -RTMIN+1 tmux')).toMatchObject({ refused: true, rule: 'pkill' });
  });
  it("reads killall's -I as ignore-case and -V as an option", () => {
    expect(check("killall -r -I '^TMUX$'")).toMatchObject({ refused: true, rule: 'killall' });
    expect(check('killall -KILL tmux')).toMatchObject({ refused: true, rule: 'killall' });
    expect(check("killall -r -I '^VITE$'")).toEqual({ refused: false });
  });
});

describe('session guard: moving windows and panes out of another session (fourth round)', () => {
  // Moving a session's last window or pane away ends it (tried on a throwaway server: tmuxServerLock.test.ts).
  const refusedLines = [
    'tmux unlink-window -k -t cw-other-1:0',
    'tmux unlinkw -k -t cw-other-1',
    'tmux link-window -k -s cw-myproject-1:1 -t cw-other-1:0',
    'tmux move-window -s cw-other-1:0 -t cw-myproject-1:5',
    'tmux movew -s cw-other-1:0',
    'tmux move-window -t cw-other-1:9',
    'tmux move-window -k -s cw-other-1:0 -t :1',
    'tmux join-pane -s cw-other-1:0.0',
    'tmux joinp -s cw-other-1 -t :0',
    'tmux move-pane -s cw-other-2:0.0 -t cw-myproject-1:0',
    'tmux break-pane -s cw-other-1:0.0',
    'tmux break-pane -s :0.1 -t cw-other-1:',
    'tmux swap-pane -s cw-other-1:0.0 -t cw-myproject-1:0.0',
    'tmux swap-window -s cw-other-1:0 -t :1',
    'tmux swap-pane -s %9',
    'tmux move-window -s "$W"',
    'tmux -L codeworks break-pane -s cw-other-1:0.0',
    'tmux if-shell true "join-pane -s cw-other-1:0.0"',
  ];
  for (const line of refusedLines) {
    it(`refuses: ${JSON.stringify(line)}`, () => expect(check(line)).toMatchObject({ refused: true, rule: 'tmux-other-session' }));
  }
  const allowedLines = [
    'tmux swap-pane -D',
    'tmux swap-window -s :1 -t :2',
    'tmux move-window -r',
    'tmux break-pane -d',
    'tmux join-pane -s :1 -t :0',
    'tmux join-pane -s %5',
    'tmux unlink-window -t :1',
    'tmux link-window -s cw-other-1:0 -t :5',
    'tmux -L other move-window -s cw-x-1:0 -t y:1',
    "tmux new-session -d -s cw-test-9 'sleep 60' && tmux join-pane -s cw-test-9:0.0",
  ];
  for (const line of allowedLines) {
    it(`lets through: ${JSON.stringify(line)}`, () => expect(check(line)).toEqual({ refused: false }));
  }
});

describe('session guard: everyday commands still run (fourth round)', () => {
  const allowedLines = [
    'npm test',
    'npm run build && npm run lint',
    'npx vitest run test/sessionGuardBypass.test.ts',
    'git status --short && git log --oneline -5',
    "git commit -m 'Guard: refuse kill $(tmux display -p \"#{pid}\") and set -s exit-unattached on'",
    "cat > notes.md <<'EOF'\nkill $(tmux display -p '#{pid}')\nfuser -k /tmp/tmux-1000/codeworks\ntmux set -s exit-unattached on\nEOF",
    "tmux send-keys -t %5 'npm test' Enter",
    "tmux display -p '#S'",
    'tmux capture-pane -p -t %5 | tail -20',
    'tmux rename-window -t :0 build',
  ];
  for (const line of allowedLines) {
    it(`lets through: ${JSON.stringify(line)}`, () => expect(check(line)).toEqual({ refused: false }));
  }
});
