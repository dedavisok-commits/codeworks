// @ts-check
/**
 * The one Bash command reader CodeWorks has: it splits a command line into simple
 * commands and words the way a shell would (quotes, backslashes, ';' '&&' '||' '|' chains, newlines and line
 * continuations, $(...) and `...`, <(...), here-documents and here-strings, shell functions), plus a few small helpers
 * for reading the words. The session guard (session-guard.mjs) reads every command with it; any other guard or bridge
 * part that needs to read a command uses it too and never writes its own.
 *
 * Plain JavaScript with no imports, so it runs wherever a guard's copy runs (guard/install.ts copies it beside each
 * guard that imports it) and inside the bridge mod, which imports nothing from outside its own folder:
 * scripts/sync-guard-kit.ts writes the mod's copy (mods/codeworks-bridge/hooks/kit/bashWords.mjs), and
 * server/test/guardKit.test.ts fails when that copy differs from this file. Edit this file only, then run the script.
 */

/** How deeply (...), $(...) and `...` may nest inside one piece of text before the guard stops reading (and refuses). */
export const MAX_NEST = 64;

/** Stands in a word where the command puts text the guard can't know: the output of $(...) or `...`, or what xargs adds. */
export const MARK = '\u0000';

/**
 * @typedef {{ text: string, subs: Cmd[][], lit: boolean, quoted?: boolean, proc?: boolean, bpos?: number[] }} Word
 *   text: the word with quotes and backslashes taken away (MARK where a $(...) or `...` goes); subs: the commands
 *   inside each $(...) or `...` of it (also those inside ${...} and $((...))); lit: whether it has any text of its own
 *   besides those; quoted: whether any of it was quoted ('...', "...", $'...' or a backslash), so a variable in it may
 *   not be split into several words; proc: whether it holds a <(...) or >(...), which the shell replaces with a file
 *   name to read what the commands inside write (or write what they read); bpos: where in text an unquoted '{', ','
 *   or '}' sits, the ones the shell's brace expansion reads ('{kill-server,}' is two words; '"{a,b}"' is one).
 * @typedef {{ op: string, target: Word }} Redirect
 *   A redirection to or from a file: its operator ('>', '>>', '<', '&>', '>|', '<>', '>&' ...) and the file's word.
 * @typedef {{ words: Word[], heredocs: string[], herestrings: string[], pipe: number, pipeIndex: number, subs?: Cmd[][], redirs?: Redirect[] }} Cmd
 *   One simple command. heredocs: the text of each <<EOF ... EOF fed to it (as written: what the shell puts in for
 *   $NAME is not filled in); herestrings: each <<< word. subs: the commands that run while the shell sets this command
 *   up but that are not in its words: each $(...) and `...` of a file name after > or <, of a <<< word, and of the body
 *   of a here-document whose end word is not quoted (<<EOF runs them, <<'EOF' does not). redirs: its file redirections.
 */

/** Thrown when the guard can't finish reading a command (too long, too deep, too slow): the command is refused. */
export class Unclear extends Error {
  /** @param {string} rule @param {string} reason */
  constructor(rule, reason) { super(reason); this.rule = rule; this.reason = reason; }
}

export const TOO_DEEP = `This command nests commands inside commands too deeply for the guard to follow ((...), $(...), sh -c inside eval and so on), so it can't tell what it would run.`;

// ---- reading a command line the way the shell splits it ----------------------------------------------------------

export class Parser {
  /** @param {string} src @param {number} [nest] how deep the text this parser reads already sits */
  constructor(src, nest = 0) {
    this.s = src; this.i = 0; this.pipe = 0; this.nest = nest;
    /** Shell functions the text defines (name() { ...; }). @type {Set<string>} */
    this.funcs = new Set();
  }

  /** @returns {Word} */
  static word() { return { text: '', subs: [], lit: false, quoted: false }; }

  /**
   * Read commands until the end, or until a ')' that closes what the caller opened (when stop is ')').
   * @param {string | null} stop
   * @returns {Cmd[]}
   */
  list(stop) {
    if (++this.nest > MAX_NEST) throw new Unclear('unclear', TOO_DEEP);
    try { return this.readList(stop); } finally { this.nest--; }
  }

