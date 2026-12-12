/**
 * The owner's own word on a console job. While a session's
 * console job waits for him, a message of his to that session that tells it to go ahead approves the job, as the card's
 * Approve button would; a clear no declines it; a "wait" or "not yet", a mixed message, or anything else leaves the card as
 * it is. It leans towards approving: a go-ahead anywhere in the message counts ("go", "do it", "go ahead", "yes",
 * "approved", "run it", "go do the console job", inside a longer sentence too), unless the message also says no, stop or
 * wait. A question doesn't approve on a bare "ok" or "yes" (it asks, it doesn't say), only on a plain request ("can you go
 * ahead?"). Which job: the ones it names (k3), else the only one waiting (services/consoleJobs.ts byWord decides that).
 *
 * This only reads the words. Whether they really are the owner's (a message he sent from CodeWorks, after the job was asked
 * for) is services/ownerWord.ts's part, and the bridge mod's UserPromptSubmit hook is what reports them.
 */

export type WordVerdict = 'approve' | 'decline' | 'hold' | null;
export interface ConsoleWord { verdict: WordVerdict; ids: string[] }

/**
 * Messages CodeWorks writes for him (Fix with Claude, a Pick, a question card's answers, an Interview change, Logcat
 * lines, the style check, a Future idea, a Handoff): never a word about the job, even when he adds a line and sends it.
 * (Text CodeWorks puts in the box doesn't count at all, services/ownerWord.ts; this is the backstop.)
 */
