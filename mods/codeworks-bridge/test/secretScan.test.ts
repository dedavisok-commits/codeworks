import { expect, mock, test } from 'claude-code/testing'
import { gitActions } from '../hooks/parts/secretScan.ts'

/**
 * Secret scan on the way out: the reader of git commit and git push (hooks/parts/secretScan.ts) and the hold as a session
 * runs it, with the whole mod loaded (so its PreToolUse matcher must not clash). Server side: server/test/features/secret-scan.test.ts.
 */

type Req = { path: string; body: Record<string, unknown> }
type Fake = { reqs: Req[]; answer: Record<string, unknown>; features?: string[]; ran?: number; down?: boolean; off?: boolean }

function fakeCodeWorks(on: unknown, f: Fake) {
  const clock = mock.clock(on as never, { now: Date.UTC(2026, 10, 9, 3, 0) })
  const o = on as (e: string, h: (...a: any[]) => unknown) => void // eslint-disable-line @typescript-eslint/no-explicit-any
  o('fs.read', async (_$: unknown, e: { path: string }) => { throw new Error(`ENOENT: ${e.path}`) })
  o('session.id', async () => ({ value: 'sess-sec-0001' }))
  o('session.cwd', async () => ({ value: '/srv/projects/test' }))
  o('http.fetch', async (_$: unknown, e: { url: string; init?: { body?: string } }) => {
    const path = new URL(e.url).pathname
    const body = e.init?.body ? JSON.parse(e.init.body) : {}
    f.reqs.push({ path, body })
    if (f.down && path.startsWith('/api/mod/secret-scan/')) throw new Error('ECONNREFUSED')
    if (f.off && path.startsWith('/api/mod/secret-scan/')) return { value: { status: 404, ok: false, headers: { 'x-codeworks-feature-off': 'secret-scan' }, text: JSON.stringify({ error: 'Not found', featureOff: 'secret-scan' }) } }
    let json: Record<string, unknown> = { ok: true, events: 1 }
    if (path === '/api/mod/features') json = { on: f.features ?? ['secret-scan'] }
    else if (path === '/api/mod/checklist') json = { file: null }
    else if (path.startsWith('/api/mod/secret-scan/')) json = f.answer
    return { value: { status: 200, ok: true, headers: {}, text: JSON.stringify(json) } }
  })
  o('classic.PreToolUse', async () => ({}))
  o('tool.call', async () => { f.ran = (f.ran ?? 0) + 1; return { result: { text: 'ran' } } })
  return clock
}
const bash = (x: any, command: string) => x.tool.call({ tool: 'Bash', command }) // eslint-disable-line @typescript-eslint/no-explicit-any
const calls = (f: Fake) => f.reqs.filter(q => q.path === '/api/mod/secret-scan/check')
const acts = (c: string) => gitActions(c).acts.filter(a => a.action !== 'alias').map(a => `${a.action}${a.all ? '+all' : ''}`)
const aliases = (c: string) => gitActions(c).acts.filter(a => a.action === 'alias').map(a => a.name)