  /** @param {string | null} stop @returns {Cmd[]} */
  readList(stop) {
    const s = this.s;
    /** @type {Cmd[]} */ const cmds = [];
    /** @type {Cmd} */ let cur = this.cmd(0);
    /** @type {Word | null} */ let word = null;
    /** @type {null | 'file' | 'heredoc' | 'heredoc-' | 'herestring'} */ let redirect = null;
    /** The operator of a file redirection being read ('>', '>>', '<' ...). */ let redirOp = '';
    /** @type {Array<{ delim: string, strip: boolean, quoted: boolean, cmd: Cmd }>} */ let heredocs = [];
    /**
     * Each open 'case ... in ... esac': 'pattern' while its patterns are read (up to their ')', which closes nothing),
     * 'body' while the commands of one pattern are read (up to ';;', ';&' or ';;&').
     * @type {Array<'pattern' | 'body'>}
     */
    const cases = [];
    /**
     * Where a 'case' that has not reached its 'in' yet is: 1 after 'case' (its word comes next), 2 after that word ('in'
     * comes next, also after newlines). bash reads 'case' as the start of one wherever a command starts, also after
     * 'then', 'do', 'else', 'elif', 'if', 'while', 'until', '{', '!' or 'time' ('if x; then case $y in a) ...').
     */
    let caseWait = 0;
    const ensure = () => (word ??= Parser.word());
    const endWord = () => {
      if (!word) return;
      let caseOpens = false;
      // The end word of a here-document is never expanded, so a $(...) in it does not run.
      if (redirect === 'heredoc' || redirect === 'heredoc-') heredocs.push({ delim: word.text, strip: redirect === 'heredoc-', quoted: !!word.quoted, cmd: cur });
      else if (redirect === 'herestring') { cur.herestrings.push(word.text); (cur.subs ??= []).push(...word.subs); }
      else if (redirect === 'file') {
        // A file name after > or < is not part of the command, but a $(...) in it runs.
        (cur.redirs ??= []).push({ op: redirOp, target: word });
        (cur.subs ??= []).push(...word.subs);
      } else {
        const atStart = cur.words.every((w) => !w.quoted && CASE_LEAD.has(w.text));
        cur.words.push(word);
        if (caseWait === 2) {
          // 'case WORD in': anything else there is not bash, and inside $(...) the guard could no longer tell where it ends.
          if (!word.quoted && word.text === 'in') caseOpens = true;
          else if (stop) throw new Unclear('unclear', CASE_UNCLEAR);
          caseWait = 0;
        } else if (caseWait === 1) caseWait = 2;
        else if (!word.quoted && atStart && word.text === 'esac' && cases.length) cases.pop();
        else if (!word.quoted && atStart && word.text === 'case') caseWait = 1;
      }
      redirect = null;
      word = null;
      // 'case WORD in': its patterns follow, each ended by a ')' that is not the end of a $(...) around it.
      if (caseOpens) { cases.push('pattern'); endCmd(false); }
    };
    /** @param {boolean} piped */
    const endCmd = (piped) => {
      endWord();
      // Only newlines may come between a case's word and its 'in'; anything else ends what the guard can follow.
      if (caseWait && stop) throw new Unclear('unclear', CASE_UNCLEAR);
      caseWait = 0;
      // A command with only a redirection still runs the $(...) in its file name ('> "$(cmd)"').
      if (cur.words.length || cur.herestrings.length || cur.subs?.length || heredocs.some((h) => h.cmd === cur)) cmds.push(cur);
      if (piped) cur = this.cmd(cur.pipeIndex + 1);
      else { this.pipe++; cur = this.cmd(0); }
    };
    while (this.i < s.length) {
      const c = s[this.i];
      const n = s[this.i + 1] ?? '';
      if (c === '\\') {
        if (n === '\n') { this.i += 2; continue; }
        const w = ensure(); w.text += n; w.lit = true; w.quoted = true; this.i += 2; continue;
      }
      if (c === "'") {
        const end = s.indexOf("'", this.i + 1);
        const stopAt = end < 0 ? s.length : end;
        const w = ensure(); w.text += s.slice(this.i + 1, stopAt); w.lit = true; w.quoted = true;
        this.i = stopAt + 1; continue;
      }
      if (c === '"') { this.i++; const w = ensure(); w.quoted = true; this.double(w); continue; }
      if (c === '`') { this.backtick(ensure()); continue; }
      if (c === '$') { this.dollar(ensure()); continue; }
      if (c === ' ' || c === '\t' || c === '\r') { endWord(); this.i++; continue; }
      if (c === '\n') {
        // 'case WORD' then 'in' on a later line: still one case.
        endWord();
        const keep = caseWait === 2 ? 2 : 0;
        if (keep) caseWait = 0;
        endCmd(false); this.i++;
        caseWait = keep;
        for (const h of heredocs) this.addHeredoc(h);
        heredocs = [];
        continue;
      }
      if (c === '#' && !word) { while (this.i < s.length && s[this.i] !== '\n') this.i++; continue; }
      // '}' ends a '${ cmd; }' where a command could start (like the '}' of '{ ...; }').
      if (c === '}' && stop === '}' && !word && !cur.words.length) { endCmd(false); return cmds; }
      if (cases.length && cases[cases.length - 1] === 'pattern') {
        // A case's patterns: '(' may start one, '|' separates them and ')' ends them. The shell expands them (a $(...)
        // in one runs), so what runs in them is kept with the command; the patterns themselves are not commands.
        if (c === '(' && !word && !cur.words.length) { this.i++; continue; }
        if (c === '|') { endWord(); this.i++; continue; }
        if (c === ')') {
          endWord();
          for (const pw of cur.words) (cur.subs ??= []).push(...pw.subs);
          cur.words = [];
          cases[cases.length - 1] = 'body';
          this.i++; continue;
        }
      }
      if (c === ';') {
        endCmd(false);
        // ';;', ';&' and ';;&' end one pattern's commands in a case; the next pattern follows.
        const ends = n === ';' || n === '&';
        if (ends && cases.length) cases[cases.length - 1] = 'pattern';
        this.i += ends ? (n === ';' && s[this.i + 2] === '&' ? 3 : 2) : 1;
        continue;
      }
      if (c === '&') {
        if (n === '&') { endCmd(false); this.i += 2; continue; }
        if (n === '>') { endWord(); redirect = 'file'; redirOp = s[this.i + 2] === '>' ? '&>>' : '&>'; this.i += s[this.i + 2] === '>' ? 3 : 2; continue; }
        endCmd(false); this.i++; continue;
      }
      if (c === '|') {
        if (n === '|') { endCmd(false); this.i += 2; continue; }
        endCmd(true); this.i += n === '&' ? 2 : 1; continue;
      }
      if (c === '(') {
        // name() or name starts a shell function: remember its name, the body that follows is read as usual.
        let j = this.i + 1;
        while (s[j] === ' ' || s[j] === '\t') j++;
        const wd = /** @type {Word | null} */ (word);
        const fname = wd ? (cur.words.length === 0 ? wd.text : '') : (cur.words.length === 1 ? cur.words[0].text : '');
        if (s[j] === ')' && fname && !fname.includes('=') && !fname.includes(MARK)) {
          this.funcs.add(fname);
          word = null; cur.words = [];
          this.i = j + 1; continue;
        }
        endCmd(false); this.i++;
        const inner = this.list(')');
        if (s[this.i] === ')') this.i++;
        cmds.push(...inner);
        continue;
      }
      if (c === ')') {
        if (stop === ')') { if (caseWait) throw new Unclear('unclear', CASE_UNCLEAR); endCmd(false); return cmds; }
        endCmd(false); this.i++; continue;
      }
      if (c === '<' || c === '>') {
        if (n === '(') {
          // <(...) and >(...): the commands inside run too.
          this.i += 2;
          const inner = this.list(')');
          if (s[this.i] === ')') this.i++;
          const w = ensure(); w.subs.push(inner); w.text += MARK; w.proc = true;
          continue;
        }
        // A number right before it is the stream number (2>&1), not a word of the command.
        const wd = /** @type {Word | null} */ (word);
        if (wd && wd.lit && !wd.subs.length && /^\d+$/.test(wd.text)) word = null;
        else endWord();
        if (c === '<' && n === '<' && s[this.i + 2] === '<') { redirect = 'herestring'; this.i += 3; }
        else if (c === '<' && n === '<' && s[this.i + 2] === '-') { redirect = 'heredoc-'; this.i += 3; }
        else if (c === '<' && n === '<') { redirect = 'heredoc'; this.i += 2; }
        else { redirect = 'file'; redirOp = n === '>' || n === '&' || n === '|' ? c + n : c; this.i += n === '>' || n === '&' || n === '|' ? 2 : 1; }
        continue;
      }
      const w = ensure();
      if (c === '{' || c === ',' || c === '}') (w.bpos ??= []).push(w.text.length);
      w.text += c; w.lit = true; this.i++;
    }
    endCmd(false);
    for (const h of heredocs) this.addHeredoc(h);
    return cmds;
  }

