import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import dns from 'node:dns/promises';
import { execFile } from 'node:child_process';
import http from 'node:http';
import https from 'node:https';
import { validatePort } from './previewProxy.js';
import { normalizeIp } from './browserProxy.js';
import { boxName } from '../lib/owner.js';
import { ownCopyAt } from '../features/own-copies/record.js';

/**
 * What this server serves, described so the owner doesn't have to remember port numbers: Apache sites (from the enabled
 * vhost configs: name, folder, http/https) and dev servers (the program and project folder behind each listening
 * port). Used by the Preview port list, the Browser window's "Project pages" menu and site list, and the Design board's
 * Import dialog. All of it is read from the box (`ss`, /proc and Apache's config, plus the system's name lookup of
 * Apache's ServerNames to see which point here): CodeWorks never sends anything to a listening program on its own; the
 * only requests are the pages the owner opens, and only the Preview window he last opened a page in reopens it by itself
 * when shown again, only on a web server CodeWorks recognises (WebPort.listedAs 'recognised') while the very same socket
 * still holds that port, never on an Apache site or a port listed only because he named it (WebPort.socket).
 */

export interface VHost { port: number; ssl: boolean; serverName?: string; aliases: string[]; docRoot?: string; dirAliases: Array<{ urlPath: string; dir: string }>; file: string; errorLog?: string }
export interface PortInfo {
  port: number; kind: 'apache' | 'dev' | 'codeworks' | 'other'; label: string; auto: string; detail: string; project?: string; cwd?: string; url?: string; local?: boolean;
  /** reachable at 127.0.0.1 (what the Preview proxy connects to) */ loopback?: boolean;
  /** what it is, without its project or the owner's name for it: "Vite dev server", "web app (uvicorn)", "Apache site" */ what?: string;
  /** the folder of its project (project is its name) */ projectPath?: string;
  /** the program listening, when `ss` shows it (the owner's own; Apache's are root's) */ pid?: number;
  /** the user id that program runs as (from /proc/<pid>) */ uid?: number;
}
export interface PageLink { title: string; url: string; detail: string }

/**
 * A port the Preview window lists (webPorts): an Apache site, a web server CodeWorks recognises from its program, or a
 * port the owner named. title: "8000 · shop · web app (uvicorn)"; detail says how it was found, in plain words.
 */
export interface WebPort {
  port: number; kind: PortInfo['kind']; title: string; what: string; detail: string; url: string;
  project?: string; projectPath?: string; /** in the session's own project */ own?: boolean;
  /**
   * Why the port is listed: 'apache', an Apache site on it (from Apache's config); 'recognised', a web server CodeWorks
   * recognises from its command line (whyNotListed finds nothing against it); 'named', only because the owner named the port
   * (✎ Name), whatever runs it. A recognised web server whose port he named is 'recognised'. The Preview window treats a
   * port Claude mentioned that is listed only as 'named' like one it doesn't list: CodeWorks doesn't know what runs there
   * (it may be a one-time sign-in page), so picking it only puts Claude's address in the boxes. And it reopens a page by
   * itself only on a 'recognised' port: what holds an Apache site's port or a named one may pass requests on (ProxyPass,
   * an ssh tunnel, socat) to a program that changed while its socket stayed.
   */
  listedAs: 'apache' | 'recognised' | 'named';
  /**
   * listedAs 'named' only: why the port wouldn't be listed had the owner not named it, in plain words, as `others` says it
   * ("CodeWorks doesn't recognise its program as a web server").
   */
  notListed?: string;
  /**
   * The listening socket(s) on the port that a request to 127.0.0.1 reaches: this boot's id and their inodes, from
   * `ss -e` ("<boot id>:<inode>[,<inode>…]"). The same value later means the very same listener still holds the port (a
   * program that restarts, or another program on that port, has a new socket). It is what receives a request, not
   * necessarily what answers it: an Apache site that passes requests on to a program (ProxyPass, which parseApache
   * ignores), or an ssh tunnel or socat on a port the owner named, keeps its socket while that program changes. The Preview
   * window reopens a page it showed by itself only on the same socket of a recognised web server (listedAs 'recognised'),
   * never on an Apache site or a named port. None when `ss` gives no inode for one of them.
   */
  socket?: string;
}
/**
 * A listening port the Preview window doesn't list (a program CodeWorks doesn't recognise as a web server, another
 * user's program...), named only so a port Claude mentions can be: "53682 · rclone (in /home/u)"; detail says why it
 * isn't listed.
 */
export interface OtherPort { port: number; title: string; detail: string }
/** webPorts' answer. `listening`: every port anything listens on, on any address, listed or not. */
export interface WebPorts { ports: WebPort[]; others: OtherPort[]; listening: number[] }

/**
 * One group of the Browser window's site list: a project's sites and web pages ('project'), the Apache sites whose
 * folder is in no project ('none'), or the web pages on ports that belong to no project ('ports').
 */
export interface SiteGroup { key: string; kind: 'project' | 'none' | 'ports'; title: string; project?: { name: string; path: string }; /** the session's own project */ own?: boolean; links: PageLink[] }

const CODEWORKS_PORT = (p: number) => (p >= 7600 && p <= 7699) || p === 7443 || p === 7444;
const HIDDEN = new Set([22, 25, 53, 111, 139, 445, 631, 3306, 5432, 6379, 11211]); // ssh, mail, dns, rpc, file sharing, cups, databases: not web pages
/**
 * adb's server (5037, shared with every project session) and the Android emulators' console and adb ports (5554-5585):
 * never listed as a web server, whatever listens there (until the owner names the port). Typed in Preview they still open.
 */
const ANDROID_PORT = (p: number) => p === 5037 || (p >= 5554 && p <= 5585);

/** Parse Apache vhost configs (enabled sites). Only what's needed to build URLs and descriptions. */
export function parseApache(files: Array<{ file: string; text: string }>): VHost[] {
  const out: VHost[] = [];
  for (const { file, text } of files) {
    let cur: VHost | null = null;
    for (const raw of text.split('\n')) {
      const line = raw.replace(/#.*$/, '').trim();
      if (!line) continue;
      const open = /^<VirtualHost\s+([^>]+)>/i.exec(line);
      if (open) {
        // The port after the LAST colon of the first address ([2001:db8::1]:8080 → 8080, *:443 → 443, * → 80).
        const first = open[1].trim().split(/\s+/)[0];
        const port = Number(/\]:(\d+)$/.exec(first)?.[1] ?? /^[^[\]]*:(\d+)$/.exec(first)?.[1] ?? 80);
        cur = { port, ssl: false, aliases: [], dirAliases: [], file };
        continue;
      }
      if (/^<\/VirtualHost>/i.test(line)) { if (cur) out.push(cur); cur = null; continue; }
      if (!cur) continue;
      // Quote-aware: DocumentRoot "~/projects/my site" is one argument.
      const toks = [...line.matchAll(/"([^"]*)"|(\S+)/g)].map((m) => m[1] ?? m[2]);
      const [d, ...args] = toks;
      switch (d.toLowerCase()) {
        case 'servername': cur.serverName = args[0]?.toLowerCase(); break;
        case 'serveralias': cur.aliases.push(...args.map((a) => a.toLowerCase())); break;
        case 'documentroot': cur.docRoot = path.resolve(args[0] ?? '/'); break;
        case 'alias': if (args[0] && args[1]) cur.dirAliases.push({ urlPath: args[0].replace(/\/+$/, ''), dir: path.resolve(args[1]) }); break;
        case 'sslengine': cur.ssl = /^on$/i.test(args[0] ?? ''); break;
        case 'errorlog': if (args[0] && !args[0].startsWith('|') && !/^syslog/i.test(args[0])) cur.errorLog = args[0].replace(/\$\{APACHE_LOG_DIR\}/g, '/var/log/apache2'); break;
      }
    }
  }
  return out;
}