test('reads the commits and pushes a command runs, however it is wrapped', () => {
  const cases: Array<[string, string[]]> = [
    ['git commit -m "x"', ['commit']], ['git commit -am "x"', ['commit+all']], ['git commit --all -m x', ['commit+all']], ['git commit --amend --no-edit', ['commit']],
    ['git commit src/a.php -m x', ['commit+all']], ['git commit -m "-a thing"', ['commit']], ['git commit -F msg.txt', ['commit']], ['git commit --only f', ['commit+all']],
    ['git push', ['push']], ['git push origin main --force', ['push']], ['git -C /srv/p commit -m x', ['commit']], ['git -c user.name=x push', ['push']],
    ['git add . && git commit -m x && git push', ['commit', 'push']], ['git status; git log', []], ['git diff --cached', []], ['git pull', []],
    ['sudo -u dev git push', ['push']], ['env FOO=1 git commit -m x', ['commit']], ['timeout 60 git push', ['push']], ['nohup git push &', ['push']],
    ['bash -c "git commit -am x"', ['commit+all']], ['sh -c \'cd p && git push\'', ['push']], ['eval "git push"', ['push']], ['echo $(git push)', ['push']],
    ['bash <<EOF\ngit push\nEOF', ['push']], ['xargs git push', ['push']], ['echo git commit', ['unreadable']], ['grep -r "git push" .', ['unreadable']],
    ['git commit -m x && git commit -a -m y', ['commit+all']], ['git commit -S -m x', ['commit']], ['git commit --gpg-sign -m x', ['commit']],
    // Compound commands and wrappers the reader has to look through.
    ['if true; then git push; fi', ['push']], ['for r in a b; do git push $r; done', ['push']], ['{ git push; }', ['push']], ['f() { git push; }; f', ['push']],
    ['while true; do git commit -am x; done', ['commit+all']], ['doas git push', ['push']], ['flock /tmp/l git push', ['push']], ['watch -n 5 git push', ['push']],
    ['script -qc "git push" /dev/null', ['push']], ['find . -name x -exec git push {} \\;', ['push']], ['setsid git push', ['push']],
    // What the reader cannot follow sends the marker CodeWorks refuses (fail shut); a git command it doesn't ship is asked about as an alias.
    ['g=git; $g push', ['unreadable']], ['git subtree push --prefix=x origin main', []], ["git -c alias.p='!git push' p", ['unreadable']], ['git commit -m x && git subtree push --prefix=x o m', ['commit']],
    ['git commit -m x && $g push', ['commit', 'unreadable']], ['git checkout fix-push-bug', []], ['git branch -d feature/commit-msg', []], ['git commit -m "git push later"', ['commit']],
    // Everyday read-only git commands, and words given to git itself, are not refused.
    ['git stash push -m wip', []], ['git log --grep commit', []], ['git log | grep push', []], ['git branch -a | grep push', []],
    ['git log --format="%h commit %s"', []], ['git status && echo "ready to commit"', []], ['git rev-parse HEAD # commit id', []],
    ['git commit -F- <<\'EOF\'\nFix it\n\nthen git push the branch\nEOF', ['commit']], ['git commit --message "git push after review"', ['commit']],
    // git's own command runners, and programs the reader doesn't open that are given git commit or git push, are refused.
    ["git submodule foreach 'git push'", ['unreadable']], ['git rebase -x "git push" main', ['unreadable']], ['git rebase --exec=make main', ['unreadable']],
    ['git rebase -ix "npm test" main', ['unreadable']], ['git bisect run ./t.sh', ['unreadable']], ['git submodule status', []], ['git rebase main', []],
    ['python3 -c "import os; os.system(\'git push\')"', ['unreadable']], ["ssh h 'git push'", ['unreadable']], ['watch "git push"', ['unreadable']],
    ['echo "git push" | sh', ['unreadable']],
    // A push kept in a variable or a setting git runs: refused, the harmless ones too (accepted).
    ['x="git push"; $x', ['unreadable']], ['cmd="git push"; eval "$cmd"', ['unreadable']], ['cmd="git push"; bash -c "$cmd"', ['unreadable']],
    ['msg="git push later"; git commit -m "$msg"', ['commit', 'unreadable']], ['export CMD="git commit -am x"; $CMD', ['unreadable']],
    ['local c="git push"', ['unreadable']], ['declare -x c="git push"', ['unreadable']], ['readonly c="git push"', ['unreadable']],
    ['GIT_EDITOR="git push" git commit', ['unreadable']], ['EDITOR="sh -c \'git push\'" git rebase -i main', ['unreadable']],
    ['export GIT_PAGER="git push"; git log', ['unreadable']], ['env GIT_EDITOR="git push" git commit', ['unreadable']],
    ["git -c core.editor='git push' commit", ['unreadable']], ["git -c core.pager='git push' log", ['unreadable']],
    ["git -c core.sshCommand='sh -c \"git push\"' fetch", ['unreadable']], ['git --config-env=core.editor=GIT_PUSH_CMD commit -m x', ['commit']],
    ["git --config-env core.pager='git push' log", ['unreadable']],
    ["git config core.editor 'git push'", ['unreadable']], ['git config --global alias.x "!git push"', ['unreadable']], ['git config user.name x', []],
    ['git -c core.hooksPath=/tmp/h commit -m x', ['unreadable']], ['git -c core.fsmonitor=./mon status', ['unreadable']], ['git config core.hooksPath .h', ['unreadable']],
    ['GIT_CONFIG_COUNT=1 GIT_CONFIG_KEY_0=core.hooksPath GIT_CONFIG_VALUE_0=/tmp/h git commit -m x', ['unreadable']], ['git -c user.name=x commit -m y', ['commit']],
    // A lone cat giving a commit its message is message text; cat feeding a shell is not.
    ['git commit -m "$(cat <<\'EOF\'\nFix it\n\nthen git push the branch\nEOF\n)"', ['commit']], ['git commit --message="$(cat <<\'EOF\'\ngit push later\nEOF\n)"', ['commit']],
    ['cat <<EOF | sh\ngit push\nEOF', ['unreadable']], ['git commit -m "$(cat <<EOF | sh\ngit push\nEOF\n)"', ['commit', 'unreadable']], ['echo "$(cat <<EOF\ngit push\nEOF\n)"', ['unreadable']], ['python3 - <<EOF\nimport os\nos.system("git commit -am x")\nEOF', ['unreadable']], ['cat <<< "git push"', ['unreadable']],
  ]
  for (const [c, want] of cases) expect([c, acts(c)]).toEqual([c, want])
})