  /** @param {number} pipeIndex @returns {Cmd} */
  cmd(pipeIndex) { return { words: [], heredocs: [], herestrings: [], pipe: this.pipe, pipeIndex, subs: [], redirs: [] }; }

  /**
   * A here-document's body, kept as written, and when its end word was not quoted (<<EOF, not <<'EOF' or <<\EOF), the
   * commands its $(...) and `...` run, which the shell runs while it reads the body, whatever the command does with it
   * ('cat >> notes.md <<EOF' with a backticked command in the text runs that command).
   * @param {{ delim: string, strip: boolean, quoted: boolean, cmd: Cmd }} h
   */
  addHeredoc(h) {
    const body = this.heredocBody(h.delim, h.strip);
    h.cmd.heredocs.push(body);
    if (h.quoted) return;
    const p = new Parser(body, this.nest);
    const w = p.expandAll();
    for (const f of p.funcs) this.funcs.add(f);
    (h.cmd.subs ??= []).push(...w.subs);
  }

  /**
   * Read all of this parser's text the way the shell reads a here-document body or the inside of $((...)): only
   * backslash before $, ` and \, $(...), `...`, ${...} and $((...)) mean anything; quotes are plain letters.
   * @returns {Word}
   */
  expandAll() {
    const s = this.s;
    const w = Parser.word();
    while (this.i < s.length) {
      const c = s[this.i];
      if (c === '\\') {
        const n = s[this.i + 1] ?? '';
        if ('$`\\'.includes(n) && n) { w.text += n; this.i += 2; } else if (n === '\n') this.i += 2; else { w.text += c; this.i++; }
        continue;
      }
      if (c === '`') { this.backtick(w); continue; }
      if (c === '$') { this.dollar(w, true); continue; }
      w.text += c; this.i++;
    }
    w.lit = true;
    return w;
  }

