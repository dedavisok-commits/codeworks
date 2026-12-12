import type { FastifyInstance } from 'fastify';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import type { Ctx } from '../ctx.js';
import { isTrustPrompt, parseAsk, parsePrompt } from '../lib/prompt.js';
import { uploadDirFor } from './v2.js';
import { mayAnswer, sendPastPicker } from '../services/pickerReply.js';
import { dialogOpen, inputBoxEmpty, sendText } from '../services/submit.js';
import { noteTyped } from '../services/typing.js';
import { dropOwnerOrder, dropOwnerSent, noteOwnerOrder, noteOwnerSent } from '../services/ownerWord.js';
import { sessionLocks, sessionLockWhy } from '../services/sessionLocks.js';
import { backgroundRefusal, bypassOnBoxRefusal, MODELS, PERMISSION_MODES } from '../services/sessions.js';
import { transcriptFor } from '../services/transcripts.js';
import { openAskOf, pickerOnScreen } from '../services/openAsk.js';
import { claudeWorking } from '../services/upNext.js';
import { logCardState } from '../services/cardLog.js';
import { accountById, accounts, isAccountId, loadAccountNames, loginState, renameAccount } from '../services/accounts.js';
import { isDefaultAccount, preferredAccount, readDefaultAccount } from '../services/accountChoice.js';
import { limitsOf } from '../services/accountLimits.js';
import { runningTmux, TMUX_NAME } from '../services/sessionTmux.js';
import { notOnBoxesMessage } from '../services/remote/sessionBox.js';
import { exitedUnexpectedly, type Tmux } from '../services/tmux.js';
import { folderMates, matesOfSession } from '../services/folderMates.js';
import { scanRootsOf } from '../services/projects.js';
import { boxName } from '../lib/owner.js';
import { callingPaneOf } from '../services/callerProcess.js';
import { launchOptionsFrom } from '../features/launch.js';
import { featureOn } from '../features/loader.js';
import { ownCopies, type OwnCopy } from '../features/own-copies/copies.js';

/** Keys the quick-response bar and terminal helpers may send. Everything else goes through paste. */
export const ALLOWED_KEYS = new Set(['Enter', 'Escape', 'Tab', 'BTab', 'Up', 'Down', 'Left', 'Right', 'Space', 'BSpace', 'C-c', 'C-d', 'C-o', 'C-r', 'C-t', 'C-l', 'S-Tab', 'y', 'n', '1', '2', '3', '4', '5', '6', '7', '8', '9']);
const ANSWER_KEYS = new Set(['Enter', 'Space', 'Tab', 'BTab', 'S-Tab', 'y', 'n', '1', '2', '3', '4', '5', '6', '7', '8', '9']);
const IMAGE_EXT: Record<string, string> = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/gif': 'gif', 'image/webp': 'webp', 'image/bmp': 'bmp' }; // no SVG: it is active content if a web server ever serves it