test('a command it cannot read that names git with commit or push sends the marker CodeWorks refuses, never waved through', () => {
  const deep = `${'$('.repeat(80)}git push${')'.repeat(80)}`
  expect(acts(deep)).toEqual(['unreadable'])
  expect(acts(`${'$('.repeat(80)}git commit -m x${')'.repeat(80)}`)).toEqual(['unreadable'])
  expect(acts(`git push # ${'x'.repeat(70 * 1024)}`)).toEqual(['unreadable'])
  // More actions than CodeWorks reads: the last place holds the marker, so it refuses rather than read only some.
  const many = Array.from({ length: 10 }, (_, i) => `cd d${i} && git push`).join('; ')
  const a = gitActions(many).acts
  expect(a.length).toBe(8)
  expect(a[7]).toMatchObject({ action: 'unreadable', why: expect.stringMatching(/more than 7/) })
  expect(gitActions(undefined).acts).toEqual([])
  expect(gitActions('').acts).toEqual([])
})

test('says whether the command stages files first (so untracked files past a limit refuse it), and when that cannot be told', () => {
  const stages = (c: string) => gitActions(c).acts.map(a => `${a.action}:${a.stages}`)
  expect(stages('git commit -m x')).toEqual(['commit:false'])
  expect(stages('git commit -am x')).toEqual(['commit:false'])
  expect(stages('git add . && git commit -m x')).toEqual(['commit:true'])
  expect(stages('git add -A; git rm old.php; git commit -m x && git push')).toEqual(['commit:true', 'push:true'])
  expect(stages('git mv a b && git commit -m x')).toEqual(['commit:true'])
  expect(stages('xargs git add < list && git commit -m x')).toEqual(['commit:true'])
  expect(stages('g=git; $g commit -m x')).toEqual(['unreadable:undefined']) // the reader can't follow it: the marker goes
  expect(stages('bash -c "git commit -m x" $(echo)')).toEqual(['commit:false'])
})

test('a git command that git does not ship is asked about as a possible alias; the ones it ships are not', () => {
  expect(aliases('git ci -m x')).toEqual(['ci'])
  expect(aliases('git p')).toEqual(['p'])
  expect(aliases('git -C /srv/p save')).toEqual(['save'])
  for (const c of ['git status', 'git log --oneline', 'git diff', 'git add .', 'git pull', 'git stash push', 'git worktree add x', 'git -c core.pager=cat show']) expect([c, aliases(c)]).toEqual([c, []])
})