export function readApache(dir = '/etc/apache2/sites-enabled'): VHost[] {
  try {
    const files = fs.readdirSync(dir).filter((f) => f.endsWith('.conf')).sort()
      .map((f) => { try { return { file: f, text: fs.readFileSync(path.join(dir, f), 'utf8') }; } catch { return null; } })
      .filter((x): x is { file: string; text: string } => !!x);
    return parseApache(files);
  } catch { return []; }
}

/**
 * One socket line of `ss`: the address it is bound to, as ss prints it ("127.0.0.1", "*", "[::1]"), its holders, and
 * the socket's inode when `ss -e` gives it ("ino:24543559"; shown for every user's sockets, Apache's included).
 */
export interface SsLine { host: string; users: Array<{ pid: number; proc: string }>; ino?: number }
/**
 * A listening port from `ss`: each socket line on it, every program it shows holding it on any address (ss's order),
 * the first as pid and proc, and whether a connection to 127.0.0.1 reaches it (loopback).
 */
export interface SsPort { port: number; pid?: number; proc?: string; loopback?: boolean; users: Array<{ pid: number; proc: string }>; lines: SsLine[] }

/**
 * Does a connection to 127.0.0.1 (where the Preview proxy connects) reach a socket bound to this address, as `ss`
 * prints it? 127.0.0.1, 0.0.0.0, a dual-stack :: (ss prints it "*") and the IPv4-mapped forms do; an IPv6-only ::
 * ("[::]"), ::1 and any other address don't. One bound to an interface ("0.0.0.0%eth0") only through lo.
 */
export function reachesLoopback(host: string): boolean {
  const at = host.indexOf('%');
  const dev = at < 0 ? null : host.slice(at + 1);
  return (dev === null || dev === 'lo') && ['127.0.0.1', '0.0.0.0', '*', '[::ffff:127.0.0.1]', '[::ffff:0.0.0.0]'].includes(at < 0 ? host : host.slice(0, at));
}

/**
 * `ss -ltnpHe` → listening TCP ports with the programs holding them when visible (our own processes; Apache's are
 * root's), line by line, each with its socket's inode. A server's workers share its socket (gunicorn's, uvicorn
 * --reload's child), and ss lists the newest first.
 */