export default async function sessionRoutes(app: FastifyInstance, ctx: Ctx) {
  /**
   * A running session by its tmux name, and the tmux it lives in: this server's own, or its box's for a session on another
   * box (services/sessionTmux.ts). 404 when there is none; 503 when its box doesn't answer.
   */
  const session = async (id: string): Promise<{ id: string; t: Tmux }> => {
    const t = await runningTmux(ctx, id);
    if (!t) throw Object.assign(new Error('No such terminal session'), { statusCode: 404 });
    return { id, t };
  };
  /** Files pasted or dropped for a box session would land on this server's disk, where Claude on the box can't read them. */
  const boxFilesRefusal = (id: string): string | null => {
    const box = ctx.sessions.hostOf(id);
    return box ? notOnBoxesMessage(box) : null;
  };

  app.get('/api/sessions', async () => ({
    sessions: ctx.sessions.list(),
    // A failed tmux check lists nothing here, as it always did (only reconcile treats it differently).
    tmux: await ctx.tmux.list().catch(() => []),
    models: MODELS,
    permissionModes: PERMISSION_MODES,
  }));

  /**
   * The title bar's "sessions vanished" alert was dismissed (Got it): the sessions that one check ended by vanishing stop
   * counting for it, on every device. Body: `at`, that check's time (SessionView.vanishedAt).
   */
  app.post('/api/vanished-sessions/dismiss', async (req, reply) => {
    const at = (req.body as { at?: unknown } | null)?.at;
    if (typeof at !== 'number' || !Number.isFinite(at)) return reply.code(400).send({ error: 'at must be the time of the check' });
    return { ok: true, cleared: ctx.sessions.dismissVanished(at) };
  });

  /**
   * New session, Resume, Continue last, Bring into CodeWorks: in a project folder, or any other folder
   * Claude can work in, as a folder session (services/sessions.ts start, lib/folderSafety.ts pickWhy). `project` is the
   * folder, an absolute path; a folder that is gone answers 404.
   */
  app.post('/api/sessions', async (req, reply) => {
    const b = (req.body ?? {}) as { project?: string; model?: string; permissionMode?: string; prompt?: string; resume?: string; name?: string; snapshot?: boolean; remoteControl?: boolean; allowBypass?: boolean; effort?: string; box?: unknown; account?: unknown; coordinator?: unknown; parts?: unknown };
    if (!b.project) return reply.code(400).send({ error: 'project is required' });
    if (typeof b.project !== 'string' || !path.isAbsolute(b.project)) return reply.code(400).send({ error: 'The folder must be a full path (starting with /)' });
    // `box`: start on another box (Settings › Other boxes), where `project` is a path on that box. Left out, empty or
    // "local": this server, as before.
    const box = b.box === undefined || b.box === null || b.box === '' || b.box === 'local' ? undefined : b.box;
    if (box !== undefined && typeof box !== 'string') return reply.code(400).send({ error: 'box must be a box id' });
    // `account`: the Claude account on this server ('1' Main, '2' claude2; services/accounts.ts). A box has its own login.
    if (b.account !== undefined && b.account !== null && !isAccountId(b.account)) return reply.code(400).send({ error: 'account must be 1 or 2' });
    const account = isAccountId(b.account) && box === undefined ? b.account : undefined;
    // `coordinator`: a coordinator session (services/coordinator.ts); only true turns it on and false turns it off. Left
    // out, a resume keeps what the conversation was last launched with.
    const coordinator = b.coordinator === true ? true : b.coordinator === false ? false : undefined;
    // 'settings': a resume whose kind the window doesn't know; the server's record decides, else Settings' default (Sessions.coordinatorFor).
    const coordinatorDefault = b.coordinator === 'settings' && typeof b.resume === 'string' && b.resume !== '';
    // Which Claude session asked, if one did: it opens a helper (services/helperEnd.ts). Can't be told: the owner's.
    const starter = await callingPaneOf(ctx.sessions, req);
    // `parts`: each feature's New session value by feature id (features/launch.ts). Too big or not JSON: dropped, the start
    // goes on; a value for a feature that isn't on is dropped by the merge.
    const parts = launchOptionsFrom(b.parts);
    // Own-copy sessions (features/own-copies, features/own-copies/copies.ts): New session's "Work in its own copy" row asks for a
    // copy as its part. CodeWorks makes the copy (a git worktree on a new branch) and starts the session in it. Only for a
    // new conversation in a project folder on this server, never for a coordinator; anything else is said in plain words.
    let project = b.project;
    let copy: OwnCopy | undefined;
    const ask = parts && Object.hasOwn(parts, 'own-copies') ? parts['own-copies'] as { copy?: unknown; name?: unknown } | null : null;
    if (parts) delete parts['own-copies'];
    if (ask && typeof ask === 'object' && ask.copy === true && featureOn('own-copies')) {
      if (box !== undefined) return reply.code(400).send({ error: 'Own copies are for sessions on this server.' });
      if (b.resume) return reply.code(400).send({ error: 'An own copy is for a new session; a resumed conversation keeps the folder it ran in.' });
      if (coordinator === true) return reply.code(400).send({ error: "A coordinator session doesn't work in an own copy (its coder works in the project)." });
      try {
        const at = ctx.sessions.folderOf(b.project);
        if (at.kind !== 'project' || !at.project) return reply.code(400).send({ error: 'An own copy is made of a project folder.' });
        const why = ctx.sessions.startWhy(at);
        if (why) return reply.code(403).send({ error: why });
        // A Claude session asking (a helper's start) may make fewer copies (copies.ts MAX_SESSION_COPIES).
        copy = await ownCopies(ctx).make(at.project.path, { ...(typeof ask.name === 'string' && ask.name ? { name: ask.name } : {}), ...(starter ? { bySession: true } : {}) });
        // A folder inside the project starts in the same folder of the copy (when the copy has it).
        const rel = path.relative(at.project.path, at.real);
        const inner = rel && !rel.startsWith('..') && !path.isAbsolute(rel) ? path.join(copy.path, rel) : copy.path;
        project = inner !== copy.path && fs.existsSync(inner) && fs.lstatSync(inner).isDirectory() ? inner : copy.path;
      } catch (err) {
        const code = (err as { statusCode?: number }).statusCode;
        return reply.code(code === 404 || code === 409 || code === 403 ? code : 400).send({ error: (err as Error).message });
      }
    }
    try {
      // A helper's copy stays marked as starting (own-copies tidy() leaves it) until the session runs in it.
      const started = await ctx.sessions.start({ ...(starter ? { starter } : {}), ...(parts && Object.keys(parts).length ? { parts } : {}), ...(copy ? { ownCopy: copy } : {}), project, allowFolder: true, model: b.model, permissionMode: b.permissionMode, prompt: b.prompt, resume: b.resume, name: b.name, snapshot: b.snapshot !== false, remoteControl: b.remoteControl === true, allowBypass: typeof b.allowBypass === 'boolean' ? b.allowBypass : undefined, effort: typeof b.effort === 'string' ? b.effort : undefined, ...(account ? { account } : {}), ...(coordinator !== undefined ? { coordinator } : {}), ...(coordinatorDefault ? { coordinatorDefault: true as const } : {}), ...(box !== undefined ? { box } : {}) });
      if (copy) ownCopies(ctx).started(copy.path);
      return started;
    } catch (err) {
      if (copy) ownCopies(ctx).started(copy.path);
      // The copy made for a start that failed goes again (git only; nothing is in it yet).
      if (copy) { try { await ownCopies(ctx).remove(await ownCopies(ctx).verified(copy.path, { gone: true })); } catch { /* left for the person: it shows in the Own copy tab */ } }
      // CodeWorks' tmux refused the start ("server exited unexpectedly") even after its own repair (services/tmuxHeal.ts):
      // the code tells New session to offer the Fix tmux button (POST /api/tmux/repair below). Resume, Continue, History and
      // the other ways to start show only the words, so they say where the button is.
      if (box === undefined && exitedUnexpectedly(err)) {
        return reply.code(503).send({ error: `tmux, the program CodeWorks runs sessions in, refused the start: it says "server exited unexpectedly", which means it is stuck shutting down, and CodeWorks' own repair didn't clear it. Press Fix tmux: it shows under this message in the New session window (started from anywhere else, open New session on Home and press Start session to see it). (${(err as Error).message.trim().slice(0, 300)})`, code: 'tmux-stuck' });
      }
      const code = (err as { statusCode?: number }).statusCode;
      // A start on a box also says when the box isn't ready (409) or doesn't answer (503). A resume of a conversation that
      // already runs in CodeWorks, or that belongs to a box, is 409 wherever it was asked for.
      return reply.code(code === 404 || code === 409 || (box !== undefined && (code === 502 || code === 503)) ? code : 400).send({ error: (err as Error).message });
    }
  });

  /**
   * The Fix tmux button (New session, when a start failed with "server exited unexpectedly"): CodeWorks' own server repairs
   * its tmux (services/tmuxHeal.ts TmuxHealer.repair): leftover terminal connections of an earlier CodeWorks are ended,
   * and a tmux stuck shutting down with no sessions is ended so the next start makes a fresh one. No Claude session is
   * needed for it. Answers what was done, in plain words (`message`), and `fixed`: tmux answers now.
   */
  app.post('/api/tmux/repair', async (_req, reply) => {
    const healer = ctx.tmuxHealer;
    if (!healer) return reply.code(503).send({ error: "This CodeWorks can't repair tmux (it was started without the repair)." });
    const r = await healer.repair('button');
    return { fixed: r.fixed, stuck: r.stuck, message: r.message, endedClients: r.endedClients.length, serverEnded: r.serverEnded !== null, before: r.before, after: r.after };
  });

  /**
   * Restart a session that wasn't launched with Bypass so it can use it (same conversation; services/sessions.ts).
   * Body: `effort`, the level the owner's window shows for it now (kept across the restart).
   */
  app.post('/api/sessions/:id/restart-bypass', async (req, reply) => {
    // A session on another box is refused at once: nothing is asked of its box, no lock is taken and no screen is read.
    const raw = (req.params as { id: string }).id;
    const onBox = TMUX_NAME.test(raw) ? ctx.sessions.hostOf(raw) ?? ctx.sessions.get(raw)?.host : undefined;
    if (onBox) return reply.code(400).send({ error: bypassOnBoxRefusal(onBox) });
    const { id, t } = await session(raw);
    const v = ctx.sessions.get(id);
    if (!v) return reply.code(404).send({ error: 'Unknown session' });
    if (v.bypassAvailable) return reply.code(409).send({ error: 'This session already allows Bypass: pick it in the Mode menu.' });
    if (v.status === 'working') return reply.code(409).send({ error: 'Claude is working. Restart it when it is idle (or press Stop first).' });
    // A subagent, a background command (a dev server, a long test run) or a /loop would die with the process.
    const busy = ctx.sessions.backgroundWork(id);
    if (busy.length) return reply.code(409).send({ error: backgroundRefusal(busy) });
    const effort = (req.body as { effort?: unknown } | undefined)?.effort;
    if (sessionLocks.has(id)) return reply.code(409).send({ error: 'CodeWorks is busy typing in this session; try again in a moment.' });
    sessionLocks.add(id);
    try {
      const screen = await t.screen(id);
      if (dialogOpen(screen)) return reply.code(409).send({ error: "Claude is asking you something: answer it first, then restart." });
      const box = inputBoxEmpty(screen);
      if (box !== true) return reply.code(409).send({ error: box === false ? "There's unsent text in Claude's input line (Terminal window). Send or clear it first." : "Couldn't find Claude's input line; nothing was restarted." });
      // Asked before the restart: a session restarting itself loses the connection this looks at.
      const byClaude = await callingPaneOf(ctx.sessions, req);
      const r = await ctx.sessions.restartWithBypass(id, (sid) => !!transcriptFor(ctx, sid), { effort: typeof effort === 'string' ? effort : undefined });
      if (!byClaude) ctx.sessions.keepHelper(r.sessionId, 'restarted'); // he restarted it: a helper becomes his
      return r;
    } catch (e) { return reply.code((e as { statusCode?: number }).statusCode === 409 ? 409 : 400).send({ error: (e as Error).message }); } finally { sessionLocks.delete(id); }
  });

  /**
   * The Claude accounts on this box and whether each is signed in (services/accounts.ts): no email, nothing of a login.
   * Also the default start account the owner picked (`default`: '1', '2' or 'room') and the account it means right now
   * (`preferred`; services/accountChoice.ts), which the start pages begin on and a start that names no account uses.
   */
  loadAccountNames(ctx.kv); // The owner's names for the accounts (Settings › Claude accounts)
  const choiceDeps = () => ({ kv: ctx.kv, limits: (id: '1' | '2') => limitsOf(ctx, id), login: (id: '1' | '2') => loginState(id) });
  ctx.sessions.preferredAccount = () => preferredAccount(choiceDeps());
  const accountsPayload = async (force: boolean) => ({
    accounts: await Promise.all(accounts().map(async (a) => {
      const l = await loginState(a.id, force);
      return { id: a.id, name: a.name, loggedIn: l.loggedIn, plan: l.plan };
    })),
    default: readDefaultAccount(ctx.kv),
    preferred: await preferredAccount(choiceDeps()),
  });
  app.get('/api/accounts', async (req) => accountsPayload((req.query as { refresh?: string }).refresh === '1'));

  /** Rename an account (blank = back to the default name). Only the shown name changes, never the account's folder. */
  app.put('/api/accounts/:id/name', async (req, reply) => {
    const id = (req.params as { id: string }).id;
    if (!isAccountId(id) || !accounts().some((a) => a.id === id)) return reply.code(404).send({ error: 'There is no such Claude account on this box.' });
    try { renameAccount(ctx.kv, id, (req.body as { name?: unknown } | undefined)?.name); } catch (e) { return reply.code(400).send({ error: (e as Error).message }); }
    return accountsPayload(false);
  });

  /** Which account new sessions start on: '1' (Main), '2' (claude2) or 'room' (the one with more room left). */
  app.put('/api/accounts/default', async (req, reply) => {
    const v = (req.body as { default?: unknown } | undefined)?.default;
    if (!isDefaultAccount(v)) return reply.code(400).send({ error: "default must be '1', '2' or 'room'" });
    if (v !== '1' && accounts().length < 2) return reply.code(400).send({ error: `There is no second Claude account on this box, so new sessions can only start on ${accountById('1').name}.` });
    ctx.kv.set('defaultAccount', v);
    return accountsPayload(false);
  });

  /**
   * Sign in: a session on that account in ~, for logging in again when a login has expired (Sessions.startSignin).
   * The web opens its tab with the Terminal window. The login state is read afresh while it is open.
   */
  app.post('/api/accounts/:id/signin', async (req, reply) => {
    const id = (req.params as { id: string }).id;
    if (!isAccountId(id)) return reply.code(400).send({ error: 'account must be 1 or 2' });
    try { return await ctx.sessions.startSignin(id); } catch (e) {
      const code = (e as { statusCode?: number }).statusCode;
      return reply.code(code === 404 || code === 409 ? code : 400).send({ error: (e as Error).message });
    }
  });

  /**
   * The sign-in helper (services/signinHelper.ts), for CodeWorks' own sign-in sessions only (404 for any other): whether
   * Claude Code's login prompt waits for a code now, whether something is typed at it, and the sign-in address read off
   * the screen (only Claude's own sign-in hosts). The Terminal window asks every few seconds while it shows one.
   */
  app.get('/api/sessions/:id/signin-helper', async (req, reply) => {
    const id = (req.params as { id: string }).id;
    reply.header('Cache-Control', 'no-store');
    if (!TMUX_NAME.test(id) || !ctx.sessions.signinAccount(id)) return reply.code(404).send({ error: 'Not a CodeWorks sign-in session' });
    try {
      const s = await ctx.sessions.signinScreen(id);
      return { waiting: !!s?.waiting, typed: !!s?.typed, url: s?.url ?? null };
    } catch { return { waiting: false, typed: false, url: null }; }
  });

  /**
   * The sign-in helper's Send: the login code into the waiting prompt, then Enter (Sessions.sendSigninCode). The code is
   * a one-time secret: nothing here logs it, records it as an event or typing, or puts it in an answer or an error.
   */
  app.post('/api/sessions/:id/signin-code', async (req, reply) => {
    const id = (req.params as { id: string }).id;
    reply.header('Cache-Control', 'no-store');
    if (!TMUX_NAME.test(id) || !ctx.sessions.signinAccount(id)) return reply.code(404).send({ error: 'Not a CodeWorks sign-in session' });
    if (sessionLocks.has(id)) return reply.code(409).send({ error: 'CodeWorks is busy typing in this session; try again in a moment.' });
    sessionLocks.add(id);
    try {
      const r = await ctx.sessions.sendSigninCode(id, (req.body as { code?: unknown } | undefined)?.code);
      return r.ok ? { ok: true } : reply.code(r.status).send({ error: r.error });
    } catch {
      return reply.code(502).send({ error: "Couldn't type into the sign-in session. Look at the Terminal window, or paste the code there with Ctrl+V." });
    } finally { sessionLocks.delete(id); }
  });

  /**
   * Move a running session to the other Claude account: the same conversation restarted there, the way Restart with
   * Bypass restarts it, with the same checks first (services/sessions.ts moveAccount). Body: `effort`, as restart-bypass.
   */
  app.post('/api/sessions/:id/move-account', async (req, reply) => {
    const raw = (req.params as { id: string }).id;
    const onBox = TMUX_NAME.test(raw) ? ctx.sessions.hostOf(raw) ?? ctx.sessions.get(raw)?.host : undefined;
    if (onBox) return reply.code(400).send({ error: `This session runs on ${onBox}, which uses its own Claude login; only sessions on ${boxName()} can move between accounts.` });
    const { id, t } = await session(raw);
    const v = ctx.sessions.get(id);
    if (!v) return reply.code(404).send({ error: 'Unknown session' });
    if (v.status === 'working') return reply.code(409).send({ error: 'Claude is working. Move it when it is idle (or press Stop first).' });
    const busy = ctx.sessions.backgroundWork(id);
    if (busy.length) return reply.code(409).send({ error: backgroundRefusal(busy) });
    const effort = (req.body as { effort?: unknown } | undefined)?.effort;
    if (sessionLocks.has(id)) return reply.code(409).send({ error: 'CodeWorks is busy typing in this session; try again in a moment.' });
    sessionLocks.add(id);
    try {
      const screen = await t.screen(id);
      if (dialogOpen(screen)) return reply.code(409).send({ error: 'Claude is asking you something: answer it first, then move it.' });
      const inBox = inputBoxEmpty(screen);
      if (inBox !== true) return reply.code(409).send({ error: inBox === false ? "There's unsent text in Claude's input line (Terminal window). Send or clear it first." : "Couldn't find Claude's input line; nothing was moved." });
      const byClaude = await callingPaneOf(ctx.sessions, req); // before the move, as for a restart
      const r = await ctx.sessions.moveAccount(id, (sid) => !!transcriptFor(ctx, sid), { effort: typeof effort === 'string' ? effort : undefined });
      if (!byClaude) ctx.sessions.keepHelper(r.sessionId, 'restarted');
      return r;
    } catch (e) { return reply.code((e as { statusCode?: number }).statusCode === 409 ? 409 : 400).send({ error: (e as Error).message }); } finally { sessionLocks.delete(id); }
  });

  app.delete('/api/sessions/:id', async (req) => {
    const raw = (req.params as { id: string }).id;
    // A box session closes through Sessions.kill even when its box is off the list or down: kill knows what to do then
    // (forget it, or leave it as it is and say the box can't be reached).
    const id = TMUX_NAME.test(raw) && ctx.sessions.hostOf(raw) ? raw : (await session(raw)).id;
    await ctx.sessions.kill(id);
    return { ok: true };
  });

  /** Composer: paste text (bracketed) and optionally press Enter. */
  app.post('/api/sessions/:id/input', async (req, reply) => {
    const { id, t } = await session((req.params as { id: string }).id);
    const { text, submit, raw, auto, answer, word, consoleJobs } = (req.body ?? {}) as { text?: string; submit?: boolean; raw?: boolean; auto?: boolean; answer?: boolean; word?: boolean; consoleJobs?: unknown };
    if (typeof text !== 'string') return reply.code(400).send({ error: 'text is required' });
    // One thing types into a session at a time (Mode, Effort, Compact and answering a question hold the same lock). Wait
    // for one that is finishing (an answer click still confirming, say) rather than turning the message away.
    for (let waited = 0; sessionLocks.has(id) && waited < 8000; waited += 100) await new Promise((r) => setTimeout(r, 100));
    if (sessionLocks.has(id)) return reply.code(409).send({ error: sessionLockWhy.get(id) === 'handoff' ? 'CodeWorks is clearing this session for the handoff (/clear, then the handoff file). Your message is still in the box; try again in a few seconds.' : 'CodeWorks is busy typing in this session (a setting change or an answer). Your message is still in the box; try again in a moment.' });
    sessionLocks.add(id);
    try {
      // Only ever type into Claude's input line: Send dismisses a question or prompt covering it (submit.ts). `raw` is a
      // paste or drop aimed at the Terminal window itself, which goes wherever the terminal's cursor is, as typing would.
      // Enter only once the paste has settled and nothing else has come up, and again if the text is still there (submit.ts).
      // Up next's jobs go through the same sendText (services/upNext.ts).
      // `auto`: CodeWorks wrote the words (the Handoff prompt): not "the session the owner last typed in" for Continue last (lastUsed.ts).
      // `sent`: the owner's own words go to Claude as a message (a fresh handoff waiting on this session is then called off).
      // A Claude session typing into a helper it opened isn't the owner typing: to the rest of CodeWorks it is `auto`.
      const notHim = auto === true || !!(await callingPaneOf(ctx.sessions, req));
      noteTyped(id, Date.now(), { auto: notHim, sent: submit === true });
      // A question picker over the input line never leaves the owner's message unsent (services/pickerReply.ts): his words
      // become its answer when it has a box for them, else it is closed ("Chat about this", or Esc) and the message goes.
      // `note` says which. Commands, messages to an agent, ready-made messages and `answer: false` (the Interview window's
      // change and planning messages) are never typed in as an answer.
      if (submit === true && raw !== true) {
        const past = await sendPastPicker(t, id, text, {
          answer: mayAnswer(text, { auto: auto === true, answer }),
          hold: async (min) => (ctx.sessions.hostOf(id) ? null : (await ctx.termSizes?.hold(id, min)) ?? null),
        });
        if (past) {
          if (!past.ok) return reply.code(409).send({ error: past.error });
          ctx.sessions.markAnswered(id);
          return past.sent ? { ok: true, dismissed: true, how: past.how, note: past.note }
            : { ok: true, dismissed: true, how: past.how, note: past.note, sent: false, warning: `${past.note} But your message is in Claude's input line and didn't send. Look at the Terminal window.` };
        }
      }
      // The owner's own words going to Claude as a message while a console job's card showed (`consoleJobs`): not a ready-made
      // one (auto), not the Interview window's change or planning message (answer: false), not one holding text CodeWorks put
      // in the box (word: false), not a paste aimed at the terminal, not an answer typed into a question (above). Kept before
      // they are typed, so his go-ahead counts when the session reports getting them; taken back if they don't send
      // (services/ownerWord.ts).
      const his = submit === true && !notHim && raw !== true && answer !== false && word !== false;
      const own = his ? noteOwnerSent(id, text, consoleJobs) : null;
      // The same message as his order (card or no card): a console job the session asks for while working on it approves
      // itself (services/consoleJobs.ts notePrompt).
      const order = his ? noteOwnerOrder(id, text) : null;
      const drop = () => { dropOwnerSent(id, own); dropOwnerOrder(id, order); };
      const r = await sendText(t, id, text, { submit: submit === true, dismiss: submit === true, raw: raw === true }).catch((e: unknown) => { drop(); throw e; });
      if (!r.ok || !r.sent) drop();
      if (!r.ok) return reply.code(409).send({ error: r.error });
      ctx.sessions.markAnswered(id);
      return r.sent ? { ok: true, dismissed: r.dismissed } : { ok: true, dismissed: r.dismissed, sent: false, warning: "Your message is in Claude's input line but didn't send (Claude may have opened a question or prompt first). Look at the Terminal window." };
    } finally { sessionLocks.delete(id); }
  });

  app.post('/api/sessions/:id/keys', async (req, reply) => {
    const { id, t } = await session((req.params as { id: string }).id);
    const { keys, expect } = (req.body ?? {}) as { keys?: string[]; expect?: string };
    if (!Array.isArray(keys) || keys.length === 0 || keys.length > 20 || !keys.every((k) => ALLOWED_KEYS.has(k))) {
      return reply.code(400).send({ error: 'keys must be a short list of allowed key names' });
    }
    // Answer buttons send the prompt they were labelled from; refuse if the screen now shows a different prompt,
    // so a click can never land on a newer question than the one the owner read.
    // Keys that answer a prompt (anything but Escape / Ctrl+C / arrows) must carry it while one is on screen.
    let trustNo = false;
    if (typeof expect === 'string' || keys.some((k) => ANSWER_KEYS.has(k))) {
      const screen = await t.screen(id);
      const p = parsePrompt(screen);
      // A question picker (AskUserQuestion) is answered through /ask, which checks it; raw keys could pick blindly.
      if (typeof expect !== 'string' && parseAsk(screen)) return reply.code(409).send({ error: 'Claude is asking a question: answer it in the Conversation window.' });
      if (typeof expect !== 'string' && p.choices.length) return reply.code(409).send({ error: 'Claude is asking a question: read it before answering.', signature: p.signature });
      if (typeof expect === 'string' && p.signature !== expect) return reply.code(409).send({ error: 'The question changed. Look again before answering.', signature: p.signature });
      // No choices were read and Claude is at work: there's nothing to answer, and Esc would stop it.
      if (expect === '' && claudeWorking(screen)) return reply.code(409).send({ error: "Claude is working, so there's no question to cancel." });
      // Claude Code's folder-trust question is answered by moving its highlight (Up/Down) and then Enter, and its list
      // wraps around: only the exact keys of one of its answers, as the screen shows it now, may go, so keys worked out
      // from an older screen never land on "No, exit".
      if (isTrustPrompt(p)) {
        const chosen = p.choices.find((c) => c.keys?.length === keys.length && c.keys.every((k, i) => k === keys[i]));
        if (!chosen) return reply.code(409).send({ error: 'The question changed. Look again before answering.', signature: p.signature });
        // Its "No" closes Claude Code (or carries on without permissions): the session then ends as done, not as a crash.
        trustNo = chosen.key === 'trust-no';
      }
    }
    noteTyped(id, Date.now(), { auto: !!(await callingPaneOf(ctx.sessions, req)) });
    await t.sendKeys(id, keys);
    if (trustNo) ctx.sessions.noteTrustDeclined(id);
    ctx.sessions.markAnswered(id);
    return { ok: true };
  });

  /**
   * Two sessions in one folder (services/folderMates.ts). New session and Resume ask which other sessions are running
   * where they are about to start: `folder` (a full path), `box` (a box id; left out for this server) and `except` (the
   * conversation being resumed, which isn't "another" session). Only says what it finds; it never refuses a start.
   */
  app.get('/api/sessions-in-folder', async (req, reply) => {
    const q = req.query as { folder?: unknown; box?: unknown; except?: unknown };
    if (typeof q.folder !== 'string' || !path.isAbsolute(q.folder)) return reply.code(400).send({ error: 'folder must be a full path (starting with /)' });
    const box = typeof q.box === 'string' && q.box && q.box !== 'local' ? q.box : undefined;
    const except = typeof q.except === 'string' && q.except ? [q.except] : [];
    const { mates } = folderMates({ db: ctx.db, sessions: ctx.sessions.list(), roots: scanRootsOf(ctx.settings.get()), cwd: q.folder, host: box, except });
    return { mates };
  });

  /**
   * The worksheet's "Also here" note: the other sessions running in this session's folder, the files each changed in the
   * last hour, this session's own, and the files both sides changed. `:id` is the session id or its tmux name.
   */
  app.get('/api/sessions/:id/mates', async (req, reply) => {
    const v = ctx.sessions.get((req.params as { id: string }).id);
    if (!v) return reply.code(404).send({ error: 'Unknown session' });
    return matesOfSession({ db: ctx.db, sessions: ctx.sessions.list(), roots: scanRootsOf(ctx.settings.get()), v });
  });

  /** What the pane shows right now (plain text): used to display the dialog behind the quick-response bar. */
  app.get('/api/sessions/:id/screen', async (req) => {
    const { id, t } = await session((req.params as { id: string }).id);
    return { text: await t.screen(id) };
  });

  /**
   * The question open on this session's screen, for a card that lost it or never got it (services/openAsk.ts), and whether
   * a picker shows at all (`picker`: one nobody can read is still a question). A session on this box whose hooks missed
   * the question (a restart, hooks refused) is raised to needs-you from here, and put back when the picker goes.
   */
  app.get('/api/sessions/:id/open-ask', async (req) => {
    const { id, t } = await session((req.params as { id: string }).id);
    const screen = await t.screen(id);
    const v = ctx.sessions.get(id);
    const picker = pickerOnScreen(screen);
    const ask = v ? openAskOf(ctx, v.id, screen) : null;
    if (v) ctx.sessions.noteAskOnScreen(v.id, picker ? ask?.questions[0]?.question ?? '' : null);
    return { ask, picker };
  });

  /** A question card says which state it went into (services/cardLog.ts: state names only, nothing off the screen). */
  app.post('/api/sessions/:id/card-state', async (req, reply) => {
    const b = (req.body ?? {}) as { state?: unknown; from?: unknown; source?: unknown };
    if (typeof b.state !== 'string') return reply.code(400).send({ error: 'state is required' });
    return { ok: logCardState({ tmux: (req.params as { id: string }).id, state: b.state, from: typeof b.from === 'string' ? b.from : undefined, source: typeof b.source === 'string' ? b.source : undefined }) };
  });

  app.get('/api/sessions/:id/scrollback', async (req, reply) => {
    const { id, t } = await session((req.params as { id: string }).id);
    const text = await t.capture(id, 10000, false);
    reply.header('Content-Disposition', `attachment; filename="${id}-${new Date().toISOString().replace(/[:.]/g, '-')}.txt"`);
    return reply.type('text/plain; charset=utf-8').send(text);
  });

  /** Image paste/drop: save in the session's uploads folder (uploadDirFor) and return the path to insert. */
  app.post('/api/sessions/:id/upload', async (req, reply) => {
    const { id } = await session((req.params as { id: string }).id);
    const refused = boxFilesRefusal(id);
    if (refused) return reply.code(409).send({ error: refused });
    const view = ctx.sessions.get(id);
    const tmuxInfo = (await ctx.tmux.list().catch(() => [])).find((s) => s.name === id);
    const cwd = view?.cwd || tmuxInfo?.cwd;
    if (!cwd) return reply.code(400).send({ error: 'Unknown working folder for this session' });
    const file = await req.file();
    if (!file) return reply.code(400).send({ error: 'No file' });
    const ext = IMAGE_EXT[file.mimetype];
    if (!ext) return reply.code(415).send({ error: `Only images can be pasted (got ${file.mimetype})` });
    let dir: string;
    try { dir = uploadDirFor(ctx, view, cwd); } catch (e) { file.file.resume(); throw e; }
    const name = `paste-${new Date().toISOString().replace(/[:.]/g, '-')}-${crypto.randomBytes(3).toString('hex')}.${ext}`;
    const dest = path.join(dir, name);
    const buf = await file.toBuffer();
    fs.writeFileSync(dest, buf, { flag: 'wx' });
    return { path: dest, bytes: buf.length };
  });
}