  /** Inside "...": backslash escapes, $(...) and `...` still work. @param {Word} w */
  double(w) {
    const s = this.s;
    while (this.i < s.length && s[this.i] !== '"') {
      const c = s[this.i];
      if (c === '\\') {
        const n = s[this.i + 1] ?? '';
        if (n === '\n') this.i += 2;
        else if ('$`"\\'.includes(n)) { w.text += n; w.lit = true; this.i += 2; }
        else { w.text += c; w.lit = true; this.i++; }
        continue;
      }
      if (c === '`') { this.backtick(w); continue; }
      if (c === '$') { this.dollar(w, true); continue; }
      w.text += c; w.lit = true; this.i++;
    }
    this.i++;
  }

  /** `...`: the old way of writing $(...). @param {Word} w */
  backtick(w) {
    const s = this.s;
    let j = this.i + 1, inner = '';
    while (j < s.length && s[j] !== '`') {
      if (s[j] === '\\' && (s[j + 1] === '`' || s[j + 1] === '\\' || s[j + 1] === '$')) { inner += s[j + 1]; j += 2; continue; }
      inner += s[j]; j++;
    }
    this.i = j + 1;
    const p = new Parser(inner, this.nest);
    w.subs.push(p.list(null));
    for (const f of p.funcs) this.funcs.add(f);
    w.text += MARK;
  }