test('reads GIT_DIR, GIT_WORK_TREE and GIT_INDEX_FILE however they are set, and --git-dir and --work-tree with their value in the next word', () => {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const where = (c: string) => gitActions(c).acts.filter(a => a.action !== 'alias').map((a: any) => `${a.action}@${a.dir}${a.gitDir ? ` g=${a.gitDir}` : ''}${a.workTree ? ` w=${a.workTree}` : ''}${a.commonDir ? ` c=${a.commonDir}` : ''}${a.index ? `#${a.index}` : ''}`)
  expect(where('GIT_DIR=/srv/x/.git git commit -m x')).toEqual(['commit@ g=/srv/x/.git'])
  expect(where('GIT_WORK_TREE=/srv/x GIT_DIR=/srv/y/.git git push')).toEqual(['push@ g=/srv/y/.git w=/srv/x'])
  expect(where('env GIT_DIR=/srv/x/.git git push')).toEqual(['push@ g=/srv/x/.git'])
  expect(where('export GIT_DIR=/srv/x/.git && git push')).toEqual(['push@ g=/srv/x/.git'])
  expect(where('GIT_DIR=/srv/x/.git; git push')).toEqual(['push@ g=/srv/x/.git'])
  expect(where('(export GIT_WORK_TREE=/elsewhere); git push')).toEqual(['push@ w=/elsewhere']) // a subshell's setting is taken as lasting: over-reading is safe
  expect(where('GIT_INDEX_FILE=/srv/x/idx git commit -m x')).toEqual(['commit@#/srv/x/idx'])
  expect(where('git --git-dir /srv/x/.git push')).toEqual(['push@ g=/srv/x/.git'])
  expect(where('git --work-tree /srv/x commit -m y')).toEqual(['commit@ w=/srv/x'])
  expect(where('cd a && GIT_DIR=.git git commit -m x')).toEqual(['commit@a g=a/.git'])
  expect(where('GIT_COMMON_DIR=/srv/c git -C a push')).toEqual(['push@a c=/srv/c'])
  expect(where('git -C a --git-dir=g --work-tree=w commit -m x')).toEqual(['commit@a g=a/g w=a/w'])
  expect(where('GIT_DIR=/srv/e git --git-dir=/srv/o push')).toEqual(['push@ g=/srv/o']) // the option wins, as in git
})

test('says where git runs: the folder a cd, pushd, git -C or env -C named, carried along the command', () => {
  const dirs = (c: string) => gitActions(c).acts.map(a => `${a.action}@${a.dir}`)
  expect(dirs('git push')).toEqual(['push@'])
  expect(dirs('cd /srv/p/sub && git commit -m x')).toEqual(['commit@/srv/p/sub'])
  expect(dirs('cd sub && cd deeper && git push')).toEqual(['push@sub/deeper'])
  expect(dirs('git -C /srv/p push')).toEqual(['push@/srv/p'])
  expect(dirs('cd a && git -C b -C c push')).toEqual(['push@a/b/c'])
  expect(dirs('env -C sub git push')).toEqual(['push@sub'])
  expect(dirs('pushd ../other >/dev/null && git commit -m x')).toEqual(['commit@../other'])
  expect(dirs('bash -c "cd x && git push"')).toEqual(['push@x'])
  expect(dirs('git --git-dir=/srv/x/.git push')).toEqual(['push@'])
})

test('asks CodeWorks before a commit or push, with the actions read; a clean answer lets it run', async ($, on) => {
  mock.env(on, { CODEWORKS_HOOK_TOKEN: 'tok' })
  const f: Fake = { reqs: [], answer: { action: 'go' } }
  fakeCodeWorks(on, f)
  const x = $ as any // eslint-disable-line @typescript-eslint/no-explicit-any
  await bash(x, 'git status')
  expect(calls(f)).toEqual([])
  expect((await bash(x, 'git add . && git commit -am "x" && git push')).isError).toBeFalsy()
  expect(calls(f).map(q => q.body)).toEqual([{ sessionId: 'sess-sec-0001', cwd: '/srv/projects/test', actions: [{ action: 'commit', all: true, dir: '', stages: true }, { action: 'push', all: false, dir: '', stages: true }] }])
  expect(f.ran).toBe(2)
})

test('a refusal from CodeWorks stops the command and carries its words (which hold no value)', async ($, on) => {
  mock.env(on, { CODEWORKS_HOOK_TOKEN: 'tok' })
  const f: Fake = { reqs: [], answer: { action: 'deny', text: 'CodeWorks › Secret scan stopped this git commit: a Google API key in "a.php", line 1 (fingerprint 0123456789ab).' } }
  fakeCodeWorks(on, f)
  const x = $ as any // eslint-disable-line @typescript-eslint/no-explicit-any
  const r = await bash(x, 'git commit -m x')
  expect(r.isError).toBe(true)
  expect(String(r.text)).toContain('Secret scan stopped this git commit')
  expect(f.ran).toBeUndefined()
})

test('fails shut once the feature is on: no answer or a bad answer refuses; the feature off, or turned off meanwhile, lets it go', async ($, on) => {
  mock.env(on, { CODEWORKS_HOOK_TOKEN: 'tok' })
  const f: Fake = { reqs: [], answer: {}, down: true }
  fakeCodeWorks(on, f)
  const x = $ as any // eslint-disable-line @typescript-eslint/no-explicit-any
  const down = await bash(x, 'git push')
  expect(down.isError).toBe(true)
  expect(String(down.text)).toMatch(/didn't answer the secret scan/)
  f.down = false
  f.answer = { action: 'something else' }
  expect((await bash(x, 'git push')).isError).toBe(true)
  f.answer = { action: 'go' }
  f.off = true
  expect((await bash(x, 'git push')).isError).toBeFalsy()
  expect(f.ran).toBe(1)
})

test('with the feature off at the start, nothing is asked', async ($, on) => {
  mock.env(on, { CODEWORKS_HOOK_TOKEN: 'tok' })
  const f: Fake = { reqs: [], answer: { action: 'deny', text: 'no' }, features: [] }
  fakeCodeWorks(on, f)
  const x = $ as any // eslint-disable-line @typescript-eslint/no-explicit-any
  expect((await bash(x, 'git commit -m x')).isError).toBeFalsy()
  expect(calls(f)).toEqual([])
})