export function parseSs(out: string): SsPort[] {
  const seen = new Map<number, SsPort>();
  for (const line of out.split('\n')) {
    const cols = line.trim().split(/\s+/);
    const local = cols[3];
    if (!local) continue;
    const i = local.lastIndexOf(':');
    const host = local.slice(0, i);
    const port = Number(local.slice(i + 1));
    if (!Number.isInteger(port) || port < 1) continue;
    if (/^127\.0\.0\.53|^127\.0\.0\.54/.test(host)) continue; // systemd-resolved
    const cur = seen.get(port) ?? { port, pid: undefined, proc: undefined, loopback: false, users: [], lines: [] };
    const users: SsLine['users'] = [];
    for (const m of line.matchAll(/\("([^"]*)",pid=(\d+)/g)) if (!users.some((u) => u.pid === Number(m[2]))) users.push({ proc: m[1], pid: Number(m[2]) });
    // The last "ino:" on the line: ss prints it after the holders, whose program names may hold any text.
    const ino = Number([...line.matchAll(/\sino:(\d+)(?=\s|$)/g)].pop()?.[1]);
    cur.lines.push({ host, users, ...(ino > 0 ? { ino } : {}) });
    cur.loopback = cur.loopback || reachesLoopback(host); // reachable at 127.0.0.1 (Preview)
    for (const u of users) if (!cur.users.some((x) => x.pid === u.pid)) cur.users.push(u);
    cur.pid = cur.users[0]?.pid;
    cur.proc = cur.users[0]?.proc;
    seen.set(port, cur);
  }
  return [...seen.values()].sort((a, b) => a.port - b.port);
}

const sh = (cmd: string, args: string[]) => new Promise<string>((resolve) => execFile(cmd, args, { timeout: 4000 }, (_e, out) => resolve(out ?? '')));

let thisBoot: string | undefined;
/** This boot of the box (/proc/sys/kernel/random/boot_id), '' when it can't be read: a socket's inode is unique only within one boot. */
function bootId(): string {
  if (thisBoot === undefined) { try { thisBoot = fs.readFileSync('/proc/sys/kernel/random/boot_id', 'utf8').trim(); } catch { thisBoot = ''; } }
  return thisBoot;
}

function procInfo(pid: number): { cwd?: string; cmd: string; uid?: number } {
  let cwd: string | undefined;
  try { cwd = fs.readlinkSync(`/proc/${pid}/cwd`); } catch { /* not ours */ }
  let cmd = '';
  try { cmd = fs.readFileSync(`/proc/${pid}/cmdline`, 'utf8').split('\0').filter(Boolean).join(' '); } catch { /* gone */ }
  let uid: number | undefined;
  try { uid = fs.statSync(`/proc/${pid}`).uid; } catch { /* gone */ }
  return { cwd, cmd, uid };
}

/* ---------- What a listening program is: a web server CodeWorks recognises from its command line, or not ---------- */

const baseName = (s: string) => s.slice(s.lastIndexOf('/') + 1);
/** A script's name without .js, .cjs or .mjs ("vite.js" → "vite"). */
const bare = (s: string) => baseName(s).replace(/\.[cm]?js$/, '');
/** In a folder of programs (node_modules/.bin, a bin folder), where a script's name is the program's own name. */
const inBin = (s: string) => /(^|\/)\.?bin\/[^/]+$/.test(s);
/** The package a script belongs to: "/x/node_modules/@11ty/eleventy/cmd.cjs" → "@11ty/eleventy" (not node_modules/.bin). */
const packageOf = (s: string) => /\/node_modules\/((?:@[^/]+\/)?[^/.][^/]*)\/[^]*$/.exec(s.slice(s.lastIndexOf('/node_modules/')))?.[1];

const LANGS = { js: /^(node|nodejs|bun)\d*$/, py: /^(python|pypy)\d*(\.\d+)*$/, rb: /^ruby\d*(\.\d+)*$/, php: /^php\d*(\.\d+)*(-cli)?$/ };
type Lang = keyof typeof LANGS;
/** Interpreter options whose value is the next word, so that word isn't the script. */
const VALUE_OPTS: Record<Lang, ReadonlySet<string>> = {
  js: new Set(['-r', '--require', '--import', '--loader', '--experimental-loader', '-C', '--conditions', '--env-file', '--title', '--cwd']),
  py: new Set(['-X', '-W', '-Q']),
  rb: new Set(['-I', '-r', '-C', '-E', '-x']),
  php: new Set(['-d', '-c', '-t', '-z']),
};
/** Interpreter options that run code given on the command line (no script). */
const INLINE: Record<Lang, RegExp> = { js: /^(-e|--eval|-p|--print)$/, py: /^-c/, rb: /^-e$/, php: /^-r$/ };
/** The packages whose scripts are known programs (web servers, and npm, pnpm and yarn), by the program's own name. */
const PACKAGE_TOOL: Record<string, string> = {
  vite: 'vite', next: 'next', nuxi: 'nuxi', nuxt: 'nuxt', astro: 'astro', '@remix-run/dev': 'remix', '@remix-run/serve': 'remix-serve',
  webpack: 'webpack', 'webpack-cli': 'webpack-cli', 'webpack-dev-server': 'webpack-dev-server', parcel: 'parcel', 'react-scripts': 'react-scripts',
  '@angular/cli': 'ng', '@vue/cli-service': 'vue-cli-service', gatsby: 'gatsby', 'gatsby-cli': 'gatsby', '@11ty/eleventy': 'eleventy',
  storybook: 'storybook', '@storybook/cli': 'storybook', 'http-server': 'http-server', 'live-server': 'live-server', serve: 'serve',
  vitepress: 'vitepress', '@docusaurus/core': 'docusaurus', 'browser-sync': 'browser-sync',
  npm: 'npm', pnpm: 'pnpm', yarn: 'yarn',
};

/** How a command line starts its program. */
interface Launch {
  /**
   * The program's own name, when the command line says it for sure: the binary or process title itself ("hugo",
   * "next-server", "gunicorn"), a script in a bin folder or a known package (node …/.bin/vite → "vite"), a Python module
   * (python3 -m http.server → "http.server") or a Python or Ruby script ("uvicorn", "manage.py", "rails"). '' for a
   * script of one's own (node server.js) or code on the command line (node -e).
   */
  tool: string;
  /** the words after the program */
  args: string[];
  /** the script as written, when an interpreter runs one ("server.js") */
  script?: string;
  /** the interpreter's name (node, bun, python3, ruby, php8.5), when one runs it */
  interp?: string;
}

function launch(cmd: string): Launch {
  const w = cmd.trim().split(/\s+/).filter(Boolean);
  const b0 = baseName(w[0] ?? '');
  const lang = (Object.keys(LANGS) as Lang[]).find((k) => LANGS[k].test(b0));
  // A binary, or a process title ("next-server (v14.2.3)", "gunicorn: master [app:app]", "puma 6.4.2 (tcp://…)").
  if (!lang) return { tool: b0.replace(/:$/, ''), args: w.slice(1) };
  for (let i = 1; i < w.length; i++) {
    const a = w[i];
    if (lang === 'py' && a === '-m') return { tool: w[i + 1] ?? '', args: w.slice(i + 2), interp: b0 };
    if (lang === 'php' && a === '-S') return { tool: 'php -S', args: w.slice(i + 1), interp: b0 };
    if (INLINE[lang].test(a)) return { tool: '', args: w.slice(i + 1), interp: b0 };
    if (a.startsWith('-')) { if (VALUE_OPTS[lang].has(a)) i++; continue; }
    const args = w.slice(i + 1);
    if (lang === 'js') {
      // A known package's script, or one in a bin folder (node_modules/.bin/vite, /usr/local/bin/serve); a script of a
      // package that isn't known is its own thing, whatever its file is called. pnpm's .bin entries run
      // "node …/node_modules/.bin/../astro/astro.js": read the path with its ".." resolved.
      const s = path.posix.normalize(a);
      const pkg = packageOf(s);
      const tool = pkg ? PACKAGE_TOOL[pkg] ?? '' : inBin(s) ? bare(s) : '';
      return { tool: tool === 'npm-cli' ? 'npm' : tool, args, script: s, interp: b0 };
    }
    // bundle exec rails server: Bundler runs the program in its own process.
    if (lang === 'rb' && baseName(a) === 'bundle' && args[0] === 'exec') return { tool: baseName(args[1] ?? ''), args: args.slice(2), script: args[1], interp: b0 };
    return { tool: baseName(a), args, script: a, interp: b0 };
  }
  return { tool: '', args: [], interp: b0 };
}

/** The first word that isn't an option: a command's subcommand ("next dev" → "dev"). */
const sub = (args: string[]) => args.find((a) => !a.startsWith('-'));
/** Package manager options whose value is the next word (npm --prefix web run dev). */
const PM_VALUE_OPTS = new Set(['--prefix', '-C', '--dir', '--cwd', '-w', '--workspace', '--filter', '-F']);

/** npm, pnpm, yarn or bun running a package's dev, start, serve or preview script ("npm run dev", "yarn dev"). */
function packageScript(l: Launch): string | null {
  let who: string | null = null;
  let words = l.args;
  if (['npm', 'pnpm', 'yarn', 'bun'].includes(l.tool)) who = l.tool;
  // bun run dev, bun dev: bun's first word is its command, or the script to run.
  else if (l.interp && /^bun\d*$/.test(l.interp) && l.script && !l.script.includes('/')) { who = 'bun'; words = [l.script, ...l.args]; }
  if (!who) return null;
  const rest: string[] = [];
  for (let i = 0; i < words.length; i++) {
    if (!words[i].startsWith('-')) rest.push(words[i]);
    else if (PM_VALUE_OPTS.has(words[i])) i++;
  }
  const ran = rest[0] === 'run' || rest[0] === 'run-script';
  const script = ran ? rest[1] : rest[0];
  return script && ['dev', 'start', 'serve', 'preview'].includes(script) ? `${who} ${ran ? 'run ' : ''}${script}` : null;
}

/**
 * The known web server a command line (or process title) runs, by its human name ("Vite dev server", "web app
 * (uvicorn)"), or null. Only these are listed in Preview by themselves (webPorts): a generic interpreter or binary
 * running something of its own (node server.js, python app.py, deno run, bun x.ts, java -jar, go run, Claude Code, adb,
 * an emulator, rclone) is not one, and `serve` counts only as the program itself (npx serve), never as a later word
 * (ollama serve, rclone serve). Read from the command line only: nothing is sent to the program.
 */
export function knownWebServer(cmd: string): string | null {
  const l = launch(cmd);
  const { tool, args } = l;
  const s = sub(args);
  const has = (...flags: string[]) => args.some((a) => flags.some((f) => a === f || a.startsWith(`${f}=`)));
  const script = l.script ? bare(l.script) : '';
  switch (tool) {
    case 'vite': return 'Vite dev server';
    case 'next': return s === 'start' || script === 'start-server' ? 'Next.js server' : !s || s === 'dev' ? 'Next.js dev server' : null;
    case 'next-server': case 'next-router-worker': case 'next-render-worker': return 'Next.js server';
    case 'nuxi': case 'nuxt': return s === 'dev' ? 'Nuxt dev server' : s === 'preview' || s === 'start' ? 'Nuxt server' : null;
    case 'astro': return s === 'dev' ? 'Astro dev server' : s === 'preview' ? 'Astro preview server' : null;
    case 'remix': return s === 'dev' || s === 'vite:dev' ? 'Remix dev server' : null;
    case 'remix-serve': return 'Remix app server';
    case 'webpack': case 'webpack-cli': return s === 'serve' || s === 'server' || s === 's' ? 'webpack dev server' : null;
    case 'webpack-dev-server': return 'webpack dev server';
    case 'parcel': return s === 'build' ? null : 'Parcel dev server';
    case 'react-scripts': return s === 'start' || script === 'start' ? 'React dev server (react-scripts)' : null;
    case 'ng': return s === 'serve' || s === 's' ? 'Angular dev server (ng serve)' : null;
    case 'vue-cli-service': return s === 'serve' ? 'Vue dev server (vue-cli-service)' : null;
    case 'gatsby': return s === 'develop' || script === 'develop-process' ? 'Gatsby dev server' : s === 'serve' ? 'Gatsby server' : null;
    case 'eleventy': return has('--serve') ? 'Eleventy dev server' : null;
    case 'storybook': return s === 'dev' ? 'Storybook' : null;
    case 'start-storybook': return 'Storybook';
    case 'http-server': return 'http-server';
    case 'live-server': return 'live-server';
    case 'serve': return 'serve (static files)';
    case 'php -S': return 'PHP built-in server';
    case 'artisan': return s === 'serve' ? 'Laravel (php artisan serve)' : null;
    case 'http.server': case 'SimpleHTTPServer': return 'Python http.server';
    case 'flask': return args.includes('run') ? 'Flask' : null;
    case 'uvicorn': return 'web app (uvicorn)';
    case 'gunicorn': return 'web app (gunicorn)';
    case 'hypercorn': return 'web app (hypercorn)';
    case 'daphne': return 'web app (daphne)';
    case 'manage.py': case 'django-admin': case 'django': return args.includes('runserver') ? 'Django dev server' : null;
    case 'streamlit': return s === 'run' ? 'Streamlit app' : null;
    case 'rails': return s === 'server' || s === 's' ? 'Rails server' : null;
    case 'puma': return 'web app (puma)';
    case 'rackup': return 'web app (rackup)';
    case 'hugo': return s === 'server' || s === 'serve' ? 'Hugo server' : null;
    case 'jekyll': return s === 'serve' || s === 's' || s === 'server' ? 'Jekyll server' : null;
    case 'vitepress': return !s || s === 'dev' ? 'VitePress dev server' : s === 'preview' || s === 'serve' ? 'VitePress preview server' : null;
    case 'docusaurus': return s === 'start' ? 'Docusaurus dev server' : s === 'serve' ? 'Docusaurus server' : null;
    case 'mkdocs': return s === 'serve' ? 'MkDocs server' : null;
    case 'browser-sync': return s === 'start' ? 'Browsersync' : null;
    case 'fastapi': return s === 'dev' || s === 'run' ? 'web app (FastAPI)' : null;
    case 'uwsgi': return has('--http', '--http-socket') ? 'web app (uWSGI)' : null;
    case 'waitress-serve': case 'waitress': return 'web app (waitress)';
    case 'granian': return 'web app (granian)';
  }
  return packageScript(l);
}

/**
 * Claude Code itself, by its program only (never its arguments: "--directory /home/u/claude" is not it): its binary or
 * process title ("claude", …/claude/versions/2.1.3), or node running its cli.js (or a "claude" in a bin folder). Only
 * for its name (describeCommand): it is never a known web server, so it is never listed by itself.
 */
function isClaudeCode(cmd: string): boolean {
  const w0 = cmd.trim().split(/\s+/)[0] ?? '';
  if (baseName(w0) === 'claude' || w0.includes('/claude/versions/')) return true;
  const l = launch(cmd);
  return !!l.script && !!l.interp && LANGS.js.test(l.interp)
    && (/(^|\/)@anthropic-ai\/claude-code\//.test(l.script) || /(^|\/)claude-code\/cli\.[cm]?js$/.test(l.script) || (inBin(l.script) && bare(l.script) === 'claude'));
}

/** A short, human name for a listening program's command line ("Vite dev server", "npm run dev", "node server.js"). */
export function describeCommand(cmd: string): string {
  const web = knownWebServer(cmd);
  if (web) return web;
  const l = launch(cmd);
  if (isClaudeCode(cmd)) return 'Claude Code';
  if (/^(qemu-system-.*|emulator\d*|netsimd)$/.test(l.tool) && !l.interp) return 'Android emulator';
  const pm = ['npm', 'pnpm', 'yarn'].includes(l.tool) ? l.tool : null;
  const run = pm && l.args.filter((a) => !a.startsWith('-'));
  if (run && (run[0] === 'run' || run[0] === 'run-script') && run[1]) return `${pm} run ${baseName(run[1])}`;
  if (l.interp && /^bun\d*$/.test(l.interp)) return 'Bun';
  if (l.interp && LANGS.js.test(l.interp)) return l.script ? `node ${baseName(l.script)}` : 'node';
  if (l.tool === 'deno') return 'Deno';
  if (l.tool === 'java') return 'Java app';
  return baseName(cmd.trim().split(/\s+/)[0] || 'program');
}

const LAN_IP = () => Object.values(os.networkInterfaces()).flat().find((a) => a && a.family === 'IPv4' && !a.internal && !a.address.startsWith('100.'))?.address ?? '127.0.0.1';
const LOCAL_IPS = () => new Set(['127.0.0.1', '::1', '127.0.1.1', ...Object.values(os.networkInterfaces()).flat().filter(Boolean).map((a) => a!.address)]);

const dnsCache = new Map<string, { at: number; local: boolean }>();
/** Does this host name point at this server itself? (cached for a minute) */
export async function isLocalHost(host: string): Promise<boolean> {
  const h = host.toLowerCase().replace(/^\[|\]$/g, '');
  if (h === 'localhost' || h.endsWith('.localhost') || LOCAL_IPS().has(h) || /^127\./.test(h) || h === os.hostname().toLowerCase()) return true;
  const hit = dnsCache.get(h);
  if (hit && Date.now() - hit.at < 60_000) return hit.local;
  let local: boolean;
  try { const addrs = await dns.lookup(h, { all: true }); const ips = LOCAL_IPS(); local = addrs.length > 0 && addrs.every((a) => ips.has(a.address) || /^127\./.test(a.address)); } catch { local = false; }
  dnsCache.set(h, { at: Date.now(), local });
  return local;
}

/**
 * Is this address one of this machine's own (loopback, LAN, Tailscale)? Written any way: an IPv4 address inside IPv6 (mapped
 * ::ffff:127.0.0.1, ::ffff:7f00:1 or compatible ::127.0.0.1) counts as the IPv4 address, and 0.0.0.0/8 (it reaches this machine),
 * all of 127.0.0.0/8, :: and ::1 are local.
 */
export function isLocalAddress(ip: string): boolean {
  const h = normalizeIp(ip);
  return LOCAL_IPS().has(h) || /^(?:127|0)\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(h) || h === '::' || h === '::1';
}

/** Does an Apache ServerName / ServerAlias pattern (it may start with `*.`) cover this host name? */
const nameCovers = (pattern: string, host: string) => pattern === host || (pattern.startsWith('*.') ? host.endsWith(pattern.slice(1)) : pattern.includes('*') && new RegExp('^' + pattern.split('*').map((x) => x.replace(/[.+?^${}()|[\]\\]/g, '\\$&')).join('.*') + '$').test(host));

/**
 * The Apache site that answers a request for this host name on this port, worked out from the configuration alone (nothing
 * is fetched): the site whose ServerName or ServerAlias is the host, else the port's first site, which is Apache's default
 * for any name it does not know and for a bare address (the default *:443 site included, with or without SNI). undefined
 * when no site listens on that port (some other program, or nothing, answers there).
 */
export function apacheSiteFor(vhosts: readonly VHost[], host: string, port: number): VHost | undefined {
  const onPort = vhosts.filter((v) => v.port === port);
  const h = host.toLowerCase().replace(/^\[|\]$/g, '').replace(/\.$/, '');
  return onPort.find((v) => [v.serverName, ...v.aliases].some((n) => !!n && nameCovers(n, h))) ?? onPort[0];
}

/**
 * The URL a browser on this server should use for a vhost (name-based vhosts by name when it points here; else the LAN
 * address). `isLocal` and `lanIp` are LocalSites' (tests pass their own).
 */
async function baseUrl(v: VHost, all: VHost[], isLocal: (host: string) => Promise<boolean> = isLocalHost, lanIp: () => string = LAN_IP): Promise<string | null> {
  const scheme = v.ssl ? 'https' : 'http';
  const portPart = (v.ssl && v.port === 443) || (!v.ssl && v.port === 80) ? '' : `:${v.port}`;
  for (const name of [v.serverName, ...v.aliases].filter((n): n is string => !!n)) {
    if (await isLocal(name)) return `${scheme}://${name}${portPart}`;
  }
  // No usable name: only the port's first (default) vhost answers on a bare address.
  const first = all.find((x) => x.port === v.port);
  return first === v ? `${scheme}://${lanIp()}${portPart}` : null;
}

const within = (child: string, parent: string) => child === parent || child.startsWith(parent.endsWith('/') ? parent : parent + '/');
/** A folder's real path (links resolved), or the path itself when it can't be resolved (it doesn't exist). */
const realOr = (p: string) => { try { return fs.realpathSync(p); } catch { return path.resolve(p); } };
/** Project names A to Z, the way Home lists them (case doesn't matter). */
const byName = (a: string, b: string) => a.localeCompare(b, undefined, { sensitivity: 'base' }) || a.localeCompare(b);

/** Everything LocalSites reads from the box. Only labels and projects are required; tests pass the rest as fixtures. */
export interface LocalSitesDeps {
  /** The owner's own names for ports (✎ Name), by port */
  labels: () => Record<string, string>;
  /** CodeWorks' projects: services/projects.ts listProjectDirs(scanRootsOf(settings)), as the project scanner finds them */
  projects: () => Array<{ path: string; name: string }>;
  /** `ss -ltnpHe` */
  ss?: () => Promise<string>;
  /** this boot of the box (bootId): with the sockets' inodes it tells one running program from the next (WebPort.socket) */
  bootId?: () => string;
  /** Apache's enabled vhosts, read again on every call */
  apache?: () => VHost[];
  /** a listening program's folder, command line and user id */
  proc?: (pid: number) => { cwd?: string; cmd: string; uid?: number };
  /** the user id CodeWorks runs as (the owner's): only programs run as this user are listed as web servers by themselves */
  uid?: () => number;
  /** CodeWorks' own pid (process.pid): a port it holds is never listed */
  self?: () => number;
  /** does a host name point at this server (isLocalHost) */
  isLocal?: (host: string) => Promise<boolean>;
  /** This server's LAN address, for a vhost without a usable name */
  lanIp?: () => string;
}

interface Proj { name: string; path: string; real: string }

/**
 * A program holding a listening port: what `ss` calls it, its folder, command line and user from /proc, and the
 * innermost project holding its folder.
 */
export interface Prog { pid: number; proc?: string; cwd?: string; cmd: string; uid?: number; project?: { name: string; real: string } }
/**
 * A listening port described (ports()), with the programs `ss` shows holding it (those of the sockets a connection to
 * 127.0.0.1 reaches, when there are any), those programs socket by socket (`reach`), and those sockets themselves
 * (`socket`, see WebPort.socket).
 */
interface Scanned { info: PortInfo; progs: Prog[]; reach: Prog[][]; socket?: string }

/**
 * Why Preview doesn't list this port by itself, in plain words, or null when it does (webPorts lists the owner's own
 * programs that CodeWorks recognises as web servers, where a request to 127.0.0.1 lands: that is where the Preview proxy
 * connects). `reach`: the holders `ss` shows of each socket on the port that a connection to 127.0.0.1 reaches, one list
 * per socket. Listed when all of these hold:
 * - none of those holders is CodeWorks itself (`ctx.self`, its pid);
 * - each of those sockets shows its holders, and every holder runs as CodeWorks' own user (`ctx.me`, the owner's);
 * - the port isn't adb's or an Android emulator's (5037, 5554-5585);
 * - each of those sockets has a web server CodeWorks recognises among its holders (knownWebServer; uvicorn --reload's
 *   child shares its parent's socket, and two programs sharing 127.0.0.1 each need to be one).
 * Only what `ss` and /proc say is looked at: nothing is ever sent to the port.
 */
export function whyNotListed(t: { port: number; reach: Prog[][] }, ctx: { me: number; self: number }): string | null {
  const holders = t.reach.flat().filter((x, i, all) => all.findIndex((y) => y.pid === x.pid) === i);
  if (holders.some((x) => x.pid === ctx.self)) return 'it is CodeWorks itself';
  if (!t.reach.length || t.reach.some((s) => !s.length) || holders.some((x) => x.uid === undefined || x.uid !== ctx.me)) return "it is another user's program";
  if (ANDROID_PORT(t.port)) return `port ${t.port} is kept for adb and the Android emulators`;
  const webs = t.reach.filter((s) => s.some((x) => knownWebServer(x.cmd))).length;
  if (!webs) return "CodeWorks doesn't recognise its program as a web server";
  if (webs < t.reach.length) return "another program shares its port at 127.0.0.1, and CodeWorks doesn't recognise that one as a web server";
  return null;
}

export class LocalSites {
  constructor(private opts: LocalSitesDeps) {}

  private ss = () => (this.opts.ss ?? (() => sh('ss', ['-ltnpHe'])))();
  private apache = () => (this.opts.apache ?? readApache)();
  private base = (v: VHost, all: VHost[]) => baseUrl(v, all, this.opts.isLocal, this.opts.lanIp);

  /** The projects, with their real folders (read once per call: listing them reads the project roots). */
  private projectList(): Proj[] {
    return this.opts.projects().map((p) => ({ name: p.name, path: path.resolve(p.path), real: realOr(p.path) }));
  }

  /**
   * The innermost project holding this folder, by its path as written or its real path (links resolved). Each project
   * is ranked by the length of the path that matched (its path as written when the folder is under it as written, its
   * real path when the folder is under that), so an inner project that is a link to a shorter real path still beats
   * the project around it.
   */
  private projectOf(dir: string | undefined, list: Proj[]): Proj | undefined {
    if (!dir) return undefined;
    const raw = path.resolve(dir), real = realOr(dir);
    let best: Proj | undefined;
    let bestLen = -1;
    for (const p of list) {
      const len = Math.max(within(raw, p.path) ? p.path.length : -1, within(real, p.real) ? p.real.length : -1);
      if (len > bestLen) { best = p; bestLen = len; }
    }
    return best;
  }

  /** Every listening port, described. */
  async ports(): Promise<PortInfo[]> {
    return (await this.scan()).map((s) => s.info);
  }

  /** Every listening port, described, with the programs `ss` shows holding it. */
  private async scan(): Promise<Scanned[]> {
    return (await this.scanAll()).rows;
  }

  /**
   * scan(), and every port anything listens on, on any address (`listening`: hidden ones and CodeWorks' own too). Reads
   * `ss`, /proc and Apache's config only.
   */
  private async scanAll(): Promise<{ rows: Scanned[]; listening: number[] }> {
    const [ss, vhosts] = [parseSs(await this.ss()), this.apache()];
    const labels = this.opts.labels();
    const projects = this.projectList();
    const read = this.opts.proc ?? procInfo;
    const boot = (this.opts.bootId ?? bootId)();
    const out: Scanned[] = [];
    for (const l of ss) {
      if (HIDDEN.has(l.port)) continue;
      let info: PortInfo;
      let progs: Prog[] = [];
      let reach: Prog[][] = [];
      let proj: Proj | undefined;
      const vs = vhosts.filter((v) => v.port === l.port);
      // What a connection to 127.0.0.1 reaches (Preview's): the sockets bound to 127.0.0.1, 0.0.0.0 or a dual-stack ::,
      // never one on ::1 or an IPv6-only :: (another program may hold those).
      const lines = l.loopback ? l.lines.filter((x) => reachesLoopback(x.host)) : l.lines;
      // Those sockets themselves (WebPort.socket): while the same value comes back, the same running program holds the
      // port. A socket ss gives no inode for leaves the port without one.
      const socket = l.loopback && boot && lines.every((x) => x.ino) ? `${boot}:${lines.map((x) => x.ino!).sort((a, b) => a - b).join(',')}` : undefined;
      const progOf = new Map<number, Prog>();
      const prog = (u: { pid: number; proc: string }) => {
        let x = progOf.get(u.pid);
        if (!x) { const p = read(u.pid); x = { ...u, ...p, project: this.projectOf(p.cwd, projects) }; progOf.set(u.pid, x); }
        return x;
      };
      if (CODEWORKS_PORT(l.port)) info = { port: l.port, kind: 'codeworks', auto: 'CodeWorks', label: '', detail: 'CodeWorks itself', what: 'CodeWorks' };
      else if (vs.length) {
        const names = vs.map((v) => { const p = this.projectOf(v.docRoot, projects); return `${v.serverName ?? (p?.name ?? path.basename(v.docRoot ?? '/'))}${v.docRoot ? ` (${v.docRoot})` : ''}`; });
        const first = vs[0];
        proj = this.projectOf(first.docRoot, projects);
        info = {
          port: l.port, kind: 'apache', auto: `Apache${first.ssl ? ' https' : ''} · ${names.join(', ')}`, label: '',
          what: proj ? 'Apache site' : `Apache site (${first.docRoot ?? first.serverName ?? 'no folder'})`,
          detail: vs.map((v) => `${v.file}: ${v.serverName ?? 'default'} → ${v.docRoot ?? '?'}`).join('; '),
          project: proj?.name, projectPath: proj?.path, url: (await this.base(first, vhosts)) ?? undefined, local: true,
        };
      } else if (lines.some((x) => x.users.length) && !(l.loopback && lines.some((x) => !x.users.length))) {
        // A socket there whose holder `ss` doesn't show (another user's program) makes the port that program's (below).
        reach = l.loopback ? lines.map((x) => x.users.map(prog)) : [];
        progs = lines.flatMap((x) => x.users).map(prog).filter((x, i, all) => all.indexOf(x) === i);
        // The program the port is named after: of those holding it (a server's workers, uvicorn --reload's child), the
        // first that is a known web server, else the first.
        const p = progs.find((x) => knownWebServer(x.cmd)) ?? progs[0];
        proj = this.projectOf(p.cwd, projects);
        // Run from an own copy (features/own-copies): the copy's own server, tied to the copy's folder and named by its
        // project and copy ("alpha › copy-1"), so the copy's session finds it (the Accessibility check's port list).
        const copy = p.cwd ? ownCopyAt(realOr(p.cwd)) : null;
        if (copy) {
          const of = this.projectOf(copy.project, projects);
          proj = { name: `${of?.name ?? path.basename(copy.project)} › ${copy.name}`, path: copy.path, real: copy.path };
        }
        const what = describeCommand(p.cmd);
        info = {
          port: l.port, kind: 'dev', auto: `${proj?.name ?? (p.cwd ? path.basename(p.cwd) : '?')} · ${what}`, label: '',
          what: proj || !p.cwd ? what : `${what} (in ${p.cwd})`,
          detail: `${p.cmd.slice(0, 200)}${p.cwd ? ` (in ${p.cwd})` : ''}`, project: proj?.name, projectPath: proj?.path, cwd: p.cwd, url: `http://localhost:${l.port}/`, local: true, pid: p.pid, uid: p.uid,
        };
      } else {
        info = { port: l.port, kind: 'other', auto: 'a system program (name it with ✎)', what: 'a system program', label: '', detail: '', url: `http://localhost:${l.port}/`, local: true };
      }
      info.label = labels[String(l.port)] || info.auto;
      info.loopback = !!l.loopback;
      out.push({ info, progs, reach, socket });
    }
    return { rows: out, listening: ss.map((l) => l.port) };
  }

  /**
   * The ports the Preview window lists (Detected ports), of those reachable at 127.0.0.1 that Preview may show
   * (validatePort), never CodeWorks' own (its ports, or a port its own pid holds). Read from `ss`, /proc and Apache's
   * config only: nothing is sent to any of them. Listed:
   * - Apache's ports, from its config;
   * - The owner's own programs that CodeWorks recognises as web servers from their command line (whyNotListed), never on
   *   adb's or the emulators' ports;
   * - a port the owner named (✎ Name), whatever runs it.
   * Everything else goes in `others` with why it isn't listed, only so a port Claude mentions can be named. Each is named
   * by its project, then what it is ("8000 · shop · web app (uvicorn)"; the owner's own name for the port replaces
   * what it is), its detail saying how it was found, and listedAs saying why it is listed (Apache's, recognised, or only
   * named). Order: the session's project (`ownPath`; none for no session, an unknown one or a folder session) first,
   * then by project name, then port; ports in no project last. Each listed port carries its socket (WebPort.socket), so a
   * Preview window can tell whether the listener it showed still holds the port.
   * `listening`: every port anything listens on, on any address, listed or not (so a port Claude mentions is "not
   * running" only when nothing listens on it).
   */
  async webPorts(ownPath?: string | null): Promise<WebPorts> {
    const scanned = await this.scanAll();
    const ctx = { me: (this.opts.uid ?? (() => process.getuid?.() ?? -1))(), self: (this.opts.self ?? (() => process.pid))() };
    const labels = this.opts.labels();
    const kept: Array<{ p: PortInfo; detail: string; socket?: string; listedAs: WebPort['listedAs']; notListed?: string }> = [];
    const others: OtherPort[] = [];
    for (const { info: p, progs, reach, socket } of scanned.rows) {
      // Preview connects to 127.0.0.1, only to the ports validatePort allows, and never shows CodeWorks itself.
      if (p.kind === 'codeworks' || !p.loopback || validatePort(p.port) === null || progs.some((x) => x.pid === ctx.self)) continue;
      if (p.kind === 'apache') { kept.push({ p, socket, listedAs: 'apache', detail: ['an Apache site, listed from its config', p.detail].filter(Boolean).join(' · ') }); continue; }
      const why = p.kind === 'dev' ? whyNotListed({ port: p.port, reach }, ctx) : "it is another user's program";
      if (!why) {
        // A web server it recognises: the program the port is named after (the first known web server holding it).
        const x = progs.find((y) => y.pid === p.pid) ?? progs[0];
        const how = `${describeCommand(x.cmd)}${x.cwd ? ` run from ${x.cwd}` : ''}; recognised from its command line, nothing is sent to it until you open it`;
        kept.push({ p, socket, listedAs: 'recognised', detail: `${how} · ${x.cmd.slice(0, 200)}` });
      } else if (labels[String(p.port)]) kept.push({ p, socket, listedAs: 'named', notListed: why, detail: [`listed because you named its port (${why})`, p.detail].filter(Boolean).join(' · ') });
      else others.push({ port: p.port, title: [String(p.port), p.project, p.what ?? p.auto].filter(Boolean).join(' · '), detail: `not listed: ${why}` });
    }
    const own = ownPath ? realOr(ownPath) : null;
    const ports: WebPort[] = kept.map(({ p, detail, socket, listedAs, notListed }) => {
      const what = labels[String(p.port)] || p.what || p.auto;
      return {
        port: p.port, kind: p.kind, what, title: [String(p.port), p.project, what].filter(Boolean).join(' · '), detail,
        url: p.url ? p.url.replace(/\/?$/, '/') : `http://localhost:${p.port}/`,
        project: p.project, projectPath: p.projectPath, own: !!own && !!p.projectPath && realOr(p.projectPath) === own,
        listedAs, ...(notListed ? { notListed } : {}),
        ...(socket ? { socket } : {}),
      };
    });
    const rank = (p: WebPort) => (p.own ? 0 : p.project ? 1 : 2);
    ports.sort((a, b) => rank(a) - rank(b) || byName(a.project ?? '', b.project ?? '') || a.port - b.port);
    return { ports, others, listening: scanned.listening };
  }

  /**
   * The Browser window's site list: every site Apache serves on this box that the Browser window may open (never
   * CodeWorks' own ports), one row per URL (each vhost by the name that points here, else the LAN address, and each of
   * its Alias paths; http and https alike, built as projectPages builds them), grouped by the project holding the
   * site's folder (its DocumentRoot or the Alias's folder). The ports Preview lists (webPorts, the same answer) join
   * their project's group, or "Other web pages on this server", each with its detail; Apache's own ports are left out
   * there, their sites are listed already. Nothing is sent to any of them: the list is read from Apache's config, `ss`
   * and /proc.
   * Order: the session's project (`ownPath`) first, then projects A to Z, then "Not in a project", then the other web
   * pages. Apache's config is read again on every call.
   */
  async siteGroups(ownPath?: string | null): Promise<SiteGroup[]> {
    const vhosts = this.apache();
    const projects = this.projectList();
    const own = ownPath ? realOr(ownPath) : null;
    const groups = new Map<string, SiteGroup & { ports: Array<PageLink & { port: number }> }>();
    const seen = new Set<string>();
    const groupOf = (proj: Proj | undefined, none: 'none' | 'ports') => {
      const key = proj ? `project:${proj.real}` : none;
      let g = groups.get(key);
      if (!g) {
        g = proj
          ? { key, kind: 'project', title: proj.name, project: { name: proj.name, path: proj.path }, links: [], ports: [], ...(proj.real === own ? { own: true } : {}) }
          : { key, kind: none, title: none === 'none' ? 'Not in a project' : `Other web pages on ${boxName()}`, links: [], ports: [] };
        groups.set(key, g);
      }
      return g;
    };
    /** "shop/admin" for a folder in project shop, "shop" for the project's own folder, the full path outside projects. */
    const folderLabel = (dir: string | undefined, proj: Proj | undefined) => {
      if (!dir) return 'no folder of its own';
      if (!proj) return dir;
      const rel = within(path.resolve(dir), proj.path) ? path.relative(proj.path, path.resolve(dir)) : path.relative(proj.real, realOr(dir));
      return rel ? `${proj.name}/${rel}` : proj.name;
    };
    for (const v of vhosts) {
      if (CODEWORKS_PORT(v.port)) continue; // the Browser window never opens CodeWorks itself
      const base = await this.base(v, vhosts);
      if (!base) continue; // no name that points here, and not the port's default site: it can't be opened from here
      const rows: Array<{ dir?: string; url: string; alias?: string }> = [];
      if (v.docRoot || !v.dirAliases.length) rows.push({ dir: v.docRoot, url: `${base}/` });
      for (const a of v.dirAliases) rows.push({ dir: a.dir, url: `${base}${a.urlPath}/`, alias: a.urlPath });
      for (const r of rows) {
        if (seen.has(r.url)) continue;
        seen.add(r.url);
        const proj = this.projectOf(r.dir, projects);
        const folder = folderLabel(r.dir, proj);
        groupOf(proj, 'none').links.push({
          title: `${r.alias ? folder : v.serverName ?? folder}${v.ssl ? ' (https)' : ''}`, url: r.url,
          detail: `Apache ${v.serverName ?? 'site'} on port ${v.port}${v.ssl ? ' (https)' : ''} ${r.dir ? `serving ${r.dir}` : 'with no folder of its own'} (${v.file})`,
        });
      }
    }
    for (const p of (await this.webPorts(ownPath)).ports) {
      if (p.kind === 'apache' || seen.has(p.url)) continue;
      seen.add(p.url);
      const proj = p.projectPath ? this.projectOf(p.projectPath, projects) : undefined;
      groupOf(proj, 'ports').ports.push({ port: p.port, title: `${p.what} · port ${p.port}`, url: p.url, detail: p.detail });
    }
    const rank = (g: SiteGroup) => (g.own ? 0 : g.kind === 'project' ? 1 : g.kind === 'none' ? 2 : 3);
    return [...groups.values()]
      .sort((a, b) => rank(a) - rank(b) || byName(a.title, b.title))
      .map(({ ports, ...g }) => ({
        ...g,
        links: [
          ...g.links.sort((a, b) => byName(a.title, b.title) || a.url.localeCompare(b.url)),
          ...ports.sort((a, b) => a.port - b.port).map(({ title, url, detail }) => ({ title, url, detail })),
        ],
      }));
  }

  /**
   * Pages and servers that belong to a project folder: its dev servers, the Apache sites serving it, and its page files.
   * Its dev servers are its own entries in Preview's list (webPorts with it as the session's project, the same answer):
   * the web servers CodeWorks recognises run from its folder, and the ports the owner named. Never a program run from a
   * folder above it, or one that isn't a known web server (rclone's sign-in page, adb, Claude Code...). Nothing is sent
   * to any of them.
   */
  async projectPages(projectDir: string): Promise<{ servers: PageLink[]; sites: PageLink[]; pages: PageLink[] }> {
    const vhosts = this.apache();
    const servers: PageLink[] = (await this.webPorts(projectDir)).ports.filter((p) => p.own && p.kind === 'dev')
      .map((p) => ({ title: `${p.what} (port ${p.port})`, url: p.url, detail: p.detail }));
    // Every way Apache serves a folder: [dir, base URL]. http first (no certificate surprises), deepest folder first.
    const roots: Array<{ dir: string; url: string; v: VHost }> = [];
    for (const v of vhosts) {
      if (CODEWORKS_PORT(v.port)) continue;
      const base = await this.base(v, vhosts);
      if (!base) continue;
      if (v.docRoot) roots.push({ dir: v.docRoot, url: base + '/', v });
      for (const a of v.dirAliases) roots.push({ dir: a.dir, url: `${base}${a.urlPath}/`, v });
    }
    roots.sort((a, b) => b.dir.length - a.dir.length || Number(a.v.ssl) - Number(b.v.ssl));
    const urlFor = (file: string) => {
      const r = roots.find((x) => within(file, x.dir));
      if (!r) return null;
      const rel = path.relative(r.dir, file).split(path.sep).map(encodeURIComponent).join('/');
      return { url: r.url + rel, via: r };
    };
    const sites: PageLink[] = [];
    const seenSite = new Set<string>();
    for (const r of roots) {
      let url: string | null = null;
      if (within(projectDir, r.dir)) url = r.url + path.relative(r.dir, projectDir).split(path.sep).filter(Boolean).map(encodeURIComponent).join('/') + (projectDir === r.dir ? '' : '/');
      else if (within(r.dir, projectDir)) url = r.url;
      if (!url || seenSite.has(url)) continue;
      seenSite.add(url);
      sites.push({ title: `${url.replace(/^https?:\/\//, '')}${r.v.ssl ? ' (https)' : ''}`, url, detail: `Apache ${r.v.serverName ?? 'site'} serving ${r.dir} (${r.v.file})` });
    }
    // Page files in the project that Apache serves.
    const pages: PageLink[] = [];
    const SKIP = new Set(['node_modules', 'vendor', '.git', '.codeworks', '.cache', 'coverage', 'test-results', 'playwright-report', '.venv', '__pycache__']);
    const walk = (dir: string, depth: number) => {
      if (depth > 5 || pages.length >= 300) return;
      let entries: fs.Dirent[];
      try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
      entries.sort((a, b) => Number(b.name.startsWith('index.')) - Number(a.name.startsWith('index.')) || a.name.localeCompare(b.name));
      for (const e of entries) {
        if (pages.length >= 300) return;
        const full = path.join(dir, e.name);
        if (e.isDirectory()) { if (!SKIP.has(e.name) && !e.name.startsWith('.')) walk(full, depth + 1); continue; }
        if (!/\.(html?|php)$/i.test(e.name)) continue;
        const u = urlFor(full);
        if (u) pages.push({ title: path.relative(projectDir, full), url: u.url, detail: `${u.via.v.serverName ?? 'Apache'} · ${u.via.v.file}` });
      }
    };
    walk(projectDir, 0);
    return { servers, sites, pages };
  }
}

/* ---------- Our servers: production/staging machines Claude Code manages for a project (e.g. a shop's live server) ---------- */

export interface OurServer { name: string; hosts: string[]; project?: string; url?: string; production: boolean; auto?: boolean }

/** Host aliases from ~/.ssh/config with their HostName (github and wildcards skipped). */
export function parseSshConfig(text: string): Array<{ alias: string; hostName: string }> {
  const out: Array<{ alias: string; hostName: string }> = [];
  let cur: { alias: string; hostName: string } | null = null;
  for (const raw of text.split('\n')) {
    const line = raw.replace(/#.*$/, '').trim();
    const m = /^(\S+)\s+(.+)$/.exec(line);
    if (!m) continue;
    if (/^host$/i.test(m[1])) { cur = { alias: m[2].split(/\s+/)[0], hostName: '' }; if (!/[*?]/.test(cur.alias)) out.push(cur); }
    else if (/^hostname$/i.test(m[1]) && cur) cur.hostName = m[2].trim();
  }
  return out.filter((h) => h.hostName && !/github\.com$|gitlab\.com$|bitbucket\.org$/i.test(h.hostName));
}

/**
 * Find the servers we manage: every SSH host (and its Tailscale name), tied to the project whose notes mention it
 * (CLAUDE.md, HANDOFF.md, its Claude memories), and marked production when those notes say so.
 */
export async function discoverServers(projects: Array<{ path: string; name: string }>, home = os.homedir()): Promise<OurServer[]> {
  let ssh: Array<{ alias: string; hostName: string }> = [];
  try { ssh = parseSshConfig(fs.readFileSync(path.join(home, '.ssh', 'config'), 'utf8')); } catch { /* none */ }
  const peers: Array<{ name: string; dns: string; ips: string[] }> = [];
  try {
    const st = JSON.parse(await sh('tailscale', ['status', '--json'])) as { Peer?: Record<string, { HostName: string; DNSName: string; TailscaleIPs: string[] }> };
    for (const p of Object.values(st.Peer ?? {})) peers.push({ name: p.HostName.toLowerCase(), dns: p.DNSName.replace(/\.$/, '').toLowerCase(), ips: p.TailscaleIPs ?? [] });
  } catch { /* no tailscale */ }
  const notes = (p: { path: string }) => {
    const files = ['CLAUDE.md', 'HANDOFF.md'].map((f) => path.join(p.path, f));
    const mem = path.join(home, '.claude', 'projects', p.path.replace(/\//g, '-'), 'memory');
    try { for (const f of fs.readdirSync(mem)) if (f.endsWith('.md')) files.push(path.join(mem, f)); } catch { /* none */ }
    return files.map((f) => { try { return fs.readFileSync(f, 'utf8').slice(0, 400_000); } catch { return ''; } }).join('\n');
  };
  const texts = projects.map((p) => ({ p, text: notes(p) }));
  const out: OurServer[] = [];
  for (const h of ssh) {
    const peer = peers.find((x) => x.ips.includes(h.hostName) || x.name === h.alias.toLowerCase() || x.dns.split('.')[0] === h.alias.toLowerCase());
    const hosts = [...new Set([h.alias, h.hostName, peer?.dns, peer?.name].filter((x): x is string => !!x).map((x) => x.toLowerCase()))];
    const re = new RegExp(`\\b(${hosts.map((x) => x.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|')})\\b`, 'i');
    const owner = texts.map(({ p, text }) => ({ p, n: (text.match(new RegExp(re.source, 'gi')) ?? []).length, text })).filter((x) => x.n > 0).sort((a, b) => b.n - a.n)[0];
    const production = !!owner && new RegExp(`(production|\\bprod\\b|\\blive\\b)[^\\n]{0,160}${re.source}|${re.source}[^\\n]{0,160}(production|\\bprod\\b|\\blive\\b)`, 'i').test(owner.text);
    out.push({ name: h.alias, hosts, project: owner?.p.name, url: `https://${h.hostName}/`, production, auto: true });
  }
  return out;
}

/** Is this host one of our servers (by name, address, or a name that resolves to one of its addresses)? */
export async function ourServerFor(host: string, servers: OurServer[]): Promise<OurServer | undefined> {
  const h = host.toLowerCase().replace(/^\[|\]$/g, '');
  const direct = servers.find((s) => s.hosts.includes(h));
  if (direct) return direct;
  try {
    const addrs = (await dns.lookup(h, { all: true })).map((a) => a.address);
    return servers.find((s) => s.hosts.some((x) => addrs.includes(x)));
  } catch { return undefined; }
}

/** Does this server's web page answer this server? (status only; certificate not checked: this is a reachability probe) */
export function probe(url: string): Promise<string> {
  return new Promise((resolve) => {
    let u: URL;
    try { u = new URL(url); } catch { resolve('bad address'); return; }
    const mod = u.protocol === 'https:' ? https : http;
    const req = mod.request(u, { method: 'GET', timeout: 4000, rejectUnauthorized: false }, (res) => {
      res.resume();
      const code = res.statusCode ?? 0;
      resolve(code === 403 ? `403: the server doesn't allow ${boxName()} yet` : code >= 300 && code < 400 ? `${code} → ${res.headers.location ?? ''}` : `answers ${code}`);
    });
    req.on('timeout', () => { req.destroy(); resolve('no answer (timeout)'); });
    req.on('error', (e) => resolve(`unreachable (${(e as NodeJS.ErrnoException).code ?? e.message})`));
    req.end();
  });
}