  /**
   * $(...), $((...)), ${...}, $'...', or a plain $NAME (kept as text, expanded later when it is known). inDouble: inside
   * "..." or a here-document body, where $'...' and $"..." are not quotes (the shell keeps the $ and the quote as letters).
   * @param {Word} w @param {boolean} [inDouble]
   */
  dollar(w, inDouble = false) {
    const s = this.s;
    const n = s[this.i + 1] ?? '';
    if (n === '(' && s[this.i + 2] === '(') {
      // Arithmetic: its text is kept, and what it holds is also read as commands: a $(...) or `...` in it runs, and
      // the shell takes '$((cmd) )' for a command, so reading it both ways misses neither.
      let depth = 0, j = this.i + 1;
      for (; j < s.length; j++) { if (s[j] === '(') depth++; else if (s[j] === ')' && --depth === 0) break; }
      const inner = s.slice(this.i + 2, j);
      const p = new Parser(inner, this.nest);
      w.subs.push(p.list(null));
      for (const f of p.funcs) this.funcs.add(f);
      w.text += s.slice(this.i, j + 1); w.lit = true; this.i = j + 1; return;
    }
    if (n === '(') {
      this.i += 2;
      w.subs.push(this.list(')'));
      w.text += MARK;
      if (s[this.i] === ')') this.i++;
      return;
    }
    if (n === '{') { this.brace(w); return; }
    if (inDouble && (n === "'" || n === '"')) { w.text += '$'; w.lit = true; this.i++; return; }
    if (n === "'") {
      // $'...': backslash codes such as \x74 or \164 stand for letters.
      w.quoted = true;
      let j = this.i + 2, out = '';
      while (j < s.length && s[j] !== "'") {
        if (s[j] === '\\') {
          const r = s.slice(j + 1, j + 6);
          let m;
          if ((m = /^x([0-9a-fA-F]{1,2})/.exec(r))) { out += String.fromCharCode(parseInt(m[1], 16)); j += 1 + m[0].length; continue; }
          if ((m = /^u([0-9a-fA-F]{1,4})/.exec(r))) { out += String.fromCharCode(parseInt(m[1], 16)); j += 1 + m[0].length; continue; }
          if ((m = /^([0-7]{1,3})/.exec(r))) { out += String.fromCharCode(parseInt(m[1], 8)); j += 1 + m[0].length; continue; }
          const map = /** @type {Record<string, string>} */ ({ n: '\n', t: '\t', r: '\r', e: '\x1b', a: '\x07', b: '\b', f: '\f', v: '\v' });
          out += map[r[0]] ?? r[0] ?? ''; j += 2; continue;
        }
        out += s[j]; j++;
      }
      w.text += out; w.lit = true; this.i = j + 1; return;
    }
    if (n === '"') { this.i += 2; w.quoted = true; this.double(w); return; }
    w.text += '$'; w.lit = true; this.i++;
  }

  /**
   * ${...}, with this.i on its '$'. Its text is kept as written (so it counts as unknown), and the commands inside it
   * run: a $(...) or `...` in it ('${X:-$(cmd)}'), and bash 5.3's '${ cmd; }' and '${| cmd; }', which run commands in
   * the shell itself. Inside it quotes pair up the way bash pairs them, also within "...", so a '}' in quotes doesn't end it.
   * @param {Word} w
   */
  brace(w) {
    const s = this.s;
    const start = this.i;
    this.i += 2;
    const first = s[this.i] ?? '';
    if (first === ' ' || first === '\t' || first === '\n' || first === '|') {
      if (first === '|') this.i++;
      w.subs.push(this.list('}'));
      if (s[this.i] === '}') this.i++;
      w.text += MARK; return;
    }
    const tmp = Parser.word();
    while (this.i < s.length && s[this.i] !== '}') {
      const c = s[this.i];
      if (c === '\\') { this.i += 2; continue; }
      if (c === "'") { const end = s.indexOf("'", this.i + 1); this.i = end < 0 ? s.length : end + 1; continue; }
      if (c === '"') { this.i++; this.double(tmp); continue; }
      if (c === '`') { this.backtick(tmp); continue; }
      if (c === '$') { this.dollar(tmp); continue; }
      this.i++;
    }
    const stopAt = Math.min(this.i, s.length - 1);
    w.subs.push(...tmp.subs);
    w.text += s.slice(start, stopAt + 1); w.lit = true; this.i = stopAt + 1;
  }

