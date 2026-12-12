/**
 * Free-licence code check: the rules Opengrep runs, written from scratch for this stack (PHP, JavaScript,
 * TypeScript, Python). None is copied or adapted from Semgrep's registry (its rules licence forbids shipping them). They are
 * kept here as text so the build needs no extra files and a run writes them to a private folder. Every rule has a plain
 * "why this matters" sentence in RULE_INFO; a finding's words come from that table, never from Opengrep's output.
 *
 * Not yet run against a real Opengrep (none is pinned or installed in this build): the YAML is checked for shape by
 * server/test/features/code-check.test.ts, and the sample files in server/test/fixtures/code-check/ are the opt-in test that
 * runs it when a binary is present.
 */

export const RULE_PREFIX = 'cw-';

export interface RuleInfo { id: string; title: string; why: string }

export const RULE_INFO: readonly RuleInfo[] = [
  { id: 'cw-php-eval', title: 'Code run from a string (eval)', why: 'eval runs whatever text it is given as code, so any visitor-controlled text in it takes over the site.' },
  { id: 'cw-php-unserialize-request', title: 'Request data unserialized', why: 'unserialize on data a visitor controls can run code the visitor chose; use json_decode instead.' },
  { id: 'cw-php-sql-join', title: 'SQL built by joining a value into the text', why: 'A value that comes from a visitor can change what the query does (SQL injection); use a prepared statement with placeholders.' },
  { id: 'cw-php-echo-request', title: 'Request input printed without escaping', why: 'Printing what a visitor sent lets them put their own script into the page (cross-site scripting); wrap it in htmlspecialchars().' },
  { id: 'cw-php-include-request', title: 'A file included by a request value', why: 'Including a file named by the visitor lets them run any file on the server; choose from a fixed list instead.' },
  { id: 'cw-php-weak-password-hash', title: 'md5 or sha1 used on a password', why: 'md5 and sha1 are fast to guess against; store passwords with password_hash (PHP) instead.' },
  { id: 'cw-php-password-constant', title: 'A password written into the code', why: 'A password in the code is in every copy and backup of it; keep it in a file outside the web folder or the server settings.' },
  { id: 'cw-js-eval', title: 'Code run from a string (eval)', why: 'eval runs whatever text it is given as code, so any outside text in it takes over the page or the program.' },
  { id: 'cw-js-inner-html', title: 'innerHTML assigned', why: 'Setting innerHTML from text that is not fully yours lets that text run script in the page; use textContent, or build elements.' },
  { id: 'cw-js-dangerous-html', title: 'dangerouslySetInnerHTML used', why: "It puts raw HTML in the page without React's protection; make sure the text is cleaned first, or avoid it." },
  { id: 'cw-js-shell-template', title: 'A shell command built from a variable', why: 'A variable inside a shell command can carry extra commands (command injection); pass the arguments as a list instead.' },
  { id: 'cw-py-shell', title: 'A shell command run through the shell', why: 'Running text through the shell lets a value add extra commands (command injection); pass the arguments as a list without shell=True.' },
];

export const RULE_IDS: readonly string[] = RULE_INFO.map((r) => r.id);

/** The rules file, in Opengrep's (Semgrep-compatible) rule format. */
export const RULES_YAML = `rules:
  - id: cw-php-eval
    languages: [php]
    severity: WARNING
    message: eval used
    pattern: eval(...)
  - id: cw-php-unserialize-request
    languages: [php]
    severity: ERROR
    message: unserialize of request data
    pattern-either:
      - pattern: unserialize($_GET[...])
      - pattern: unserialize($_POST[...])
      - pattern: unserialize($_REQUEST[...])
      - pattern: unserialize($_COOKIE[...])
  - id: cw-php-sql-join
    languages: [php]
    severity: ERROR
    message: SQL joined from a value
    patterns:
      - pattern-regex: '(?:mysqli_query|mysql_query|pg_query)\\s*\\([^;]{0,200}?(?:\\$_(?:GET|POST|REQUEST|COOKIE)\\b|"\\s*\\.\\s*\\$)'
      - pattern-not-regex: '(?:intval|real_escape_string|prepare)'
  - id: cw-php-echo-request
    languages: [php]
    severity: WARNING
    message: request input printed
    patterns:
      - pattern-regex: '\\becho\\b[^;]{0,120}\\$_(?:GET|POST|REQUEST|COOKIE)\\b'
      - pattern-not-regex: '(?:htmlspecialchars|htmlentities|intval|json_encode)'
  - id: cw-php-include-request
    languages: [php]
    severity: ERROR
    message: include of a request value
    pattern-regex: '\\b(?:include|require)(?:_once)?\\b[^;]{0,100}\\$_(?:GET|POST|REQUEST|COOKIE)\\b'
  - id: cw-php-weak-password-hash
    languages: [php]
    severity: WARNING
    message: md5 or sha1 on a password
    patterns:
      - pattern-either:
          - pattern: md5($X)
          - pattern: sha1($X)
      - metavariable-regex:
          metavariable: $X
          regex: '(?i).*pass'
  - id: cw-php-password-constant
    languages: [php]
    severity: WARNING
    message: password written into the code
    pattern-regex: '(?i)\\bdefine\\s*\\(\\s*["''][A-Z_]{0,20}PASS(?:WORD)?[A-Z_]{0,20}["'']\\s*,\\s*["''][^"''\\s$]{4,60}["'']'
  - id: cw-js-eval
    languages: [javascript, typescript]
    severity: WARNING
    message: eval used
    pattern: eval(...)
  - id: cw-js-inner-html
    languages: [javascript, typescript]
    severity: WARNING
    message: innerHTML assigned
    patterns:
      - pattern: $EL.innerHTML = $X
      - pattern-not: $EL.innerHTML = "..."
  - id: cw-js-dangerous-html
    languages: [generic]
    severity: WARNING
    message: dangerouslySetInnerHTML used
    pattern-regex: '\\bdangerouslySetInnerHTML\\b'
  - id: cw-js-shell-template
    languages: [javascript, typescript]
    severity: ERROR
    message: shell command built from a variable
    pattern-either:
      - pattern: exec(\`...\${$X}...\`)
      - pattern: execSync(\`...\${$X}...\`)
      - pattern: exec("..." + $X)
      - pattern: execSync("..." + $X)
  - id: cw-py-shell
    languages: [python]
    severity: ERROR
    message: shell command run through the shell
    pattern-either:
      - pattern: os.system(...)
      - pattern: subprocess.$F(..., shell=True, ...)
`;