const CODEWORKS_MESSAGE = /^\s*(?:fix this error from codeworks' error inbox|i picked |my answers to your questions:|i'm changing my answer to |i'm sending lines from the phone's log|read docs\/style\.md|let's work on this idea from future ideas:|handoff, please)/im;

/** The job ids a message names: k3, K12 (not k8s, not ok3). */
const ID = /\bk(\d{1,6})\b/g;

/** Asking to skip the asking is a go-ahead itself: "don't ask, just do it", "no need to check with me", "stop asking". */
const SKIP_ASKING = /\b(?:don'?t|do not|no need to|you don'?t need to|stop|quit|without|never)\s+(?:even\s+)?(?:ask(?:ing)?|wait(?:ing)?|check(?:ing)?|bother(?:ing)?|confirm(?:ing)?|question(?:ing)?)(?:\s+(?:me|with me|first|again|anymore|any more))*\b/g;
/** Phrases with a "no" that isn't one. */
const NOT_A_NO = /\b(?:no (?:problem|worries|doubt|matter|question about it|excuses|more questions|questions(?: asked)?|need for (?:a )?(?:card|button|click)s?)|no-brainer|no brainer)\b/g;
/** A go-ahead turned round: "don't do it", "not approved", "do not go", "never mind". */
const NEGATED_GO = /\b(?:don'?t|do not|not|never|no)\s+(?:approve[ds]?|approving|go(?:\s+ahead)?|do (?:it|that|this|the (?:console )?job)|run (?:it|that|this)|proceed|start(?: it)?|yet|now)\b|\bnever ?mind\b/g;
/** Wait, not now: the card stays as it is. */
const HOLD = /\b(?:wait|hold (?:on|off|up|it)|hang on|not yet|not now|pause|later|stop|until|till|unless|before (?:you|we|i)|one (?:sec|second|minute|moment)|give me a (?:sec|second|minute|moment)|let me (?:check|look|think|see))\b|__no__ yet\b/;
/** A clear no, anywhere in the message: said to the job ("decline it", "cancel the job"), or a go-ahead turned round. */
const DECLINE = /\b(?:i (?:decline|deny|reject|refuse)|decline (?:it|that|this|them|the (?:console )?job)|(?:deny|reject|refuse|cancel|abort|scrap|kill|nix) (?:it|that|this|the (?:console )?job)|not approving)\b|__no__/;
/**
 * A no that is only clear when it is what a short message says first ("no", "nope, not that one", "declined", "please
 * don't"): further in, or in a long message, it may be about anything ("Google denied the request").
 */
const LEADING_NO = /^(?:(?:please|just|ok|okay|so|then|oh|well|um|uh|hmm|sorry|i said)[\s,.]+)*(?:no|nope|nah|don'?t|do not|never|declined?|deny|denied|reject(?:ed)?|refused?|cancel(?:l?ed)?|abort|negative|nix)\b/;
/** Words at most in a message whose first word is a no. */
const SHORT = 12;
/** Go-aheads that hold in a polite request too ("can you go ahead?"). */
const STRONG_GO = /\b(?:approved?|approving|i approve|go ahead|go for it|go(?: and)? do|go run|go on|do (?:it|that|this|the (?:console )?job|the job|it now)|run (?:it|that|this|the (?:console )?job)|proceed|carry on|continue|keep going|start (?:it|the (?:console )?job|that)|execute(?: it)?|make it so|send it|ship it|let'?s (?:go|do (?:it|this))|hit it|get (?:it|that) done|permission granted|(?:you have|you've got|you got|i give you|i give) my (?:word|approval|permission|ok|okay|blessing|go-?ahead|consent)|my word|green ?light|greenlit|it'?s approved|is approved|good to go)\b|__go__/;
/** Go-aheads that are a "yes" only when said, not asked. */
const WEAK_GO = /\b(?:go|yes|yep|yeah|yup|yea|ok|okay|lgtm|sounds good|looks good)\b|👍|✅/;
/** The same at the start of a sentence only ("sure, do it", "fine"), since "make sure" and "it's fine now" aren't. */
const WEAK_LEAD = /^(?:sure|fine|alright|all right|absolutely|definitely|certainly|ya)\b/;
/** A whole message that is one of these says yes too. */
const ALONE_GO = /^(?:k|kk|y|ye|yass?|do|go+|ok+)$/;
/** A sentence that asks, with or without its question mark ("ok so what does step 2 do"). */
const QUESTION_START = /^(?:(?:ok|okay|so|and|but|hmm|um|well|wait)[\s,]+)*(?:what|why|how|which|who|whose|where|when|does|did|do (?:you|i|we)|is|are|was|were|should|shall|can (?:i|we)|could (?:i|we)|may i|will (?:it|this|that)|would (?:it|this|that)|have you|has it)\b/;
/** A polite request: a question that asks Claude to do it. */
const REQUEST = /\b(?:can|could|would|will) you\b|\bplease\b/;

/**
 * What the owner typed himself, as far as the text shows: code (fenced or `inline`) and quoted or data lines (a Pick's
 * "| …" lines, "> …" quotes) taken out, since those are page, log or code text that only rides along; each line ends a
 * sentence. (CodeWorks' own inserted messages don't count at all: services/ownerWord.ts.)
 */
function ownText(text: string): string {
  return text.replace(/```[\s\S]*?(?:```|$)/g, '\n').replace(/`[^`\n]*`/g, ' ')
    .split(/\r?\n/).filter((l) => !/^\s*[|>]/.test(l)).map((l) => l.trim()).filter(Boolean)
    .map((l) => (/[.!?;]$/.test(l) ? l : `${l}.`)).join(' ');
}

/** The words of a message, for reading: lower case, curly quotes made straight, ids taken out, spaces closed up. */
function plain(text: string): string {
  return text.toLowerCase().replace(/[‘’ʼ]/g, "'").replace(/[“”]/g, '"').replace(ID, ' ').replace(/\s+/g, ' ').trim();
}

/** What a message from the owner says about the console job waiting on its session (see the top of this file). */
export function consoleWord(text: unknown): ConsoleWord {
  if (typeof text !== 'string') return { verdict: null, ids: [] };
  const raw = text.trim();
  // A command (/compact) or a shell line (!ls) is not a word about the job.
  // A CodeWorks message anywhere at a line's start counts as one, also behind an "@agent-x " prefix or a line of his own.
  if (!raw || raw.length > 4000 || /^[/!]/.test(raw) || CODEWORKS_MESSAGE.test(raw.replace(/^@agent-\S+\s+/, '').replace(/[\u2018\u2019]/g, "'"))) return { verdict: null, ids: [] };
  const own = ownText(raw);
  const ids = [...new Set([...own.toLowerCase().matchAll(ID)].map((m) => `k${Number(m[1])}`))];
  let t = plain(own);
  // "not yet" and "never approve …" (a rule for later, not a no to this job) wait; the rest of the turned-round go-aheads are a no.
  t = t.replace(SKIP_ASKING, ' __go__ ').replace(NOT_A_NO, ' ').replace(NEGATED_GO, (m) => (/^(?:not|no) (?:yet|now)$|^never (?!mind)/.test(m) ? ' not yet ' : ' __no__ ')).replace(/\s+/g, ' ').trim();
  const words = t.replace(/__(?:go|no)__/g, 'x').split(/[^a-z0-9'_]+/).filter(Boolean);
  if (HOLD.test(t)) return { verdict: 'hold', ids };
  // Sentences that ask: a bare yes in one is a question, not an answer. A plain request ("can you go ahead?") still says go.
  const sentences = t.split(/(?<=[.!?;\n])/).map((s) => s.trim()).filter(Boolean);
  let go = !t.includes('?') && ALONE_GO.test(t.replace(/[^a-z]/g, ''));
  if (!t) return { verdict: null, ids };
  for (const s of sentences) {
    const asks = s.endsWith('?') || QUESTION_START.test(s);
    if (STRONG_GO.test(s) && (!asks || REQUEST.test(s) || /__go__/.test(s))) go = true;
    else if (!asks && (WEAK_GO.test(s) || WEAK_LEAD.test(s))) go = true;
  }
  const no = DECLINE.test(t) || (words.length <= SHORT && LEADING_NO.test(t));
  if (no) return { verdict: go ? null : 'decline', ids };
  return { verdict: go ? 'approve' : null, ids };
}

/** A whole message that only says thanks or "got it": no order. */
const ACK = /^(?:(?:thanks?|thank you|thx|ty|cool|nice|great|awesome|perfect|got it|i see|understood|noted|good night|night|good job|well done)\b[\s,.!]*)+$/;
/** Telling it to keep away from something: the message is no blanket order (a job then still waits for the card). */
const LEAVE_ALONE = /\bleave\b.{0,80}\balone\b|\b(?:don'?t|do not|never)\s+(?:touch|use|start|open|do|run|go|make|change|create|set|turn|enable)\b/;
/** A sentence that tells it to do something: an action word first (after fillers such as "please", "now", "I want you to"). */
const ACTION_START = /^(?:(?:please|pls|now|ok|okay|so|then|and|also|just|next|first|alright|right|yes|yeah|go ahead and|i want you to|i need you to|you need to|you should|we need to|let'?s)[\s,]+)*(?:fix|start|set|setup|make|add|build|create|run|do|go|turn|enable|disable|install|update|upgrade|change|remove|delete|deploy|get|put|open|check|finish|try|use|configure|rotate|sign|log|connect|write|move|copy|rename|restart|redo|repair|handle|look|find|clean|test|ship|push|commit|merge|rent|register|generate|renew|reset|apply|replace|edit|activate|grant|give|send|launch|switch|link|hook|wire|migrate|upload|download|publish|release|post|request|ask|work)\b/;

/**
 * Whether a message of his reads as an order to do something: then a console job the session asks for while working on it needs no second yes. It counts when a
 * sentence starts with an action ("fix the sign-in page", "start a console job and ...", "please set up the key"), asks for
 * one politely ("can you fix the sign-in page?"), or is a go-ahead (consoleWord's 'approve': "go", "yes", "do it", "looks good"). Never one that says
 * no, stop, wait or not yet (consoleWord's 'decline' and 'hold'), one that tells it to leave something alone or not to
 * touch it, a thanks or "got it", a plain statement ("I'm going to bed"), a question that asks nothing of it ("why is the
 * sign-in page broken?"), a CodeWorks message or a command: a job raised then still waits for the card.
 */
export function readsAsOrder(text: unknown): boolean {
  if (typeof text !== 'string') return false;
  const raw = text.trim();
  if (!raw || raw.length > 4000 || /^[/!]/.test(raw) || CODEWORKS_MESSAGE.test(raw.replace(/^@agent-\S+\s+/, '').replace(/[‘’]/g, "'"))) return false;
  const w = consoleWord(raw);
  if (w.verdict === 'hold' || w.verdict === 'decline') return false;
  // A message to a named agent ("@agent-helper fix the sign-in page"): the order is what follows the name.
  const t = plain(ownText(raw.replace(/^@agent-\S+\s+/, '')));
  if (!t || ACK.test(t) || LEAVE_ALONE.test(t)) return false;
  if (w.verdict === 'approve') return true;
  const sentences = t.split(/(?<=[.!?;\n])/).map((x) => x.trim()).filter((x) => /[a-z0-9]/.test(x));
  return sentences.some((x) => {
    const asks = x.endsWith('?') || QUESTION_START.test(x);
    if (asks) return REQUEST.test(x);
    return STRONG_GO.test(x) || REQUEST.test(x) || x.split(/,\s*|\s+(?:and|then)\s+/).some((c) => ACTION_START.test(c.trim()));
  });
}