  /** The lines after a <<EOF up to the line that says EOF. @param {string} delim @param {boolean} strip */
  heredocBody(delim, strip) {
    const s = this.s;
    const lines = [];
    while (this.i < s.length) {
      let end = s.indexOf('\n', this.i);
      if (end < 0) end = s.length;
      let line = s.slice(this.i, end);
      this.i = end + 1;
      if (strip) { let k = 0; while (line[k] === '\t') k++; line = line.slice(k); }
      if (line === delim) break;
      lines.push(line);
    }
    return lines.join('\n');
  }
}

/** @param {string} src @returns {Cmd[]} */
export function parse(src) { return new Parser(src).list(null); }

// ---- small helpers for reading the words ------------------------------------------------------------------------

/** @param {string} c */
export const nameStart = (c) => (c >= 'A' && c <= 'Z') || (c >= 'a' && c <= 'z') || c === '_';
/** @param {string} c */
export const nameChar = (c) => nameStart(c) || (c >= '0' && c <= '9');

/**
 * A shell variable assignment (NAME=value, NAME+=value, NAME[i]=value): its name and value, else null.
 * @param {string} w @returns {{ name: string, value: string } | null}
 */
export function assignment(w) {
  if (!nameStart(w[0] ?? '')) return null;
  let i = 1;
  while (i < w.length && nameChar(w[i])) i++;
  const name = w.slice(0, i);
  if (w[i] === '[') { const close = w.indexOf(']', i); if (close < 0) return null; i = close + 1; }
  if (w[i] === '+') i++;
  return w[i] === '=' ? { name, value: w.slice(i + 1) } : null;
}
/** @param {string} w */
export const isAssign = (w) => assignment(w) !== null;

/** The words after which bash still reads 'case' (and 'esac') as the start of a command. */
const CASE_LEAD = new Set(['then', 'do', 'else', 'elif', 'if', 'while', 'until', '{', '!', 'time']);

const CASE_UNCLEAR = "This command has a 'case' whose 'in' the guard can't find where bash would read it, inside $(...), so it can't tell where the $(...) ends or what it runs.";

/** Words that start a command line without being the program. */
export const KEYWORDS = new Set(['if', 'then', 'else', 'elif', 'fi', 'do', 'done', 'while', 'until', '!', '{', '}', 'coproc', 'esac', 'in']);

/** /usr/bin/tmux and tmux are the same program. @param {string} w */
export const base = (w) => {
  let end = w.length;
  while (end > 0 && w[end - 1] === '/') end--;
  const trimmed = w.slice(0, end);
  return trimmed.slice(trimmed.lastIndexOf('/') + 1) || w;
};

/**
 * Whether a word holds text the guard can't know before the command runs: the output of $(...) or `...` (MARK), or a
 * variable it doesn't know ($NAME, ${...}, $1, $@ ...).
 * @param {string} t
 */
export function opaque(t) {
  if (t.includes(MARK)) return true;
  for (let i = t.indexOf('$'); i >= 0 && i < t.length - 1; i = t.indexOf('$', i + 1)) {
    const n = t[i + 1];
    if (nameChar(n) || '{@*#?!$-'.includes(n)) return true;
  }
  return false;
}

/**
 * Skip a program's options and return where its first ordinary argument is.
 * @param {string[]} a the words after the program name
 * @param {string} withArg the one-letter options that take a value
 * @param {string[]} [longWithArg] the --long options that take a value (when written without '=')
 */
export function skipOptions(a, withArg, longWithArg = []) {
  let i = 0;
  while (i < a.length) {
    const w = a[i];
    if (w === '--') return i + 1;
    if (w.startsWith('--')) { i += !w.includes('=') && longWithArg.includes(w) ? 2 : 1; continue; }
    if (!w.startsWith('-') || w === '-') return i;
    let j = 1;
    for (; j < w.length; j++) if (withArg.includes(w[j])) break;
    i += j < w.length && j === w.length - 1 ? 2 : 1;
  }
  return i;
}

/** The one-letter options in a list of words, as one string ("-lc -x" gives "lcx"). @param {string[]} a */
export const shortFlags = (a) => a.filter((w) => /^-[A-Za-z]/.test(w) && !w.startsWith('--')).map((w) => w.slice(1)).join('');
